/** Handlers for the `account` API group. */
import { ACCOUNT_DOCUMENT_VERSION } from "@leveret/contract/Account";
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import { PASSKEY_DOCUMENT_VERSION, type SessionAuth } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  type InternalError,
  NotFoundError,
} from "@leveret/contract/Errors";
import { DEFAULT_MCP_SCOPES, MCP_DOCUMENT_VERSION } from "@leveret/contract/Mcp";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { toExportDocument } from "../../account/exportDocument.ts";
import {
  listArchives,
  openArchive,
  readRunFiles,
  resolveRunFiles,
} from "../../account/exportFiles.ts";
import {
  accountPurgeStarted,
  dequeueAccountDeletion,
  enqueueAccountDeletion,
  restoreAccountDeletion,
} from "../../account/purge.ts";
import type { ApiBackend } from "../backend.ts";
import {
  DELETION_GRACE_PERIOD_MS,
  deletionStatus,
  passkeyLabel,
  requireFullSession,
  requirePasskeyCheck,
  toIsoDateTime,
} from "../handlerSupport.ts";

/** The handlers of the `account` group. */
export const makeAccountHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "account">,
  never,
  RequestDecoding | SessionAuth
> => {
  /** An account that waits for its deletion gets no new MCP token. */
  const refuseWhenDeletionScheduled = (
    userId: string,
  ): Effect.Effect<void, BadRequestError | InternalError> =>
    Effect.flatMap(backend.getAccountDeletion(userId), ({ scheduledForMs }) =>
      scheduledForMs === null
        ? Effect.void
        : Effect.fail(
            new BadRequestError({
              message: "An account with a scheduled deletion cannot create MCP tokens.",
            }),
          ),
    );

  return HttpApiBuilder.group(LeveretApi, "account", (group) =>
    group
      .handle("sessions", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            sessions: Arr.fromIterable(sessions),
          };
        }),
      )
      .handle("revokeSession", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          yield* backend.auth.revokeSession({
            userId: session.userId,
            sessionId: params.sessionId,
            currentDeviceId: session.deviceId,
          });
          return {
            version: ACCOUNT_DOCUMENT_VERSION,
            revokedSessionId: params.sessionId,
          };
        }),
      )
      .handle("listPasskeys", () =>
        Effect.gen(function* () {
          const { userId } = yield* requireFullSession;
          const passkeys = yield* backend.auth.listPasskeys(userId);
          return { version: PASSKEY_DOCUMENT_VERSION, passkeys: Arr.fromIterable(passkeys) };
        }),
      )
      .handle("addPasskeyOptions", () =>
        Effect.flatMap(requirePasskeyCheck, backend.auth.beginAddPasskey),
      )
      .handle("addPasskey", ({ payload }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requirePasskeyCheck;
          const { challengeId, response } = payload;
          const passkey = yield* backend.auth.completeAddPasskey({
            userId,
            tokenHash,
            challengeId,
            response,
            label: payload.label === undefined ? undefined : yield* passkeyLabel(payload.label),
          });
          return { version: PASSKEY_DOCUMENT_VERSION, passkey };
        }),
      )
      .handle("renamePasskey", ({ params: { passkeyId }, payload }) =>
        Effect.gen(function* () {
          const { userId } = yield* requireFullSession;
          const label = yield* passkeyLabel(payload.label);
          const passkey = yield* backend.auth.renamePasskey({ userId, passkeyId, label });
          return { version: PASSKEY_DOCUMENT_VERSION, passkey };
        }),
      )
      .handle("removePasskey", ({ params: { passkeyId } }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requirePasskeyCheck;
          yield* backend.auth.removePasskey({ userId, tokenHash, passkeyId });
          return { version: PASSKEY_DOCUMENT_VERSION, removedPasskeyId: passkeyId };
        }),
      )
      .handle("exportData", () =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const source = yield* backend.getExportSource(session.userId);
          const files = yield* resolveRunFiles(backend, session.userId, source.objects);
          return toExportDocument(
            source,
            files,
            yield* listArchives(files),
            toIsoDateTime(yield* Clock.currentTimeMillis),
          );
        }),
      )
      .handle("exportArchives", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const files = yield* readRunFiles(backend, session.userId);
          return { version: ACCOUNT_DOCUMENT_VERSION, ...(yield* listArchives(files)) };
        }),
      )
      .handle("exportFiles", ({ query }) =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const archive = yield* openArchive(backend, session.userId, query.archive);
          return HttpServerResponse.stream(
            Stream.tapError(archive.stream, () =>
              Effect.logError("An export archive stopped", { archive: archive.filename }),
            ),
            {
              contentType: "application/zip",
              headers: {
                "cache-control": "private, no-store",
                "content-disposition": `attachment; filename="${archive.filename}"`,
              },
            },
          );
        }),
      )
      .handle("getDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const [state, sessions] = yield* Effect.all([
            backend.getAccountDeletion(session.userId),
            backend.auth.listSessions(session.userId, session.tokenHash),
          ]);
          if (state.scheduledForMs !== null) {
            // A schedule can stop after its write in the store, before it revokes a token that came in between.
            yield* backend.mcpTokens.revokeAll(session.userId);
            yield* restoreAccountDeletion(
              backend.accountsSql,
              session.userId,
              state.scheduledForMs,
              nowMs,
            );
          }
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("scheduleDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requirePasskeyCheck;
          const nowMs = yield* Clock.currentTimeMillis;
          const scheduledForMs = nowMs + DELETION_GRACE_PERIOD_MS;
          yield* enqueueAccountDeletion(backend.accountsSql, session.userId, scheduledForMs, nowMs);
          // The clients read a deletion in the store as a complete schedule, so the access ends first.
          yield* backend.auth.revokeNonCurrentSessionsForDeletion(
            session.userId,
            session.tokenHash,
          );
          yield* backend.mcpTokens.revokeAll(session.userId);
          const state = yield* backend.setAccountDeletion(session.userId, scheduledForMs, nowMs);
          // The schedules of two clients share one queue row, and a cancel of the other one can remove it.
          yield* enqueueAccountDeletion(backend.accountsSql, session.userId, scheduledForMs, nowMs);
          // The account can get a new token until the store holds the deletion.
          yield* backend.mcpTokens.revokeAll(session.userId);
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("cancelDeletion", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          if (yield* accountPurgeStarted(backend.accountsSql, session.userId)) {
            return yield* new ConflictError({
              message: "The account purge already started. The deletion can no longer change.",
            });
          }
          const state = yield* backend.setAccountDeletion(session.userId, null, nowMs);
          if (state.replacedForMs !== null) {
            yield* dequeueAccountDeletion(backend.accountsSql, session.userId, state.replacedForMs);
          }
          const sessions = yield* backend.auth.listSessions(session.userId, session.tokenHash);
          return deletionStatus(state, sessions.length);
        }),
      )
      .handle("listMcpTokens", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { tokens, audit } = yield* backend.mcpTokens.list(session.userId);
          return {
            version: MCP_DOCUMENT_VERSION,
            tokens: Arr.fromIterable(tokens),
            audit: Arr.fromIterable(audit),
          };
        }),
      )
      .handle("createMcpToken", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          yield* refuseWhenDeletionScheduled(session.userId);
          const label = Str.trim(payload.label);
          if (label === "") {
            return yield* new BadRequestError({ message: "The token label cannot be empty." });
          }
          yield* requirePasskeyCheck;
          const created = yield* backend.mcpTokens.create(
            session.userId,
            label,
            payload.scopes ?? DEFAULT_MCP_SCOPES,
            payload.id,
          );
          // A schedule after the first check revokes only the tokens that exist at that time.
          yield* refuseWhenDeletionScheduled(session.userId).pipe(
            Effect.tapError(() => backend.mcpTokens.revoke(session.userId, created.token.id)),
          );
          return {
            version: MCP_DOCUMENT_VERSION,
            token: created.token,
            plaintext: created.plaintext,
          };
        }),
      )
      .handle("revokeMcpToken", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const token = yield* backend.mcpTokens.revoke(session.userId, params.tokenId);
          if (token === null) {
            return yield* new NotFoundError({ message: `MCP token ${params.tokenId} not found.` });
          }
          return { version: MCP_DOCUMENT_VERSION, token };
        }),
      ),
  );
};

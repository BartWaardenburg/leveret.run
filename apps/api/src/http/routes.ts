/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and its middleware.
 */
import { ACCOUNT_DOCUMENT_VERSION } from "@leveret/contract/Account";
import { LeveretApi } from "@leveret/contract/Api";
import { CurrentSession, PASSKEY_DOCUMENT_VERSION } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  InternalError,
  NotFoundError,
  Unauthorized,
} from "@leveret/contract/Errors";
import { RECORDING_FORMAT_VERSION } from "@leveret/contract/Recording";
import { RUN_DOCUMENT_VERSION, RunSummary } from "@leveret/contract/Runs";
import { DEFAULT_MCP_SCOPES, MCP_DOCUMENT_VERSION } from "@leveret/contract/Mcp";
import { encodeSampleColumns, sha256Hex } from "@leveret/ingest/ColumnCodec";
import { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
import { extractRunBestEfforts } from "@leveret/models/bestEfforts";
import {
  sliceSampleColumns,
  summarizeRunColumns,
  trimRunSamples,
  validateTrimRange,
} from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { decodeBase64Bytes } from "../auth/crypto.ts";
import { toExportDocument } from "../account/exportDocument.ts";
import {
  listArchives,
  openArchive,
  readRunFiles,
  resolveRunFiles,
} from "../account/exportFiles.ts";
import {
  accountPurgeStarted,
  dequeueAccountDeletion,
  enqueueAccountDeletion,
  restoreAccountDeletion,
} from "../account/purge.ts";
import { AccountsStoreError } from "../auth/store.ts";
import { describeError, orInternal } from "../errors/internalError.ts";
import { noMapTiles } from "../maps/backend.ts";
import { makeRouteService } from "../routing/service.ts";
import { refusedStart } from "../time/localDate.ts";
import { preparedRunsV1 } from "../plan/prepared.ts";
import { noWeather } from "../weather/WeatherKit.ts";
import { requestDecodingLayer } from "./requestDecoding.ts";
import { idsKey, incompleteKey, presentList, toRunSummary } from "./documents.ts";
import { readRunColumns } from "./runColumns.ts";
import { makeSessionAuthLayer } from "./sessionAuth.ts";
import type { StoredRunMetricsUpdate } from "../userStore/schema.ts";
import type { ApiBackend } from "./backend.ts";
import { bodyLimitLayer } from "./bodyLimit.ts";
import { clientAddressKey } from "./clientAddress.ts";
import {
  contextKeys,
  DELETION_GRACE_PERIOD_MS,
  deletionStatus,
  detailSteps,
  exportContentTypeForKey,
  lastHalves,
  passkeyLabel,
  pickRestoredSummary,
  planConflict,
  requireFullSession,
  requirePasskeyCheck,
  requireRunDocument,
  sanitizeDispositionFilename,
  toContractColumns,
  toIsoDateTime,
} from "./handlerSupport.ts";
import { buildWatchRecordInput, enrichRunWeather, RECORDING_REFUSAL_TEXTS } from "./runIngest.ts";
import { removeUnusedFiles, uploadRun } from "./runUpload.ts";
import { makeAuthHandlers } from "./groups/auth.ts";
import { makeFitnessHandlers } from "./groups/fitness.ts";
import { healthHandlers } from "./groups/health.ts";
import { makeImportsHandlers } from "./groups/imports.ts";
import { makeMapHandlers } from "./groups/map.ts";
import { makePlanHandlers } from "./groups/plan.ts";
import { makePredictionHandlers } from "./groups/prediction.ts";
import { makePreparedRunsHandlers } from "./groups/preparedRuns.ts";
import { makeRecordsHandlers } from "./groups/records.ts";
import { makeRoutesHandlers } from "./groups/routes.ts";
import { makeScheduledRunsHandlers } from "./groups/scheduledRuns.ts";
import { makeSettingsHandlers } from "./groups/settings.ts";
import { makeShoesHandlers } from "./groups/shoes.ts";
import { makeStretchesHandlers } from "./groups/stretches.ts";
import { makeWorkoutsHandlers } from "./groups/workouts.ts";

export type { ApiBackend } from "./backend.ts";

/** Builds the complete `LeveretApi` router layer wired to `backend`. */
export const makeApiRoutes = (
  backend: ApiBackend,
): Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> => {
  const sessionAuthLayer = makeSessionAuthLayer(backend.auth);

  /** Counts the request of a caller without a session against the limit of its address. */
  const limitSignIn = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ headers }) =>
    backend.auth.limitSignIn(clientAddressKey(headers)),
  );

  const authHandlers = makeAuthHandlers(backend, limitSignIn);

  const importsHandlers = makeImportsHandlers(backend);

  const runsHandlers = HttpApiBuilder.group(LeveretApi, "runs", (group) =>
    group
      .handle("next", () =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const source = yield* backend.plan.getPreparedSource(session.userId, nowMs);
          return yield* preparedRunsV1(source);
        }),
      )
      .handle("uploadRecording", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* CurrentSession;
          const recordingBytes = yield* decodeBase64Bytes(payload.recordingBase64).pipe(
            Effect.mapError(
              () => new BadRequestError({ message: "The recording data is not base64." }),
            ),
          );
          const computedSha256 = yield* sha256Hex(recordingBytes).pipe(
            orInternal("run.uploadRecording"),
          );
          if (computedSha256 !== payload.sha256) {
            return yield* new BadRequestError({
              message: "Recording SHA-256 does not match the declared sha256.",
            });
          }

          const decoded = yield* decodeRecording(recordingBytes).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("A recording does not decode", {
                runId: params.runId,
                cause: describeError(error),
              }),
            ),
            Effect.mapError(
              ({ refusal }) =>
                new BadRequestError({ message: RECORDING_REFUSAL_TEXTS[refusal ?? "damage"] }),
            ),
          );
          if (decoded.header.runId !== params.runId) {
            return yield* new BadRequestError({
              message: "Recording header runId does not match the URL runId.",
            });
          }
          const refused = refusedStart(decoded.header.startedAt);
          if (refused !== null) {
            return yield* new BadRequestError({ message: refused });
          }

          const knownSha256 = yield* backend.getRecordingHash(session.userId, params.runId);
          if (knownSha256 !== null) {
            if (knownSha256 === computedSha256) {
              return {
                version: RECORDING_FORMAT_VERSION,
                runId: params.runId,
                sha256: computedSha256,
                deduplicated: true,
              };
            }
            return yield* new ConflictError({
              message: `Run ${params.runId} already exists with a different recording hash.`,
            });
          }

          const summarized = summarizeWatchRecording(decoded);
          const encodedSamples = yield* encodeSampleColumns(summarized.columns).pipe(
            orInternal("run.uploadRecording"),
          );

          const recorded = yield* uploadRun(
            backend,
            session.userId,
            params.runId,
            {
              original: { bytes: recordingBytes, sha256: computedSha256, extension: "lvrr" },
              samples: encodedSamples,
            },
            (keys) =>
              backend.recordWatchRecording(
                session.userId,
                buildWatchRecordInput(
                  params.runId,
                  decoded,
                  summarized,
                  keys.sampleObjectKey,
                  encodedSamples.sha256,
                  keys.originalObjectKey,
                  computedSha256,
                ),
              ),
            ({ status }) => status === "created",
          );
          if (recorded.status === "conflict") {
            return yield* new ConflictError({
              message: `Run ${params.runId} already exists with a different recording hash.`,
            });
          }
          if (recorded.status === "created") {
            yield* enrichRunWeather(
              backend,
              session.userId,
              recorded.runId,
              summarized.columns,
              summarized.startedAtMs,
            );
          }

          return {
            version: RECORDING_FORMAT_VERSION,
            runId: recorded.runId,
            sha256: recorded.sha256,
            deduplicated: recorded.status === "deduplicated",
          };
        }),
      )
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const runs = yield* backend.listRuns(session.userId);
          const { items, unreadable } = presentList(runs, RunSummary, toRunSummary);
          return {
            version: RUN_DOCUMENT_VERSION,
            runs: items,
            ...unreadable,
            ...incompleteKey(items, runs.incompleteIds),
          };
        }),
      )
      .handle("detail", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* requireRunDocument(backend, session.userId, params.runId);
          const { run } = source;
          const columns = yield* readRunColumns(backend, run);
          const hasTrim = run.trimStartSec !== null && run.trimEndSec !== null;
          const displayColumns = hasTrim
            ? toContractColumns(
                sliceSampleColumns(columns, {
                  startSec: run.trimStartSec,
                  endSec: run.trimEndSec,
                }),
              )
            : columns;
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(run),
            columns: displayColumns,
            stepResults: yield* detailSteps(backend, run),
            trim: hasTrim ? { startSec: run.trimStartSec, endSec: run.trimEndSec } : null,
            canRestore: hasTrim,
            ...contextKeys(source),
          };
        }),
      )
      .handle("comparison", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* backend.getRunComparison(session.userId, params.runId);
          if (source === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const halves = yield* lastHalves(backend, source);
          return {
            version: RUN_DOCUMENT_VERSION,
            runId: params.runId,
            sessions: source.sessions,
            ...(source.last === null
              ? {}
              : { last: { ...source.last, ...(halves === null ? {} : { halves }) } }),
            usual: source.usual,
          };
        }),
      )
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          if (payload.isRace !== undefined && payload.raceMark !== undefined) {
            return yield* new BadRequestError({
              message: "Send isRace or raceMark, not both.",
            });
          }
          if (payload.shoeId !== undefined && payload.shoeId !== null) {
            const { items: shoes } = yield* backend.listShoes(session.userId);
            if (!Arr.some(shoes, (s) => s.id === payload.shoeId)) {
              return yield* new BadRequestError({
                message: `Shoe ${payload.shoeId} does not exist.`,
              });
            }
          }
          const updated = yield* backend
            .updateRun(session.userId, params.runId, payload)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated),
          };
        }),
      )
      .handle("remove", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* backend
            .trashRun(session.userId, params.runId, query.baseChangeSeq ?? null)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            deletedRunId: deleted.deletedId,
            changeSeq: deleted.changeSeq,
          };
        }),
      )
      .handle("deleteEffect", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const effect = yield* backend.getDeleteEffect(session.userId, params.runId, nowMs);
          return (
            effect ?? (yield* new NotFoundError({ message: `Run ${params.runId} not found.` }))
          );
        }),
      )
      .handle("trash", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { items, unreadableIds } = yield* backend.getRunTrash(session.userId);
          return {
            version: RUN_DOCUMENT_VERSION,
            runs: items,
            ...idsKey("unreadableIds", unreadableIds),
          };
        }),
      )
      .handle("restoreDeleted", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const restored = yield* backend
            .restoreDeletedRun(session.userId, params.runId, query.baseChangeSeq)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (restored === null) {
            return yield* new NotFoundError({
              message: `Run ${params.runId} is not in the trash.`,
            });
          }
          return { version: RUN_DOCUMENT_VERSION, run: toRunSummary(restored) };
        }),
      )
      .handle("purgeDeleted", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          const { objectKeys, runIds } = yield* backend.dropExpiredRuns(session.userId, nowMs);
          yield* removeUnusedFiles(backend, session.userId, objectKeys);
          return { version: RUN_DOCUMENT_VERSION, purgedRunIds: runIds };
        }),
      )
      .handle("trim", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { run: existing } = yield* requireRunDocument(
            backend,
            session.userId,
            params.runId,
          );
          const originalColumns = yield* readRunColumns(backend, existing);
          const lastElapsed =
            originalColumns.elapsedSec.length > 0
              ? (originalColumns.elapsedSec[originalColumns.elapsedSec.length - 1] ?? 0)
              : 0;
          const originalDurationSec =
            existing.originalDurationSec ?? Math.max(existing.durationSec, lastElapsed);

          const validation = validateTrimRange(
            { startSec: payload.startSec, endSec: payload.endSec },
            originalDurationSec,
          );
          if (!validation.ok) {
            return yield* new BadRequestError({ message: validation.reason });
          }

          const trimmed = trimRunSamples(originalColumns, {
            startSec: validation.startSec,
            endSec: validation.endSec,
          });
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: existing.localDate,
            elapsedSec: trimmed.columns.elapsedSec,
            distanceM: trimmed.columns.distanceM,
            powerW: trimmed.columns.powerW,
            heartRateBpm: trimmed.columns.heartRateBpm,
          });

          const update: StoredRunMetricsUpdate = {
            durationSec: trimmed.durationSec,
            distanceM: trimmed.distanceM,
            averagePowerW: trimmed.averagePowerW,
            maxPowerW: trimmed.maxPowerW,
            averageHeartRateBpm: trimmed.averageHeartRateBpm,
            maxHeartRateBpm: trimmed.maxHeartRateBpm,
            averageSpeedMps: trimmed.averageSpeedMps,
            averageCadenceSpm: trimmed.averageCadenceSpm,
            elevationGainM: trimmed.elevationGainM,
            signature64: {
              paceSecPerKm: Arr.fromIterable(trimmed.signature64.paceSecPerKm),
              heartRateBpm: Arr.fromIterable(trimmed.signature64.heartRateBpm),
            },
            bestPowers: trimmed.bestPowers,
            bestEfforts,
            decouplingPct: trimmed.decouplingPct,
            efficiencyWPerBpm: trimmed.efficiencyWPerBpm,
            powerW: trimmed.columns.powerW,
            trimStartSec: validation.startSec,
            trimEndSec: validation.endSec,
            originalDurationSec,
          };
          const updated = yield* backend
            .updateRunMetrics(
              session.userId,
              existing.id,
              update,
              payload.baseChangeSeq ?? null,
              yield* Clock.currentTimeMillis,
            )
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated.run),
            columns: toContractColumns(trimmed.columns),
            stepResults: yield* detailSteps(backend, updated.run),
            trim: { startSec: validation.startSec, endSec: validation.endSec },
            canRestore: true,
            ...contextKeys(updated),
          };
        }),
      )
      .handle("restore", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const source = yield* requireRunDocument(backend, session.userId, params.runId);
          const { run: existing } = source;
          const originalColumns = yield* readRunColumns(backend, existing);
          if (existing.trimStartSec === null && existing.trimEndSec === null) {
            return {
              version: RUN_DOCUMENT_VERSION,
              run: toRunSummary(existing),
              columns: originalColumns,
              stepResults: yield* detailSteps(backend, existing),
              trim: null,
              canRestore: false,
              ...contextKeys(source),
            };
          }
          const lastElapsed =
            originalColumns.elapsedSec.length > 0
              ? (originalColumns.elapsedSec[originalColumns.elapsedSec.length - 1] ?? 0)
              : 0;
          const originalDurationSec =
            existing.originalDurationSec ?? Math.max(existing.durationSec, lastElapsed);
          const restored = summarizeRunColumns(originalColumns, {
            durationSec: originalDurationSec,
          });
          const summary = pickRestoredSummary(existing.originalSummary, restored);
          const bestEfforts = extractRunBestEfforts({
            runId: existing.id,
            date: existing.localDate,
            elapsedSec: originalColumns.elapsedSec,
            distanceM: originalColumns.distanceM,
            powerW: originalColumns.powerW,
            heartRateBpm: originalColumns.heartRateBpm,
          });

          const update: StoredRunMetricsUpdate = {
            durationSec: summary.durationSec,
            distanceM: summary.distanceM,
            averagePowerW: summary.averagePowerW,
            maxPowerW: summary.maxPowerW,
            averageHeartRateBpm: summary.averageHeartRateBpm,
            maxHeartRateBpm: summary.maxHeartRateBpm,
            averageSpeedMps: summary.averageSpeedMps,
            averageCadenceSpm: summary.averageCadenceSpm,
            elevationGainM: summary.elevationGainM,
            signature64: {
              paceSecPerKm: Arr.fromIterable(restored.signature64.paceSecPerKm),
              heartRateBpm: Arr.fromIterable(restored.signature64.heartRateBpm),
            },
            bestPowers: restored.bestPowers,
            bestEfforts,
            decouplingPct: summary.decouplingPct,
            efficiencyWPerBpm: summary.efficiencyWPerBpm,
            powerW: originalColumns.powerW,
            trimStartSec: null,
            trimEndSec: null,
            originalDurationSec,
          };
          const updated = yield* backend
            .updateRunMetrics(
              session.userId,
              existing.id,
              update,
              query.baseChangeSeq ?? null,
              yield* Clock.currentTimeMillis,
            )
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          if (updated === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            run: toRunSummary(updated.run),
            columns: originalColumns,
            stepResults: yield* detailSteps(backend, updated.run),
            trim: null,
            canRestore: false,
            ...contextKeys(updated),
          };
        }),
      )
      .handle("export", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const existing = yield* backend.getRun(session.userId, params.runId);
          if (existing === null) {
            return yield* new NotFoundError({ message: `Run ${params.runId} not found.` });
          }
          const originalBytes = yield* backend.getRunObject(existing.originalObjectKey);
          if (originalBytes === null) {
            return yield* new NotFoundError({
              message: `Original recording for run ${params.runId} not found.`,
            });
          }
          const contentType = exportContentTypeForKey(
            existing.originalObjectKey,
            existing.filename,
          );
          const safeFilename = sanitizeDispositionFilename(existing.filename);
          return HttpServerResponse.uint8Array(originalBytes, {
            headers: {
              "content-type": contentType,
              "content-disposition": `attachment; filename="${safeFilename}"`,
            },
          });
        }),
      ),
  );

  const preparedRunsHandlers = makePreparedRunsHandlers(backend);

  const workoutsHandlers = makeWorkoutsHandlers(backend);

  const scheduledRunsHandlers = makeScheduledRunsHandlers(backend);

  const fitnessHandlers = makeFitnessHandlers(backend);

  const predictionHandlers = makePredictionHandlers(backend);

  const recordsHandlers = makeRecordsHandlers(backend);

  const shoesHandlers = makeShoesHandlers(backend);

  const routesHandlers = makeRoutesHandlers(backend);

  const mapHandlers = makeMapHandlers(backend);

  const stretchesHandlers = makeStretchesHandlers(backend);

  const settingsHandlers = makeSettingsHandlers(backend);

  const planHandlers = makePlanHandlers(backend);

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

  const accountHandlers = HttpApiBuilder.group(LeveretApi, "account", (group) =>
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

  return HttpApiBuilder.layer(LeveretApi).pipe(
    Layer.provide([
      healthHandlers,
      authHandlers,
      importsHandlers,
      runsHandlers,
      preparedRunsHandlers,
      workoutsHandlers,
      scheduledRunsHandlers,
      fitnessHandlers,
      predictionHandlers,
      recordsHandlers,
      shoesHandlers,
      routesHandlers,
      mapHandlers,
      stretchesHandlers,
      settingsHandlers,
      planHandlers,
      accountHandlers,
    ]),
    Layer.provide([sessionAuthLayer, requestDecodingLayer]),
    Layer.merge(bodyLimitLayer),
  );
};

const planNotConfigured = Effect.fail(
  new InternalError({ message: "UserStore backend not configured." }),
);

const unauthenticatedBackend: ApiBackend = {
  plan: {
    listWorkouts: () => planNotConfigured,
    putWorkout: () => planNotConfigured,
    deleteWorkout: () => planNotConfigured,
    listScheduledRuns: () => planNotConfigured,
    applyScheduledRuns: () => planNotConfigured,
    getPlanContext: () => planNotConfigured,
    getPreparedSource: () => planNotConfigured,
    generatePlan: () => planNotConfigured,
    suggestForDay: () => planNotConfigured,
  },
  auth: {
    secureCookie: false,
    limitSignIn: () => Effect.void,
    beginRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginLogin: Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeLogin: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    verifySessionToken: () =>
      Effect.fail(new Unauthorized({ message: "Missing or invalid session." })),
    beginCheck: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeCheck: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listPasskeys: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    renamePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    removePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    logoutSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    createWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    claimWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    pollWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listSessions: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeNonCurrentSessionsForDeletion: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
  },
  putRunObjectCreateOnly: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  deleteRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  openUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  releaseUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  forgetFiles: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getImportRunId: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordWatchRecording: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRuns: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecordingHash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunDocument: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunComparison: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjects: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjectSizes: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getExportSource: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  trashRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getDeleteEffect: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunTrash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  restoreDeletedRun: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  dropExpiredRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getFitnessReport: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPrediction: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecords: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listShoes: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRoutes: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listStretches: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listZoneFillRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRunMetrics: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  putPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setRunWeather: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  accountsSql: {
    query: () =>
      Effect.fail(new AccountsStoreError({ operation: "query", message: "Not configured." })),
    execute: () =>
      Effect.fail(new AccountsStoreError({ operation: "execute", message: "Not configured." })),
    batch: () =>
      Effect.fail(new AccountsStoreError({ operation: "batch", message: "Not configured." })),
  },
  mcpTokens: {
    list: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    create: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revoke: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revokeAll: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    verify: () => Effect.succeed(null),
    recordCall: () => Effect.void,
  },
  weather: noWeather,
  tiles: noMapTiles,
  routing: makeRouteService({ valhalla: null }),
};

/** Default API routes layer for unit tests exercising public endpoints and 401 checks. */
export const apiRoutes: Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> = makeApiRoutes(unauthenticatedBackend);

/** Handlers for the `auth` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import { CurrentSession, type SessionAuth } from "@leveret/contract/Auth";
import type { InternalError, TooManyRequestsError } from "@leveret/contract/Errors";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { isPasskeyCheckValid } from "../../auth/sessionLife.ts";
import type { ApiBackend } from "../backend.ts";
import { clientAddressKey } from "../clientAddress.ts";
import { CHECK_MARGIN_MS, requireFullSession } from "../handlerSupport.ts";
import { clearSessionCookie, setSessionCookie } from "../sessionAuth.ts";

/** The handlers of the `auth` group. */
export const makeAuthHandlers = (
  backend: ApiBackend,
  limitSignIn: Effect.Effect<
    void,
    TooManyRequestsError | InternalError,
    HttpServerRequest.HttpServerRequest
  >,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "auth">, never, RequestDecoding | SessionAuth> =>
  HttpApiBuilder.group(LeveretApi, "auth", (group) =>
    group
      .handle("registerOptions", ({ payload }) =>
        Effect.andThen(limitSignIn, backend.auth.beginRegister(payload.deviceLabel)),
      )
      .handle("registerVerify", ({ payload }) =>
        Effect.gen(function* () {
          yield* limitSignIn;
          const result = yield* backend.auth.completeRegister({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* setSessionCookie(backend.auth, result.sessionToken);
          return result;
        }),
      )
      .handle("loginOptions", () => Effect.andThen(limitSignIn, backend.auth.beginLogin))
      .handle("loginVerify", ({ payload }) =>
        Effect.gen(function* () {
          yield* limitSignIn;
          const result = yield* backend.auth.completeLogin({
            challengeId: payload.challengeId,
            deviceLabel: payload.deviceLabel,
            response: payload.response,
          });
          yield* setSessionCookie(backend.auth, result.sessionToken);
          return result;
        }),
      )
      .handle("session", () =>
        Effect.map(requireFullSession, (session) => ({
          userId: session.userId,
          deviceId: session.deviceId,
          expiresAt: session.expiresAt,
        })),
      )
      .handle("checkStatus", () =>
        Effect.gen(function* () {
          const { passkeyCheckedAt } = yield* requireFullSession;
          const nowMs = yield* Clock.currentTimeMillis;
          return { needed: !isPasskeyCheckValid(passkeyCheckedAt, nowMs + CHECK_MARGIN_MS) };
        }),
      )
      .handle("checkOptions", () => Effect.flatMap(requireFullSession, backend.auth.beginCheck))
      .handle("checkVerify", ({ payload }) =>
        Effect.gen(function* () {
          const { userId, tokenHash } = yield* requireFullSession;
          yield* backend.auth.completeCheck({ userId, tokenHash, ...payload });
          return { ok: true as const };
        }),
      )
      .handle("logout", () =>
        Effect.gen(function* () {
          // A session of each scope can end itself. The request names no session, so it can end no other one.
          const session = yield* CurrentSession;
          yield* backend.auth.logoutSession(session.tokenHash, session.userId);
          yield* clearSessionCookie(backend.auth);
          return { ok: true as const };
        }),
      )
      .handle("watchCode", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = clientAddressKey(request.headers);
          return yield* backend.auth.createWatchCode(payload.deviceLabel, clientKey);
        }),
      )
      .handle("watchClaim", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const clientKey = clientAddressKey(request.headers);
          return yield* backend.auth.claimWatchCode({
            userId: session.userId,
            code: payload.code,
            deviceLabel: payload.deviceLabel,
            clientKey,
          });
        }),
      )
      .handle("watchPoll", ({ payload }) =>
        backend.auth.pollWatchCode({
          code: payload.code,
          pollSecret: payload.pollSecret,
        }),
      ),
  );

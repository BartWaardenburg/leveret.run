/**
 * The session check of the API and the session cookie of the web (ADR 0009).
 */
import {
  CurrentSession,
  PAGE_USER_HEADER,
  SESSION_COOKIE_NAME,
  SessionAuth,
  type SessionContext,
  SessionCookieSecurity,
} from "@leveret/contract/Auth";
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { PasskeyAuthService } from "../auth/service.ts";
import { MAX_LIFE_MS } from "../auth/sessionLife.ts";

/** Writes the session cookie. A plain number as `maxAge` counts milliseconds, so it is a `Duration` here. */
const writeCookie = (
  auth: PasskeyAuthService,
  token: string,
  maxAge: Duration.Duration,
): Effect.Effect<void, never, HttpServerRequest.HttpServerRequest> =>
  HttpApiBuilder.securitySetCookie(SessionCookieSecurity, token, {
    httpOnly: true,
    secure: auth.secureCookie,
    sameSite: "lax",
    path: "/",
    maxAge,
  });

/**
 * Gives the browser the session cookie at a sign-in. The cookie lives as long
 * as a session can live at most, and D1 alone decides when the session ends.
 * No other answer renews it, so no lost, public or late answer can change it.
 */
export const setSessionCookie = (
  auth: PasskeyAuthService,
  token: string,
): Effect.Effect<void, never, HttpServerRequest.HttpServerRequest> =>
  writeCookie(auth, token, Duration.millis(MAX_LIFE_MS));

/** Removes the session cookie from the browser. */
export const clearSessionCookie = (
  auth: PasskeyAuthService,
): Effect.Effect<void, never, HttpServerRequest.HttpServerRequest> =>
  writeCookie(auth, "", Duration.zero);

const internalErrorJson = HttpServerResponse.schemaJson(InternalError);
const unauthorizedJson = HttpServerResponse.schemaJson(Unauthorized);

/** Session already verified for `PAGE_USER_HEADER` in the current request. */
const VerifiedPageSession = Context.Reference<{
  readonly token: string;
  readonly session: SessionContext;
} | null>("@leveret/api/VerifiedPageSession", { defaultValue: () => null });

/**
 * Enforces `PAGE_USER_HEADER` on every route (including public routes) using
 * the session cookie of the request. Stores the verified session in
 * `VerifiedPageSession` so `SessionAuth` reuses it without a second lookup.
 */
export const makePageUserLayer = (
  auth: PasskeyAuthService,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpRouter.middleware(
    (app) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const pageUser = request.headers[PAGE_USER_HEADER];
        if (pageUser === undefined) {
          return app;
        }
        if (pageUser === "") {
          return Effect.orDie(
            unauthorizedJson(
              new Unauthorized({ message: "The session belongs to another user." }),
              { status: 401 },
            ),
          );
        }
        const token = request.cookies[SESSION_COOKIE_NAME];
        if (token === undefined || token === "") {
          return Effect.orDie(
            unauthorizedJson(new Unauthorized({ message: "Missing or invalid session." }), {
              status: 401,
            }),
          );
        }
        return Effect.matchEffect(auth.verifySessionToken(token), {
          onSuccess: (session) =>
            session.scope === "full" && session.userId === pageUser
              ? Effect.provideService(app, VerifiedPageSession, { token, session })
              : Effect.orDie(
                  unauthorizedJson(
                    new Unauthorized({ message: "The session belongs to another user." }),
                    { status: 401 },
                  ),
                ),
          onFailure: (error) =>
            error._tag === "@leveret/contract/InternalError"
              ? Effect.orDie(internalErrorJson(error, { status: 500 }))
              : Effect.orDie(unauthorizedJson(error, { status: 401 })),
        });
      }),
    { global: true },
  );

/**
 * Checks the cookie or the bearer token of a request, and provides its session.
 *
 * After a failed cookie check, the server tries the bearer token and keeps only
 * the last failure. The cookie check thus returns its 500 as a response. If it
 * fails instead, the 401 of the absent bearer token replaces the 500, and the
 * web signs the runner out during a D1 failure.
 */
export const makeSessionAuthLayer = (auth: PasskeyAuthService): Layer.Layer<SessionAuth> =>
  Layer.succeed(SessionAuth, {
    cookie: (httpEffect, { credential }) =>
      Effect.flatMap(VerifiedPageSession, (verified) => {
        const token = Redacted.value(credential);
        if (verified !== null && verified.token === token) {
          return Effect.provideService(httpEffect, CurrentSession, verified.session);
        }
        return Effect.matchEffect(auth.verifySessionToken(token), {
          onSuccess: (session) => Effect.provideService(httpEffect, CurrentSession, session),
          onFailure: (error) =>
            error._tag === "@leveret/contract/InternalError"
              ? Effect.orDie(internalErrorJson(error, { status: 500 }))
              : Effect.fail(error),
        });
      }),
    bearer: (httpEffect, { credential }) =>
      Effect.provideServiceEffect(
        httpEffect,
        CurrentSession,
        auth.verifySessionToken(Redacted.value(credential)),
      ),
  });

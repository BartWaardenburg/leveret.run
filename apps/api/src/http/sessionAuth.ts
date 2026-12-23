/**
 * The session check of the API and the session cookie of the web (ADR 0009).
 */
import { CurrentSession, SessionAuth, SessionCookieSecurity } from "@leveret/contract/Auth";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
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

/** Checks the cookie or the bearer token of a request, and provides its session. */
export const makeSessionAuthLayer = (auth: PasskeyAuthService): Layer.Layer<SessionAuth> =>
  Layer.succeed(SessionAuth, {
    cookie: (httpEffect, { credential }) =>
      Effect.provideServiceEffect(
        httpEffect,
        CurrentSession,
        auth.verifySessionToken(Redacted.value(credential)),
      ),
    bearer: (httpEffect, { credential }) =>
      Effect.provideServiceEffect(
        httpEffect,
        CurrentSession,
        auth.verifySessionToken(Redacted.value(credential)),
      ),
  });

/**
 * Passkey authentication and session schemas plus the `SessionAuth`
 * `HttpApiMiddleware` declaration (ADR 0009).
 */
import * as Context from "effect/Context";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as Schema from "effect/Schema";
import { InternalError, Unauthorized } from "./Errors.ts";

/** Name of the `HttpOnly` session cookie set for web clients. */
export const SESSION_COOKIE_NAME = "leveret_session";

/** Authenticated session derived strictly from the session token, never from request input. */
export interface SessionContext {
  readonly userId: string;
  readonly deviceId: string;
  readonly tokenHash: string;
  readonly expiresAt: number;
}

/** Service tag populated by `SessionAuth` for protected endpoints. */
export class CurrentSession extends Context.Service<CurrentSession, SessionContext>()(
  "@leveret/contract/CurrentSession",
) {}

/** Cookie-based session security scheme (`leveret_session`). */
export const SessionCookieSecurity = HttpApiSecurity.apiKey({
  in: "cookie",
  key: SESSION_COOKIE_NAME,
});

/** Bearer token security scheme (`Authorization: Bearer <token>`). */
export const SessionBearerSecurity = HttpApiSecurity.bearer;

/**
 * Security middleware authenticating protected routes via cookie or bearer token.
 * @effect-expect-leaking HttpServerRequest | ParsedSearchParams | RouteContext
 */
export class SessionAuth extends HttpApiMiddleware.Service<
  SessionAuth,
  { readonly provides: CurrentSession }
>()("@leveret/contract/SessionAuth", {
  error: [Unauthorized, InternalError],
  security: {
    cookie: SessionCookieSecurity,
    bearer: SessionBearerSecurity,
  },
}) {}

/** Open JSON object container for WebAuthn ceremony payloads. */
export const WebAuthnJsonObject = Schema.Record(Schema.String, Schema.Unknown).annotate({
  identifier: "WebAuthnJsonObject",
});

export const PasskeyRegisterOptionsRequest = Schema.Struct({
  deviceLabel: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "PasskeyRegisterOptionsRequest" });

export const PasskeyRegisterOptionsResponse = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  options: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyRegisterOptionsResponse" });

export const PasskeyRegisterVerifyRequest = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  deviceLabel: Schema.optional(Schema.NonEmptyString),
  response: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyRegisterVerifyRequest" });

export const PasskeyLoginOptionsResponse = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  options: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyLoginOptionsResponse" });

export const PasskeyLoginVerifyRequest = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  deviceLabel: Schema.optional(Schema.NonEmptyString),
  response: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyLoginVerifyRequest" });

export const AuthSessionResponse = Schema.Struct({
  userId: Schema.NonEmptyString,
  deviceId: Schema.NonEmptyString,
  sessionToken: Schema.NonEmptyString,
  expiresAt: Schema.Int,
}).annotate({ identifier: "AuthSessionResponse" });

export const SessionInfoResponse = Schema.Struct({
  userId: Schema.NonEmptyString,
  deviceId: Schema.NonEmptyString,
  expiresAt: Schema.Int,
}).annotate({ identifier: "SessionInfoResponse" });

export const LogoutResponse = Schema.Struct({
  ok: Schema.Literal(true),
}).annotate({ identifier: "LogoutResponse" });

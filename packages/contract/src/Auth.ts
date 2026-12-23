/**
 * Passkey authentication and session schemas plus the `SessionAuth`
 * `HttpApiMiddleware` declaration (ADR 0009).
 */
import * as Context from "effect/Context";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity";
import * as Schema from "effect/Schema";
import { InternalError, Unauthorized } from "./Errors.ts";
import { EpochMillis } from "./Time.ts";

/** Name of the `HttpOnly` session cookie set for web clients. */
export const SESSION_COOKIE_NAME = "leveret_session";

/** Scope of an authenticated session: full web/phone access or narrow watch access. */
export const SessionScope = Schema.Literals(["full", "watch"]).annotate({
  identifier: "SessionScope",
});

export type SessionScope = typeof SessionScope.Type;

/** Authenticated session derived strictly from the session token, never from request input. */
export interface SessionContext {
  readonly userId: string;
  readonly deviceId: string;
  readonly tokenHash: string;
  readonly scope: SessionScope;
  readonly expiresAt: number;
  /** The time of the last passkey check in this session, or `null` without one. */
  readonly passkeyCheckedAt: number | null;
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

/** Tells if a sensitive action of this session needs a new passkey check first. */
export const PasskeyCheckStatus = Schema.Struct({
  /** `true` also when the last check gets too old in the next minute. */
  needed: Schema.Boolean,
}).annotate({ identifier: "PasskeyCheckStatus" });

/** The challenge of a passkey check. Only the session that asked for it can use it, one time. */
export const PasskeyCheckOptionsResponse = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  options: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyCheckOptionsResponse" });

export const PasskeyCheckVerifyRequest = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  response: WebAuthnJsonObject,
}).annotate({ identifier: "PasskeyCheckVerifyRequest" });

/** The session has a new passkey check. Its token and its end stay the same. */
export const PasskeyCheckVerifyResponse = Schema.Struct({
  ok: Schema.Literal(true),
}).annotate({ identifier: "PasskeyCheckVerifyResponse" });

export const AuthSessionResponse = Schema.Struct({
  userId: Schema.NonEmptyString,
  deviceId: Schema.NonEmptyString,
  sessionToken: Schema.NonEmptyString,
  expiresAt: EpochMillis,
}).annotate({ identifier: "AuthSessionResponse" });

export const SessionInfoResponse = Schema.Struct({
  userId: Schema.NonEmptyString,
  deviceId: Schema.NonEmptyString,
  expiresAt: EpochMillis,
}).annotate({ identifier: "SessionInfoResponse" });

export const LogoutResponse = Schema.Struct({
  ok: Schema.Literal(true),
}).annotate({ identifier: "LogoutResponse" });

/** Request from a watch to allocate a short pairing code and poll secret. */
export const WatchCodeRequest = Schema.Struct({
  deviceLabel: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "WatchCodeRequest" });

/** Pairing code and poll secret returned to the watch (10 minute TTL). */
export const WatchCodeResponse = Schema.Struct({
  code: Schema.NonEmptyString,
  pollSecret: Schema.NonEmptyString,
  expiresAt: EpochMillis,
}).annotate({ identifier: "WatchCodeResponse" });

/** Request from a signed-in web user to claim a watch pairing code. */
export const WatchClaimRequest = Schema.Struct({
  code: Schema.NonEmptyString,
  deviceLabel: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "WatchClaimRequest" });

/** Confirmation returned to the web user after claiming a watch code. */
export const WatchClaimResponse = Schema.Struct({
  ok: Schema.Literal(true),
  deviceId: Schema.NonEmptyString,
  deviceLabel: Schema.NonEmptyString,
  expiresAt: EpochMillis,
}).annotate({ identifier: "WatchClaimResponse" });

/** Poll request from a watch waiting for its pairing code to be claimed. */
export const WatchPollRequest = Schema.Struct({
  code: Schema.NonEmptyString,
  pollSecret: Schema.NonEmptyString,
}).annotate({ identifier: "WatchPollRequest" });

/** Watch poll response while the pairing code has not yet been claimed. */
export const WatchPollPending = Schema.Struct({
  status: Schema.Literal("pending"),
}).annotate({ identifier: "WatchPollPending" });

/**
 * Watch poll response delivering the single-use watch-scoped bearer session
 * token. `userId` is the account that claimed the code. The watch keeps its
 * queued recordings per account, so a new pairing with another account cannot
 * upload them.
 */
export const WatchPollClaimed = Schema.Struct({
  status: Schema.Literal("claimed"),
  sessionToken: Schema.NonEmptyString,
  userId: Schema.NonEmptyString,
}).annotate({ identifier: "WatchPollClaimed" });

/** Result of polling a watch pairing code. */
export const WatchPollResponse = Schema.Union([WatchPollPending, WatchPollClaimed], {
  mode: "oneOf",
}).annotate({ identifier: "WatchPollResponse" });

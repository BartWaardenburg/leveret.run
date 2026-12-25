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

/**
 * Header carrying the user ID of the open web page on proxied browser requests.
 * The API refuses the request with 401 when the session belongs to another user.
 */
export const PAGE_USER_HEADER = "x-leveret-user";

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

/** Version of the passkey documents. */
export const PASSKEY_DOCUMENT_VERSION = 1;

const PasskeyVersion = Schema.Literal(PASSKEY_DOCUMENT_VERSION).check(Schema.isInt());

/** The name that a runner gives a passkey. */
const PasskeyLabel = Schema.NonEmptyString.check(Schema.isMaxLength(64));

/** One passkey of the signed-in user. The public key is never part of it. */
export const AccountPasskey = Schema.Struct({
  /** The credential identifier of WebAuthn, as base64url. */
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  createdAt: EpochMillis,
  /** The time of the last sign-in or passkey check, or `null` when none is known. */
  lastUsedAt: Schema.NullOr(EpochMillis),
}).annotate({ identifier: "AccountPasskey" });

export type AccountPasskey = typeof AccountPasskey.Type;

/** Response returned by `GET /account/passkeys`, oldest passkey first. */
export const AccountPasskeysDocument = Schema.Struct({
  version: PasskeyVersion,
  passkeys: Schema.Array(AccountPasskey),
}).annotate({ identifier: "AccountPasskeysDocument" });

export type AccountPasskeysDocument = typeof AccountPasskeysDocument.Type;

/** The challenge of a new passkey. Only the session that asked for it can use it, one time. */
export const AddPasskeyOptionsResponse = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  options: WebAuthnJsonObject,
}).annotate({ identifier: "AddPasskeyOptionsResponse" });

/** Request body of `POST /account/passkeys`. Without `label`, the server gives a numbered name. */
export const AddPasskeyRequest = Schema.Struct({
  challengeId: Schema.NonEmptyString,
  label: Schema.optionalKey(PasskeyLabel),
  response: WebAuthnJsonObject,
}).annotate({ identifier: "AddPasskeyRequest" });

/** Request body of `PATCH /account/passkeys/:passkeyId`. */
export const RenamePasskeyRequest = Schema.Struct({
  label: PasskeyLabel,
}).annotate({ identifier: "RenamePasskeyRequest" });

/** One passkey after it was added or renamed. */
export const AccountPasskeyResponse = Schema.Struct({
  version: PasskeyVersion,
  passkey: AccountPasskey,
}).annotate({ identifier: "AccountPasskeyResponse" });

/** Response returned by `DELETE /account/passkeys/:passkeyId`. */
export const RemovePasskeyResponse = Schema.Struct({
  version: PasskeyVersion,
  removedPasskeyId: Schema.NonEmptyString,
}).annotate({ identifier: "RemovePasskeyResponse" });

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

/** Watch poll response while the pairing code waits for its claim or for the delivery of its token. */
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

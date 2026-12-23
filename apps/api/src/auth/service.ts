/**
 * Passkey registration, passkey sign-in, and opaque session verification
 * backed by `@simplewebauthn/server` and the D1 accounts store (ADR 0009).
 */
import type { AccountSession } from "@leveret/contract/Account";
import { type AccountPasskey, type SessionScope, WebAuthnJsonObject } from "@leveret/contract/Auth";
import {
  BadRequestError,
  ConflictError,
  type InternalError,
  NotFoundError,
  PasskeyCheckRequired,
  TooManyRequestsError,
  Unauthorized,
} from "@leveret/contract/Errors";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type VerifiedRegistrationResponse,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { describeError, orInternal } from "../errors/internalError.ts";
import type { WebAuthnConfig } from "./config.ts";
import {
  bytesToBase64Url,
  decodeBase64Bytes,
  randomId,
  randomToken,
  randomWatchCode,
  sha256HexString,
} from "./crypto.ts";
import { EXTENSION_STEP_MS, sessionEnd } from "./sessionLife.ts";
import {
  type AccountsSql,
  addPasskeyBatch,
  claimWatchLinkCode,
  completeCheckBatch,
  completeLoginBatch,
  completeRegistrationBatch,
  consumeChallenge,
  consumeRateLimitBucket,
  extendSession,
  findActiveSession,
  findPasskeyById,
  insertChallenge,
  insertWatchLinkCode,
  listAccountPasskeys,
  listActiveSessionsForUser,
  listPasskeyDescriptors,
  passkeyCheckBucket,
  pollWatchLinkCode,
  pruneExpiredWatchLinkCodes,
  removePasskeyBatch,
  renamePasskeyBatch,
  revokeNonCurrentAndWatchSessions,
  revokeSessionBatch,
  revokeUserSessionByDeviceId,
  type StoredPasskey,
} from "./store.ts";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHECK_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
/** Each check sends two requests, so this allows 10 checks. */
const CHECK_MAX_REQUESTS_PER_WINDOW = 20;
const SIGN_IN_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
/**
 * A sign-in sends two requests, so this allows 50 in one window. Many runners
 * can share an address, for example on a mobile network or at a race.
 */
const SIGN_IN_MAX_REQUESTS_PER_WINDOW = 100;
/** The names that the passkey dialog of a browser shows for an account, which has no name. */
const DEFAULT_USER_NAME = "runner";
const DEFAULT_DISPLAY_NAME = "Leveret Runner";
const WATCH_CODE_TTL_MS = 10 * 60 * 1000;
const WATCH_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const WATCH_CODE_MAX_PER_WINDOW = 10;
const WATCH_CLAIM_MAX_PER_USER_WINDOW = 10;
const WATCH_CLAIM_MAX_PER_IP_WINDOW = 20;

const TransportLiteral = Schema.Literals([
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
]);

const AuthenticatorAttachmentLiteral = Schema.Literals(["cross-platform", "platform"]);

const RegistrationCredentialSchema = Schema.Struct({
  id: Schema.String,
  rawId: Schema.String,
  type: Schema.Literal("public-key"),
  response: Schema.Struct({
    clientDataJSON: Schema.String,
    attestationObject: Schema.String,
    authenticatorData: Schema.optional(Schema.String),
    transports: Schema.optional(Schema.Array(TransportLiteral)),
    publicKeyAlgorithm: Schema.optional(Schema.Finite),
    publicKey: Schema.optional(Schema.String),
  }),
  authenticatorAttachment: Schema.optional(AuthenticatorAttachmentLiteral),
  clientExtensionResults: Schema.optional(
    Schema.Struct({
      appid: Schema.optional(Schema.Boolean),
      hmacCreateSecret: Schema.optional(Schema.Boolean),
      credProps: Schema.optional(Schema.Struct({ rk: Schema.optional(Schema.Boolean) })),
    }),
  ),
});

const AuthenticationCredentialSchema = Schema.Struct({
  id: Schema.String,
  rawId: Schema.String,
  type: Schema.Literal("public-key"),
  response: Schema.Struct({
    clientDataJSON: Schema.String,
    authenticatorData: Schema.String,
    signature: Schema.String,
    userHandle: Schema.optional(Schema.String),
  }),
  authenticatorAttachment: Schema.optional(AuthenticatorAttachmentLiteral),
  clientExtensionResults: Schema.optional(
    Schema.Struct({
      appid: Schema.optional(Schema.Boolean),
      hmacCreateSecret: Schema.optional(Schema.Boolean),
      credProps: Schema.optional(Schema.Struct({ rk: Schema.optional(Schema.Boolean) })),
    }),
  ),
});

const stripUndefined = (value: unknown): unknown => {
  if (Arr.isArray(value)) {
    return Arr.map(value, stripUndefined);
  }
  if (Schema.is(WebAuthnJsonObject)(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Rec.toEntries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out;
  }
  return value;
};

const toWebAuthnRecord = (
  value: unknown,
): Effect.Effect<Readonly<Record<string, unknown>>, InternalError> =>
  Schema.decodeUnknownEffect(WebAuthnJsonObject)(stripUndefined(value)).pipe(
    orInternal("auth.webAuthnOptions"),
  );

export interface PasskeyAuthService {
  readonly secureCookie: boolean;
  /** Counts a sign-in or registration request against the limit of the address. */
  readonly limitSignIn: (
    clientKey: string,
  ) => Effect.Effect<void, TooManyRequestsError | InternalError>;
  readonly beginRegister: (
    deviceLabel: string | undefined,
  ) => Effect.Effect<
    { readonly challengeId: string; readonly options: Readonly<Record<string, unknown>> },
    BadRequestError | InternalError
  >;
  readonly completeRegister: (input: {
    readonly challengeId: string;
    readonly deviceLabel: string | undefined;
    readonly response: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<
    {
      readonly userId: string;
      readonly deviceId: string;
      readonly sessionToken: string;
      readonly expiresAt: number;
    },
    BadRequestError | Unauthorized | InternalError
  >;
  readonly beginLogin: Effect.Effect<
    { readonly challengeId: string; readonly options: Readonly<Record<string, unknown>> },
    BadRequestError | InternalError
  >;
  readonly completeLogin: (input: {
    readonly challengeId: string;
    readonly deviceLabel: string | undefined;
    readonly response: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<
    {
      readonly userId: string;
      readonly deviceId: string;
      readonly sessionToken: string;
      readonly expiresAt: number;
    },
    BadRequestError | Unauthorized | InternalError
  >;
  /**
   * Finds the active session of a token and extends it when its end can move by
   * more than one day. `expiresAt` is then the new end. The answer does not
   * wait for the write.
   */
  readonly verifySessionToken: (token: string) => Effect.Effect<
    {
      readonly userId: string;
      readonly deviceId: string;
      readonly tokenHash: string;
      readonly scope: SessionScope;
      readonly expiresAt: number;
      readonly passkeyCheckedAt: number | null;
    },
    Unauthorized | InternalError
  >;
  /** Starts a passkey check in an open session. The options name only the passkeys of its user. */
  readonly beginCheck: (session: {
    readonly userId: string;
    readonly tokenHash: string;
  }) => Effect.Effect<
    { readonly challengeId: string; readonly options: Readonly<Record<string, unknown>> },
    TooManyRequestsError | InternalError
  >;
  /**
   * Checks the passkey response and stores the time of the check in the
   * session. `Unauthorized` means that the session ended. A response that does
   * not pass is a `BadRequestError`, because the session goes on.
   */
  readonly completeCheck: (input: {
    readonly userId: string;
    readonly tokenHash: string;
    readonly challengeId: string;
    readonly response: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<void, BadRequestError | Unauthorized | TooManyRequestsError | InternalError>;
  readonly listPasskeys: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<AccountPasskey>, InternalError>;
  /**
   * Starts the registration of one more passkey in an open session. The options
   * exclude the passkeys of the user, so an authenticator makes no second one.
   */
  readonly beginAddPasskey: (session: {
    readonly userId: string;
    readonly tokenHash: string;
  }) => Effect.Effect<
    { readonly challengeId: string; readonly options: Readonly<Record<string, unknown>> },
    InternalError
  >;
  /**
   * Checks the registration response and stores the passkey. A response that
   * does not pass is a `BadRequestError`, because the session goes on.
   */
  readonly completeAddPasskey: (input: {
    readonly userId: string;
    readonly tokenHash: string;
    readonly challengeId: string;
    /** The name of the passkey. The default is a numbered name. */
    readonly label: string | undefined;
    readonly response: Readonly<Record<string, unknown>>;
  }) => Effect.Effect<
    AccountPasskey,
    BadRequestError | ConflictError | PasskeyCheckRequired | Unauthorized | InternalError
  >;
  readonly renamePasskey: (input: {
    readonly userId: string;
    readonly passkeyId: string;
    readonly label: string;
  }) => Effect.Effect<AccountPasskey, NotFoundError | InternalError>;
  /** Removes a passkey. The last one of an account stays, because no other sign-in method exists. */
  readonly removePasskey: (input: {
    readonly userId: string;
    readonly tokenHash: string;
    readonly passkeyId: string;
  }) => Effect.Effect<void, NotFoundError | ConflictError | PasskeyCheckRequired | InternalError>;
  readonly logoutSession: (tokenHash: string, userId: string) => Effect.Effect<void, InternalError>;
  readonly createWatchCode: (
    deviceLabel: string | undefined,
    clientKey?: string,
  ) => Effect.Effect<
    { readonly code: string; readonly pollSecret: string; readonly expiresAt: number },
    BadRequestError | TooManyRequestsError | InternalError
  >;
  readonly claimWatchCode: (input: {
    readonly userId: string;
    readonly code: string;
    readonly deviceLabel: string | undefined;
    readonly clientKey?: string;
  }) => Effect.Effect<
    {
      readonly ok: true;
      readonly deviceId: string;
      readonly deviceLabel: string;
      readonly expiresAt: number;
    },
    BadRequestError | TooManyRequestsError | InternalError
  >;
  readonly pollWatchCode: (input: {
    readonly code: string;
    readonly pollSecret: string;
  }) => Effect.Effect<
    | { readonly status: "pending" }
    | { readonly status: "claimed"; readonly sessionToken: string; readonly userId: string },
    BadRequestError | Unauthorized | InternalError
  >;
  readonly listSessions: (
    userId: string,
    currentTokenHash: string,
  ) => Effect.Effect<ReadonlyArray<AccountSession>, InternalError>;
  readonly revokeSession: (input: {
    readonly userId: string;
    readonly sessionId: string;
    readonly currentDeviceId: string;
  }) => Effect.Effect<void, BadRequestError | NotFoundError | InternalError>;
  readonly revokeNonCurrentSessionsForDeletion: (
    userId: string,
    currentTokenHash: string,
  ) => Effect.Effect<void, InternalError>;
}

const filterValidTransports = (raw: ReadonlyArray<string>): Array<typeof TransportLiteral.Type> => {
  const out: Array<typeof TransportLiteral.Type> = [];
  for (const item of raw) {
    const decoded = Schema.decodeUnknownOption(TransportLiteral)(item);
    if (decoded._tag === "Some") {
      out.push(decoded.value);
    }
  }
  return out;
};

/** The name of a new passkey: its place in the list, or the first free number after it. */
const numberedLabel = (passkeys: ReadonlyArray<AccountPasskey>): string => {
  const labels = Arr.map(passkeys, ({ label }) => label);
  let number = passkeys.length + 1;
  while (labels.includes(`Passkey ${number}`)) {
    number += 1;
  }
  return `Passkey ${number}`;
};

const endedCheck = (): PasskeyCheckRequired =>
  new PasskeyCheckRequired({ message: "This action needs a new passkey check." });

const refusedPasskey = (): BadRequestError =>
  new BadRequestError({ message: "The passkey was not accepted." });

/** The error of a passkey answer that does not decode. The log gets the paths of the wrong parts, without values. */
const unreadablePasskeyAnswer = (error: unknown): Effect.Effect<never, BadRequestError> =>
  Effect.andThen(
    Effect.logWarning("A passkey answer does not decode", { cause: describeError(error) }),
    Effect.fail(new BadRequestError({ message: "The passkey answer is not valid. Try again." })),
  );

/** Runs work that the answer of the request does not wait for. */
type RunInBackground = (work: Effect.Effect<void>) => Effect.Effect<void>;

/**
 * Stores the new end of a session. A failure is a log line: the session keeps
 * its stored end, and the next request tries again.
 */
const storeSessionEnd = (
  sql: AccountsSql,
  tokenHash: string,
  expiresAt: number,
): Effect.Effect<void> =>
  Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
    extendSession(sql, { tokenHash, expiresAt, nowMs }),
  ).pipe(Effect.catchCause((cause) => Effect.logWarning("Session extension failed", cause)));

/** Constructs the passkey authentication service for one request context. */
export const makePasskeyAuthService = (
  sql: AccountsSql,
  config: WebAuthnConfig,
  runInBackground: RunInBackground,
): PasskeyAuthService => {
  const expectedOrigins = Arr.fromIterable(config.origins);

  /** Checks a passkey response against its challenge, and gives the stored passkey with this use of it. */
  const verifyAssertion = (
    expectedChallenge: string,
    response: Readonly<Record<string, unknown>>,
  ): Effect.Effect<
    {
      readonly passkey: StoredPasskey;
      readonly newCounter: number;
      /** The passkey checked a finger, a face or a PIN, and not only a touch. */
      readonly userVerified: boolean;
    },
    BadRequestError | Unauthorized | InternalError
  > =>
    Effect.gen(function* () {
      const parsedResponse = yield* Schema.decodeUnknownEffect(AuthenticationCredentialSchema)(
        response,
      ).pipe(Effect.catch(unreadablePasskeyAnswer));

      const passkey = yield* findPasskeyById(sql, parsedResponse.id).pipe(
        orInternal("auth.verifyAssertion"),
      );
      if (passkey === null) {
        return yield* new Unauthorized({ message: "Passkey authentication failed." });
      }

      const publicKeyBytes = yield* decodeBase64Bytes(passkey.publicKey).pipe(
        orInternal("auth.verifyAssertion"),
      );

      const verification = yield* Effect.tryPromise({
        try: () =>
          verifyAuthenticationResponse({
            response: {
              id: parsedResponse.id,
              rawId: parsedResponse.rawId,
              type: parsedResponse.type,
              response: {
                clientDataJSON: parsedResponse.response.clientDataJSON,
                authenticatorData: parsedResponse.response.authenticatorData,
                signature: parsedResponse.response.signature,
                ...(parsedResponse.response.userHandle !== undefined
                  ? { userHandle: parsedResponse.response.userHandle }
                  : {}),
              },
              ...(parsedResponse.authenticatorAttachment !== undefined
                ? { authenticatorAttachment: parsedResponse.authenticatorAttachment }
                : {}),
              clientExtensionResults: {},
            },
            expectedChallenge,
            expectedOrigin: expectedOrigins,
            expectedRPID: config.rpId,
            requireUserVerification: false,
            credential: {
              id: passkey.id,
              publicKey: publicKeyBytes,
              counter: passkey.counter,
              transports: filterValidTransports(passkey.transports),
            },
          }),
        catch: () => new Unauthorized({ message: "Passkey authentication failed." }),
      });

      if (!verification.verified) {
        return yield* new Unauthorized({ message: "Passkey authentication failed." });
      }

      const { newCounter, userVerified } = verification.authenticationInfo;
      return { passkey, newCounter, userVerified };
    });

  /** Checks the response of a new passkey against its challenge. */
  const verifyRegistration = (
    expectedChallenge: string,
    response: Readonly<Record<string, unknown>>,
  ): Effect.Effect<
    Pick<
      NonNullable<VerifiedRegistrationResponse["registrationInfo"]>,
      "credential" | "userVerified"
    >,
    BadRequestError | Unauthorized
  > =>
    Effect.gen(function* () {
      const parsedResponse = yield* Schema.decodeUnknownEffect(RegistrationCredentialSchema)(
        response,
      ).pipe(Effect.catch(unreadablePasskeyAnswer));

      const verification = yield* Effect.tryPromise({
        try: () =>
          verifyRegistrationResponse({
            response: {
              id: parsedResponse.id,
              rawId: parsedResponse.rawId,
              type: parsedResponse.type,
              response: {
                clientDataJSON: parsedResponse.response.clientDataJSON,
                attestationObject: parsedResponse.response.attestationObject,
                ...(parsedResponse.response.authenticatorData !== undefined
                  ? { authenticatorData: parsedResponse.response.authenticatorData }
                  : {}),
                ...(parsedResponse.response.transports !== undefined
                  ? { transports: [...parsedResponse.response.transports] }
                  : {}),
                ...(parsedResponse.response.publicKeyAlgorithm !== undefined
                  ? { publicKeyAlgorithm: parsedResponse.response.publicKeyAlgorithm }
                  : {}),
                ...(parsedResponse.response.publicKey !== undefined
                  ? { publicKey: parsedResponse.response.publicKey }
                  : {}),
              },
              ...(parsedResponse.authenticatorAttachment !== undefined
                ? { authenticatorAttachment: parsedResponse.authenticatorAttachment }
                : {}),
              clientExtensionResults: {},
            },
            expectedChallenge: expectedChallenge,
            expectedOrigin: expectedOrigins,
            expectedRPID: config.rpId,
            requireUserVerification: false,
          }),
        catch: () => new Unauthorized({ message: "Passkey registration verification failed." }),
      });

      if (!verification.verified) {
        return yield* new Unauthorized({ message: "Passkey registration verification failed." });
      }

      return verification.registrationInfo;
    });

  /** The registration options for a user handle and a name. */
  const registrationOptions = (input: {
    readonly userId: string;
    readonly userName: string;
    readonly userDisplayName: string;
    readonly excluded: Effect.Success<ReturnType<typeof listPasskeyDescriptors>>;
  }) =>
    Effect.tryPromise(() =>
      generateRegistrationOptions({
        rpName: config.rpName,
        rpID: config.rpId,
        userName: input.userName,
        userID: Uint8Array.from(new TextEncoder().encode(input.userId)),
        userDisplayName: input.userDisplayName,
        attestationType: "none",
        excludeCredentials: Arr.map(input.excluded, ({ id, transports }) => ({
          id,
          transports: filterValidTransports(transports),
        })),
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "preferred",
        },
      }),
    );

  /**
   * Tells if a use of a passkey is as strong as a check: a passkey that verified
   * its user before must do so each time.
   */
  const countsAsCheck = (passkey: StoredPasskey, userVerified: boolean): boolean =>
    userVerified || !passkey.hasVerifiedUser;

  /** Counts a request of a passkey check against the limit of the user. */
  const limitChecks = (
    userId: string,
    nowMs: number,
  ): Effect.Effect<void, TooManyRequestsError | InternalError> =>
    consumeRateLimitBucket(sql, {
      key: passkeyCheckBucket(userId),
      nowMs,
      windowMs: CHECK_RATE_LIMIT_WINDOW_MS,
      maxRequests: CHECK_MAX_REQUESTS_PER_WINDOW,
    }).pipe(
      orInternal("auth.limitChecks"),
      Effect.flatMap((allowed) =>
        allowed
          ? Effect.void
          : Effect.fail(
              new TooManyRequestsError({ message: "Too many passkey checks. Try again later." }),
            ),
      ),
    );

  return {
    secureCookie: config.secureCookie,

    limitSignIn: (clientKey) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const allowed = yield* consumeRateLimitBucket(sql, {
          key: `sign-in:${clientKey}`,
          nowMs,
          windowMs: SIGN_IN_RATE_LIMIT_WINDOW_MS,
          maxRequests: SIGN_IN_MAX_REQUESTS_PER_WINDOW,
        }).pipe(orInternal("auth.limitSignIn"));
        if (!allowed) {
          return yield* new TooManyRequestsError({
            message: "Too many sign-in requests from this address. Try again later.",
          });
        }
      }),

    beginRegister: (deviceLabel) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const userId = randomId();
        const challengeId = randomId();
        const options = yield* registrationOptions({
          userId,
          userName: deviceLabel ?? DEFAULT_USER_NAME,
          userDisplayName: deviceLabel ?? DEFAULT_DISPLAY_NAME,
          excluded: [],
        }).pipe(orInternal("auth.beginRegister"));

        yield* insertChallenge(sql, {
          id: challengeId,
          challenge: options.challenge,
          kind: "register",
          userId,
          expiresAt: nowMs + CHALLENGE_TTL_MS,
        }).pipe(orInternal("auth.beginRegister"));

        const record = yield* toWebAuthnRecord(options);
        return { challengeId, options: record };
      }),

    completeRegister: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const challenge = yield* consumeChallenge(sql, input.challengeId, "register", nowMs).pipe(
          orInternal("auth.completeRegister"),
        );
        if (challenge === null || challenge.user_id === null) {
          return yield* new Unauthorized({
            message: "Registration challenge is invalid or expired.",
          });
        }

        const { credential, userVerified } = yield* verifyRegistration(
          challenge.challenge,
          input.response,
        );
        const userId = challenge.user_id;
        const deviceId = randomId();
        const deviceLabel = input.deviceLabel ?? "Web Passkey";
        const publicKeyB64u = bytesToBase64Url(credential.publicKey);
        const transports = credential.transports ?? [];
        const sessionToken = randomToken(32);
        const tokenHash = yield* sha256HexString(sessionToken).pipe(
          orInternal("auth.completeRegister"),
        );
        const expiresAt = sessionEnd("full", nowMs, nowMs);

        yield* completeRegistrationBatch(sql, {
          userId,
          deviceId,
          deviceLabel,
          passkeyId: credential.id,
          publicKey: publicKeyB64u,
          counter: credential.counter,
          transports,
          userVerified,
          tokenHash,
          expiresAt,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.completeRegister"));

        return { userId, deviceId, sessionToken, expiresAt };
      }),

    beginLogin: Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const challengeId = randomId();
      const options = yield* Effect.tryPromise(() =>
        generateAuthenticationOptions({
          rpID: config.rpId,
          userVerification: "preferred",
        }),
      ).pipe(orInternal("auth.beginLogin"));

      yield* insertChallenge(sql, {
        id: challengeId,
        challenge: options.challenge,
        kind: "login",
        userId: null,
        expiresAt: nowMs + CHALLENGE_TTL_MS,
      }).pipe(orInternal("auth.beginLogin"));

      const record = yield* toWebAuthnRecord(options);
      return { challengeId, options: record };
    }),

    completeLogin: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const challenge = yield* consumeChallenge(sql, input.challengeId, "login", nowMs).pipe(
          orInternal("auth.completeLogin"),
        );
        if (challenge === null) {
          return yield* new Unauthorized({ message: "Login challenge is invalid or expired." });
        }

        const { passkey, newCounter, userVerified } = yield* verifyAssertion(
          challenge.challenge,
          input.response,
        );

        const deviceId = randomId();
        const deviceLabel = input.deviceLabel ?? passkey.deviceLabel;
        const sessionToken = randomToken(32);
        const tokenHash = yield* sha256HexString(sessionToken).pipe(
          orInternal("auth.completeLogin"),
        );
        const expiresAt = sessionEnd("full", nowMs, nowMs);

        const isStored = yield* completeLoginBatch(sql, {
          passkeyId: passkey.id,
          newCounter,
          userVerified,
          userId: passkey.userId,
          deviceId,
          deviceLabel,
          tokenHash,
          expiresAt,
          passkeyCheckedAt: countsAsCheck(passkey, userVerified) ? nowMs : null,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.completeLogin"));
        if (!isStored) {
          return yield* new Unauthorized({ message: "Passkey authentication failed." });
        }

        return { userId: passkey.userId, deviceId, sessionToken, expiresAt };
      }),

    verifySessionToken: (token) =>
      Effect.gen(function* () {
        if (token === "") {
          return yield* new Unauthorized({ message: "Missing session credentials." });
        }
        const tokenHash = yield* sha256HexString(token).pipe(orInternal("auth.verifySessionToken"));
        const nowMs = yield* Clock.currentTimeMillis;
        const session = yield* findActiveSession(sql, tokenHash, nowMs).pipe(
          orInternal("auth.verifySessionToken"),
        );
        if (session === null) {
          return yield* new Unauthorized({ message: "Session is invalid, expired, or revoked." });
        }
        const end = sessionEnd(session.scope, session.createdAt, nowMs);
        const isDue = !session.deletionQueued && end - session.expiresAt > EXTENSION_STEP_MS;
        if (isDue) {
          yield* runInBackground(storeSessionEnd(sql, session.tokenHash, end));
        }
        return {
          userId: session.userId,
          deviceId: session.deviceId,
          tokenHash: session.tokenHash,
          scope: session.scope,
          expiresAt: isDue ? end : session.expiresAt,
          passkeyCheckedAt: session.passkeyCheckedAt,
        };
      }),

    beginCheck: ({ userId, tokenHash }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* limitChecks(userId, nowMs);
        const passkeys = yield* listPasskeyDescriptors(sql, userId).pipe(
          orInternal("auth.beginCheck"),
        );
        const options = yield* Effect.tryPromise(() =>
          generateAuthenticationOptions({
            rpID: config.rpId,
            // One key without a PIN among the passkeys must still be able to answer.
            userVerification: Arr.every(passkeys, ({ hasVerifiedUser }) => hasVerifiedUser)
              ? "required"
              : "preferred",
            allowCredentials: Arr.map(passkeys, ({ id, transports }) => ({
              id,
              transports: filterValidTransports(transports),
            })),
          }),
        ).pipe(orInternal("auth.beginCheck"));
        const challengeId = randomId();
        yield* insertChallenge(sql, {
          id: challengeId,
          challenge: options.challenge,
          kind: "check",
          userId,
          tokenHash,
          expiresAt: nowMs + CHALLENGE_TTL_MS,
        }).pipe(orInternal("auth.beginCheck"));
        return { challengeId, options: yield* toWebAuthnRecord(options) };
      }),

    completeCheck: ({ userId, tokenHash, challengeId, response }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* limitChecks(userId, nowMs);
        const challenge = yield* consumeChallenge(sql, challengeId, "check", nowMs, tokenHash).pipe(
          orInternal("auth.completeCheck"),
        );
        if (challenge === null) {
          return yield* new BadRequestError({
            message: "The passkey check is expired or used. Start it again.",
          });
        }
        const { passkey, newCounter, userVerified } = yield* verifyAssertion(
          challenge.challenge,
          response,
        ).pipe(
          Effect.catchTag("@leveret/contract/Unauthorized", () => Effect.fail(refusedPasskey())),
        );
        if (passkey.userId !== userId) {
          return yield* refusedPasskey();
        }
        // The options are only a request to the browser, so the answer decides.
        if (!countsAsCheck(passkey, userVerified)) {
          return yield* refusedPasskey();
        }
        const isStored = yield* completeCheckBatch(sql, {
          passkeyId: passkey.id,
          newCounter,
          userVerified,
          deviceLabel: passkey.deviceLabel,
          tokenHash,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.completeCheck"));
        if (!isStored) {
          return yield* refusedPasskey();
        }
        // The session can end between the start of the request and the write.
        const session = yield* findActiveSession(sql, tokenHash, nowMs).pipe(
          orInternal("auth.completeCheck"),
        );
        if (session === null) {
          return yield* new Unauthorized({ message: "Session is invalid, expired, or revoked." });
        }
      }),

    listPasskeys: (userId) =>
      listAccountPasskeys(sql, userId).pipe(orInternal("auth.listPasskeys")),

    beginAddPasskey: ({ userId, tokenHash }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const excluded = yield* listPasskeyDescriptors(sql, userId);
        const options = yield* registrationOptions({
          userId,
          userName: DEFAULT_USER_NAME,
          userDisplayName: DEFAULT_DISPLAY_NAME,
          excluded,
        });
        const challengeId = randomId();
        yield* insertChallenge(sql, {
          id: challengeId,
          challenge: options.challenge,
          kind: "add",
          userId,
          tokenHash,
          expiresAt: nowMs + CHALLENGE_TTL_MS,
        });
        return { challengeId, options: yield* toWebAuthnRecord(options) };
      }).pipe(orInternal("auth.beginAddPasskey")),

    completeAddPasskey: ({ userId, tokenHash, challengeId, label, response }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const challenge = yield* consumeChallenge(sql, challengeId, "add", nowMs, tokenHash).pipe(
          orInternal("auth.completeAddPasskey"),
        );
        if (challenge === null) {
          return yield* new BadRequestError({
            message: "The new passkey is expired or used. Start it again.",
          });
        }
        const { credential, userVerified } = yield* verifyRegistration(
          challenge.challenge,
          response,
        ).pipe(
          Effect.catchTag("@leveret/contract/Unauthorized", () => Effect.fail(refusedPasskey())),
        );
        const added = yield* addPasskeyBatch(sql, {
          passkeyId: credential.id,
          label:
            label ??
            numberedLabel(
              yield* listAccountPasskeys(sql, userId).pipe(orInternal("auth.completeAddPasskey")),
            ),
          publicKey: bytesToBase64Url(credential.publicKey),
          counter: credential.counter,
          transports: credential.transports ?? [],
          userVerified,
          tokenHash,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.completeAddPasskey"));
        if (added === "duplicate") {
          return yield* new ConflictError({ message: "This passkey already exists." });
        }
        if (added === "signed-out") {
          return yield* new Unauthorized({ message: "Session is invalid, expired, or revoked." });
        }
        if (added === "unchecked") {
          return yield* endedCheck();
        }
        return added;
      }),

    renamePasskey: ({ userId, passkeyId, label }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const passkey = yield* renamePasskeyBatch(sql, {
          userId,
          passkeyId,
          label,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.renamePasskey"));
        return passkey ?? (yield* new NotFoundError({ message: "Passkey not found." }));
      }),

    removePasskey: ({ userId, tokenHash, passkeyId }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const end = yield* removePasskeyBatch(sql, {
          userId,
          tokenHash,
          passkeyId,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.removePasskey"));
        if (end === "missing") {
          return yield* new NotFoundError({ message: "Passkey not found." });
        }
        if (end === "unchecked") {
          return yield* endedCheck();
        }
        if (end === "last") {
          return yield* new ConflictError({
            message: "The last passkey of an account cannot be removed.",
          });
        }
      }),

    logoutSession: (tokenHash, userId) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* revokeSessionBatch(sql, {
          tokenHash,
          userId,
          securityEventId: randomId(),
          nowMs,
        });
      }).pipe(orInternal("auth.logoutSession")),

    createWatchCode: (deviceLabel, clientKey) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const allowed = yield* consumeRateLimitBucket(sql, {
          key: `watch-code:${clientKey ?? "local"}`,
          nowMs,
          windowMs: WATCH_RATE_LIMIT_WINDOW_MS,
          maxRequests: WATCH_CODE_MAX_PER_WINDOW,
        }).pipe(orInternal("auth.createWatchCode"));
        if (!allowed) {
          return yield* new TooManyRequestsError({
            message: "Too many watch pairing code requests. Try again later.",
          });
        }
        yield* pruneExpiredWatchLinkCodes(sql, nowMs).pipe(orInternal("auth.createWatchCode"));
        const code = randomWatchCode();
        const pollSecret = randomToken(32);
        const pollSecretHash = yield* sha256HexString(pollSecret).pipe(
          orInternal("auth.createWatchCode"),
        );
        const expiresAt = nowMs + WATCH_CODE_TTL_MS;
        yield* insertWatchLinkCode(sql, {
          code,
          pollSecretHash,
          deviceLabel: deviceLabel ?? "Apple Watch",
          createdAt: nowMs,
          expiresAt,
        }).pipe(orInternal("auth.createWatchCode"));
        return { code, pollSecret, expiresAt };
      }),

    claimWatchCode: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const userAllowed = yield* consumeRateLimitBucket(sql, {
          key: `watch-claim:user:${input.userId}`,
          nowMs,
          windowMs: WATCH_RATE_LIMIT_WINDOW_MS,
          maxRequests: WATCH_CLAIM_MAX_PER_USER_WINDOW,
        }).pipe(orInternal("auth.claimWatchCode"));
        if (!userAllowed) {
          return yield* new TooManyRequestsError({
            message: "Too many watch pairing attempts. Try again later.",
          });
        }
        const ipAllowed = yield* consumeRateLimitBucket(sql, {
          key: `watch-claim:ip:${input.clientKey ?? "local"}`,
          nowMs,
          windowMs: WATCH_RATE_LIMIT_WINDOW_MS,
          maxRequests: WATCH_CLAIM_MAX_PER_IP_WINDOW,
        }).pipe(orInternal("auth.claimWatchCode"));
        if (!ipAllowed) {
          return yield* new TooManyRequestsError({
            message: "Too many watch pairing attempts from this address. Try again later.",
          });
        }
        yield* pruneExpiredWatchLinkCodes(sql, nowMs).pipe(orInternal("auth.claimWatchCode"));
        const normalizedCode = Str.toUpperCase(Str.trim(input.code));
        if (normalizedCode.length !== 6) {
          return yield* new BadRequestError({
            message: "Watch pairing code must be 6 characters.",
          });
        }
        const deviceId = randomId();
        const sessionToken = randomToken(32);
        const sessionTokenHash = yield* sha256HexString(sessionToken).pipe(
          orInternal("auth.claimWatchCode"),
        );
        const sessionExpiresAt = sessionEnd("watch", nowMs, nowMs);

        const claimed = yield* claimWatchLinkCode(sql, {
          code: normalizedCode,
          userId: input.userId,
          deviceId,
          deviceLabel: input.deviceLabel,
          sessionToken,
          sessionTokenHash,
          sessionExpiresAt,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.claimWatchCode"));

        if (claimed === null) {
          return yield* new BadRequestError({
            message: "Watch pairing code is invalid, expired, or already claimed.",
          });
        }

        return {
          ok: true as const,
          deviceId: claimed.deviceId,
          deviceLabel: claimed.deviceLabel,
          expiresAt: claimed.expiresAt,
        };
      }),

    pollWatchCode: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const normalizedCode = Str.toUpperCase(Str.trim(input.code));
        if (normalizedCode.length !== 6) {
          return yield* new BadRequestError({
            message: "Watch pairing code must be 6 characters.",
          });
        }
        const pollSecretHash = yield* sha256HexString(input.pollSecret).pipe(
          orInternal("auth.pollWatchCode"),
        );
        const result = yield* pollWatchLinkCode(sql, {
          code: normalizedCode,
          pollSecretHash,
          nowMs,
        }).pipe(orInternal("auth.pollWatchCode"));

        if (result === null) {
          return yield* new Unauthorized({
            message: "Watch pairing code is invalid, expired, or already consumed.",
          });
        }
        return result;
      }),

    listSessions: (userId, currentTokenHash) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const rows = yield* listActiveSessionsForUser(sql, userId, nowMs).pipe(
          orInternal("auth.listSessions"),
        );
        return Arr.map(rows, (row) => ({
          id: row.deviceId,
          label: row.label,
          scope: row.scope,
          createdAt: row.createdAt,
          lastSeenAt: row.createdAt,
          expiresAt: row.expiresAt,
          current: row.tokenHash === currentTokenHash,
        }));
      }),

    revokeSession: (input) =>
      Effect.gen(function* () {
        if (input.sessionId === input.currentDeviceId) {
          return yield* new BadRequestError({
            message: "Cannot revoke the current session. Use logout instead.",
          });
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const revoked = yield* revokeUserSessionByDeviceId(sql, {
          userId: input.userId,
          deviceId: input.sessionId,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.revokeSession"));
        if (!revoked) {
          return yield* new NotFoundError({
            message: `Session ${input.sessionId} not found.`,
          });
        }
      }),

    revokeNonCurrentSessionsForDeletion: (userId, currentTokenHash) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* revokeNonCurrentAndWatchSessions(sql, {
          userId,
          currentTokenHash,
          securityEventId: randomId(),
          nowMs,
        }).pipe(orInternal("auth.revokeNonCurrentSessionsForDeletion"));
      }),
  };
};

/**
 * Passkey registration, passkey sign-in, and opaque session verification
 * backed by `@simplewebauthn/server` and the D1 accounts store (ADR 0009).
 */
import type { AccountSession } from "@leveret/contract/Account";
import { type SessionScope, WebAuthnJsonObject } from "@leveret/contract/Auth";
import {
  BadRequestError,
  InternalError,
  NotFoundError,
  TooManyRequestsError,
  Unauthorized,
} from "@leveret/contract/Errors";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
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
  listActiveSessionsForUser,
  listPasskeyDescriptors,
  passkeyCheckBucket,
  pollWatchLinkCode,
  pruneExpiredWatchLinkCodes,
  revokeNonCurrentAndWatchSessions,
  revokeSessionBatch,
  revokeUserSessionByDeviceId,
  type StoredPasskey,
} from "./store.ts";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHECK_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
/** Each check sends two requests, so this allows 10 checks. */
const CHECK_MAX_REQUESTS_PER_WINDOW = 20;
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
    Effect.mapError(
      (error) =>
        new InternalError({
          message: `Failed to serialize WebAuthn options: ${String(error)}`,
        }),
    ),
  );

export interface PasskeyAuthService {
  readonly secureCookie: boolean;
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

const mapStoreError = (error: unknown): InternalError =>
  new InternalError({ message: String(error) });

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

const refusedPasskey = (): BadRequestError =>
  new BadRequestError({ message: "The passkey was not accepted." });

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
      ).pipe(
        Effect.mapError(
          (error) =>
            new BadRequestError({
              message: `Invalid WebAuthn authentication response: ${String(error)}`,
            }),
        ),
      );

      const passkey = yield* findPasskeyById(sql, parsedResponse.id).pipe(
        Effect.mapError(mapStoreError),
      );
      if (passkey === null) {
        return yield* new Unauthorized({ message: "Passkey authentication failed." });
      }

      const publicKeyBytes = yield* decodeBase64Bytes(passkey.publicKey).pipe(
        Effect.mapError(mapStoreError),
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
      Effect.mapError(mapStoreError),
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

    beginRegister: (deviceLabel) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const userId = randomId();
        const challengeId = randomId();
        const userIdBytes = new TextEncoder().encode(userId);
        const userIdBuf = new Uint8Array(new ArrayBuffer(userIdBytes.byteLength));
        userIdBuf.set(userIdBytes);

        const options = yield* Effect.tryPromise({
          try: () =>
            generateRegistrationOptions({
              rpName: config.rpName,
              rpID: config.rpId,
              userName: deviceLabel ?? "runner",
              userID: userIdBuf,
              userDisplayName: deviceLabel ?? "Leveret Runner",
              attestationType: "none",
              authenticatorSelection: {
                residentKey: "preferred",
                userVerification: "preferred",
              },
            }),
          catch: (error) => new InternalError({ message: String(error) }),
        });

        yield* insertChallenge(sql, {
          id: challengeId,
          challenge: options.challenge,
          kind: "register",
          userId,
          expiresAt: nowMs + CHALLENGE_TTL_MS,
        }).pipe(Effect.mapError(mapStoreError));

        const record = yield* toWebAuthnRecord(options);
        return { challengeId, options: record };
      }),

    completeRegister: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const challenge = yield* consumeChallenge(sql, input.challengeId, "register", nowMs).pipe(
          Effect.mapError(mapStoreError),
        );
        if (challenge === null || challenge.user_id === null) {
          return yield* new Unauthorized({
            message: "Registration challenge is invalid or expired.",
          });
        }

        const parsedResponse = yield* Schema.decodeUnknownEffect(RegistrationCredentialSchema)(
          input.response,
        ).pipe(
          Effect.mapError(
            (error) =>
              new BadRequestError({
                message: `Invalid WebAuthn registration response: ${String(error)}`,
              }),
          ),
        );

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
              expectedChallenge: challenge.challenge,
              expectedOrigin: expectedOrigins,
              expectedRPID: config.rpId,
              requireUserVerification: false,
            }),
          catch: () => new Unauthorized({ message: "Passkey registration verification failed." }),
        });

        if (!verification.verified) {
          return yield* new Unauthorized({ message: "Passkey registration verification failed." });
        }

        const { credential, userVerified } = verification.registrationInfo;
        const userId = challenge.user_id;
        const deviceId = randomId();
        const deviceLabel = input.deviceLabel ?? "Web Passkey";
        const publicKeyB64u = bytesToBase64Url(credential.publicKey);
        const transports = credential.transports ?? [];
        const sessionToken = randomToken(32);
        const tokenHash = yield* sha256HexString(sessionToken).pipe(Effect.mapError(mapStoreError));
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
        }).pipe(Effect.mapError(mapStoreError));

        return { userId, deviceId, sessionToken, expiresAt };
      }),

    beginLogin: Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const challengeId = randomId();
      const options = yield* Effect.tryPromise({
        try: () =>
          generateAuthenticationOptions({
            rpID: config.rpId,
            userVerification: "preferred",
          }),
        catch: (error) => new InternalError({ message: String(error) }),
      });

      yield* insertChallenge(sql, {
        id: challengeId,
        challenge: options.challenge,
        kind: "login",
        userId: null,
        expiresAt: nowMs + CHALLENGE_TTL_MS,
      }).pipe(Effect.mapError(mapStoreError));

      const record = yield* toWebAuthnRecord(options);
      return { challengeId, options: record };
    }),

    completeLogin: (input) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const challenge = yield* consumeChallenge(sql, input.challengeId, "login", nowMs).pipe(
          Effect.mapError(mapStoreError),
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
        const tokenHash = yield* sha256HexString(sessionToken).pipe(Effect.mapError(mapStoreError));
        const expiresAt = sessionEnd("full", nowMs, nowMs);

        yield* completeLoginBatch(sql, {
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
        }).pipe(Effect.mapError(mapStoreError));

        return { userId: passkey.userId, deviceId, sessionToken, expiresAt };
      }),

    verifySessionToken: (token) =>
      Effect.gen(function* () {
        if (token === "") {
          return yield* new Unauthorized({ message: "Missing session credentials." });
        }
        const tokenHash = yield* sha256HexString(token).pipe(
          Effect.mapError(() => new InternalError({ message: "Failed to hash session token." })),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        const session = yield* findActiveSession(sql, tokenHash, nowMs).pipe(
          Effect.mapError(mapStoreError),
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
          Effect.mapError(mapStoreError),
        );
        const options = yield* Effect.tryPromise({
          try: () =>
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
          catch: mapStoreError,
        });
        const challengeId = randomId();
        yield* insertChallenge(sql, {
          id: challengeId,
          challenge: options.challenge,
          kind: "check",
          userId,
          tokenHash,
          expiresAt: nowMs + CHALLENGE_TTL_MS,
        }).pipe(Effect.mapError(mapStoreError));
        return { challengeId, options: yield* toWebAuthnRecord(options) };
      }),

    completeCheck: ({ userId, tokenHash, challengeId, response }) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* limitChecks(userId, nowMs);
        const challenge = yield* consumeChallenge(sql, challengeId, "check", nowMs, tokenHash).pipe(
          Effect.mapError(mapStoreError),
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
        yield* completeCheckBatch(sql, {
          passkeyId: passkey.id,
          newCounter,
          userVerified,
          deviceLabel: passkey.deviceLabel,
          tokenHash,
          securityEventId: randomId(),
          nowMs,
        }).pipe(Effect.mapError(mapStoreError));
        // The session can end between the start of the request and the write.
        const session = yield* findActiveSession(sql, tokenHash, nowMs).pipe(
          Effect.mapError(mapStoreError),
        );
        if (session === null) {
          return yield* new Unauthorized({ message: "Session is invalid, expired, or revoked." });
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
      }).pipe(Effect.mapError(mapStoreError)),

    createWatchCode: (deviceLabel, clientKey) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const allowed = yield* consumeRateLimitBucket(sql, {
          key: `watch-code:${clientKey ?? "local"}`,
          nowMs,
          windowMs: WATCH_RATE_LIMIT_WINDOW_MS,
          maxRequests: WATCH_CODE_MAX_PER_WINDOW,
        }).pipe(Effect.mapError(mapStoreError));
        if (!allowed) {
          return yield* new TooManyRequestsError({
            message: "Too many watch pairing code requests. Try again later.",
          });
        }
        yield* pruneExpiredWatchLinkCodes(sql, nowMs).pipe(Effect.mapError(mapStoreError));
        const code = randomWatchCode();
        const pollSecret = randomToken(32);
        const pollSecretHash = yield* sha256HexString(pollSecret).pipe(
          Effect.mapError(mapStoreError),
        );
        const expiresAt = nowMs + WATCH_CODE_TTL_MS;
        yield* insertWatchLinkCode(sql, {
          code,
          pollSecretHash,
          deviceLabel: deviceLabel ?? "Apple Watch",
          createdAt: nowMs,
          expiresAt,
        }).pipe(Effect.mapError(mapStoreError));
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
        }).pipe(Effect.mapError(mapStoreError));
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
        }).pipe(Effect.mapError(mapStoreError));
        if (!ipAllowed) {
          return yield* new TooManyRequestsError({
            message: "Too many watch pairing attempts from this address. Try again later.",
          });
        }
        yield* pruneExpiredWatchLinkCodes(sql, nowMs).pipe(Effect.mapError(mapStoreError));
        const normalizedCode = Str.toUpperCase(Str.trim(input.code));
        if (normalizedCode.length !== 6) {
          return yield* new BadRequestError({
            message: "Watch pairing code must be 6 characters.",
          });
        }
        const deviceId = randomId();
        const sessionToken = randomToken(32);
        const sessionTokenHash = yield* sha256HexString(sessionToken).pipe(
          Effect.mapError(mapStoreError),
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
        }).pipe(Effect.mapError(mapStoreError));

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
          Effect.mapError(mapStoreError),
        );
        const result = yield* pollWatchLinkCode(sql, {
          code: normalizedCode,
          pollSecretHash,
          nowMs,
        }).pipe(Effect.mapError(mapStoreError));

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
          Effect.mapError(mapStoreError),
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
        }).pipe(Effect.mapError(mapStoreError));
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
        }).pipe(Effect.mapError(mapStoreError));
      }),
  };
};

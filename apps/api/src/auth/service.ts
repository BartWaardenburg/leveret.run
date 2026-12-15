/**
 * Passkey registration, passkey sign-in, and opaque session verification
 * backed by `@simplewebauthn/server` and the D1 accounts store (ADR 0009).
 */
import { WebAuthnJsonObject } from "@leveret/contract/Auth";
import { BadRequestError, InternalError, Unauthorized } from "@leveret/contract/Errors";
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
import type { WebAuthnConfig } from "./config.ts";
import {
  bytesToBase64Url,
  decodeBase64Bytes,
  randomId,
  randomToken,
  sha256HexString,
} from "./crypto.ts";
import {
  type AccountsSql,
  appendSecurityEvent,
  consumeChallenge,
  createDevice,
  createSession,
  createUserWithPasskey,
  findActiveSession,
  findPasskeyById,
  insertChallenge,
  revokeSession,
  updatePasskeyCounter,
} from "./store.ts";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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
  readonly verifySessionToken: (token: string) => Effect.Effect<
    {
      readonly userId: string;
      readonly deviceId: string;
      readonly tokenHash: string;
      readonly expiresAt: number;
    },
    Unauthorized
  >;
  readonly logoutSession: (tokenHash: string, userId: string) => Effect.Effect<void, InternalError>;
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

/** Constructs the passkey authentication service for one request context. */
export const makePasskeyAuthService = (
  sql: AccountsSql,
  config: WebAuthnConfig,
): PasskeyAuthService => {
  const expectedOrigins = Arr.fromIterable(config.origins);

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
          catch: (error) =>
            new Unauthorized({ message: `Passkey verification failed: ${String(error)}` }),
        });

        if (!verification.verified) {
          return yield* new Unauthorized({ message: "Passkey registration was not verified." });
        }

        const { credential } = verification.registrationInfo;
        const userId = challenge.user_id;
        const deviceId = randomId();
        const deviceLabel = input.deviceLabel ?? "Web Passkey";
        const publicKeyB64u = bytesToBase64Url(credential.publicKey);
        const transports = credential.transports ?? [];

        yield* createUserWithPasskey(sql, {
          userId,
          deviceId,
          deviceLabel,
          passkeyId: credential.id,
          publicKey: publicKeyB64u,
          counter: credential.counter,
          transports,
          nowMs,
        }).pipe(Effect.mapError(mapStoreError));

        const sessionToken = randomToken(32);
        const tokenHash = yield* sha256HexString(sessionToken).pipe(Effect.mapError(mapStoreError));
        const expiresAt = nowMs + SESSION_TTL_MS;

        yield* createSession(sql, {
          tokenHash,
          userId,
          deviceId,
          createdAt: nowMs,
          expiresAt,
        }).pipe(Effect.mapError(mapStoreError));

        yield* appendSecurityEvent(sql, {
          id: randomId(),
          userId,
          kind: "passkey_registered",
          createdAt: nowMs,
          detail: deviceLabel,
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

        const parsedResponse = yield* Schema.decodeUnknownEffect(AuthenticationCredentialSchema)(
          input.response,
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
          return yield* new Unauthorized({ message: "Unknown passkey credential." });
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
              expectedChallenge: challenge.challenge,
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
          catch: (error) =>
            new Unauthorized({ message: `Passkey assertion failed: ${String(error)}` }),
        });

        if (!verification.verified) {
          return yield* new Unauthorized({ message: "Passkey login was not verified." });
        }

        yield* updatePasskeyCounter(
          sql,
          passkey.id,
          verification.authenticationInfo.newCounter,
        ).pipe(Effect.mapError(mapStoreError));

        const deviceId = randomId();
        const deviceLabel = input.deviceLabel ?? passkey.deviceLabel;
        yield* createDevice(sql, {
          id: deviceId,
          userId: passkey.userId,
          label: deviceLabel,
          kind: "web",
          createdAt: nowMs,
        }).pipe(Effect.mapError(mapStoreError));

        const sessionToken = randomToken(32);
        const tokenHash = yield* sha256HexString(sessionToken).pipe(Effect.mapError(mapStoreError));
        const expiresAt = nowMs + SESSION_TTL_MS;

        yield* createSession(sql, {
          tokenHash,
          userId: passkey.userId,
          deviceId,
          createdAt: nowMs,
          expiresAt,
        }).pipe(Effect.mapError(mapStoreError));

        yield* appendSecurityEvent(sql, {
          id: randomId(),
          userId: passkey.userId,
          kind: "passkey_login",
          createdAt: nowMs,
          detail: deviceLabel,
        }).pipe(Effect.mapError(mapStoreError));

        return { userId: passkey.userId, deviceId, sessionToken, expiresAt };
      }),

    verifySessionToken: (token) =>
      Effect.gen(function* () {
        if (token === "") {
          return yield* new Unauthorized({ message: "Missing session credentials." });
        }
        const tokenHash = yield* sha256HexString(token).pipe(
          Effect.mapError(() => new Unauthorized({ message: "Failed to hash session token." })),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        const session = yield* findActiveSession(sql, tokenHash, nowMs).pipe(
          Effect.mapError(() => new Unauthorized({ message: "Session lookup failed." })),
        );
        if (session === null) {
          return yield* new Unauthorized({ message: "Session is invalid, expired, or revoked." });
        }
        return {
          userId: session.userId,
          deviceId: session.deviceId,
          tokenHash: session.tokenHash,
          expiresAt: session.expiresAt,
        };
      }),

    logoutSession: (tokenHash, userId) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        yield* revokeSession(sql, tokenHash, nowMs);
        yield* appendSecurityEvent(sql, {
          id: randomId(),
          userId,
          kind: "session_logout",
          createdAt: nowMs,
          detail: "logout",
        });
      }).pipe(Effect.mapError(mapStoreError)),
  };
};

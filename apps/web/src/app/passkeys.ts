/**
 * The WebAuthn ceremonies of the browser. The API sends the options as
 * WebAuthn JSON with base64url byte fields, and it reads the credential back
 * in the same JSON form (`@simplewebauthn/server`). The conversion is pure;
 * only `Passkeys.layerBrowser` touches `navigator.credentials`.
 */
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { base64ToBytes, bytesToBase64Url } from "./base64.ts";

/** A passkey ceremony did not complete: no support, a refusal, or bad options. */
export class PasskeyFailed extends Schema.TaggedError<PasskeyFailed>()(
  "@leveret/web/PasskeyFailed",
  { message: Schema.String },
) {}

/** The runner closed the passkey dialog, or it timed out. The browser does not tell the two apart. */
export class PasskeyDismissed extends Schema.TaggedError<PasskeyDismissed>()(
  "@leveret/web/PasskeyDismissed",
  { message: Schema.String },
) {}

const UserVerification = Schema.Literals(["discouraged", "preferred", "required"]);

const Descriptor = Schema.Struct({ id: Schema.String, type: Schema.Literal("public-key") });

/** The registration options of the API, as WebAuthn JSON. */
const CreationOptionsJson = Schema.Struct({
  challenge: Schema.String,
  rp: Schema.Struct({ name: Schema.String, id: Schema.optional(Schema.String) }),
  user: Schema.Struct({ id: Schema.String, name: Schema.String, displayName: Schema.String }),
  pubKeyCredParams: Schema.Array(
    Schema.Struct({ alg: Schema.Finite, type: Schema.Literal("public-key") }),
  ),
  timeout: Schema.optional(Schema.Finite),
  attestation: Schema.optional(Schema.Literals(["none", "indirect", "direct", "enterprise"])),
  excludeCredentials: Schema.optional(Schema.Array(Descriptor)),
  authenticatorSelection: Schema.optional(
    Schema.Struct({
      authenticatorAttachment: Schema.optional(Schema.Literals(["platform", "cross-platform"])),
      residentKey: Schema.optional(Schema.Literals(["discouraged", "preferred", "required"])),
      requireResidentKey: Schema.optional(Schema.Boolean),
      userVerification: Schema.optional(UserVerification),
    }),
  ),
});

/** The sign-in options of the API, as WebAuthn JSON. */
const RequestOptionsJson = Schema.Struct({
  challenge: Schema.String,
  timeout: Schema.optional(Schema.Finite),
  rpId: Schema.optional(Schema.String),
  allowCredentials: Schema.optional(Schema.Array(Descriptor)),
  userVerification: Schema.optional(UserVerification),
});

/** The transports that the API accepts in a registration response. */
const TRANSPORTS: ReadonlyArray<string> = [
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
];

const bytes = (
  field: string,
  text: string,
): Effect.Effect<Uint8Array<ArrayBuffer>, PasskeyFailed> => {
  const decoded = base64ToBytes(text);
  return decoded === null
    ? Effect.fail(new PasskeyFailed({ message: `The passkey options hold a bad ${field}.` }))
    : Effect.succeed(decoded);
};

const descriptors = (
  list: ReadonlyArray<typeof Descriptor.Type> | undefined,
): Effect.Effect<Array<PublicKeyCredentialDescriptor>, PasskeyFailed> =>
  Effect.forEach(list ?? [], (item) =>
    Effect.map(bytes("credential id", item.id), (id) => ({ id, type: item.type })),
  );

const badOptions = (): PasskeyFailed =>
  new PasskeyFailed({ message: "The passkey options of the API did not decode." });

/** The registration options of the API as the browser takes them. */
export const creationOptions = (
  json: Readonly<Record<string, unknown>>,
): Effect.Effect<PublicKeyCredentialCreationOptions, PasskeyFailed> =>
  Effect.gen(function* () {
    const options = yield* Schema.decodeUnknownEffect(CreationOptionsJson)(json).pipe(
      Effect.mapError(badOptions),
    );
    const selection = options.authenticatorSelection;
    return {
      challenge: yield* bytes("challenge", options.challenge),
      rp: { name: options.rp.name, ...(options.rp.id === undefined ? {} : { id: options.rp.id }) },
      user: {
        id: yield* bytes("user id", options.user.id),
        name: options.user.name,
        displayName: options.user.displayName,
      },
      pubKeyCredParams: Arr.map(options.pubKeyCredParams, (param) => ({
        alg: param.alg,
        type: param.type,
      })),
      excludeCredentials: yield* descriptors(options.excludeCredentials),
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      ...(options.attestation === undefined ? {} : { attestation: options.attestation }),
      ...(selection === undefined
        ? {}
        : {
            authenticatorSelection: {
              ...(selection.authenticatorAttachment === undefined
                ? {}
                : { authenticatorAttachment: selection.authenticatorAttachment }),
              ...(selection.residentKey === undefined
                ? {}
                : { residentKey: selection.residentKey }),
              ...(selection.requireResidentKey === undefined
                ? {}
                : { requireResidentKey: selection.requireResidentKey }),
              ...(selection.userVerification === undefined
                ? {}
                : { userVerification: selection.userVerification }),
            },
          }),
    };
  });

/** The sign-in options of the API as the browser takes them. */
export const requestOptions = (
  json: Readonly<Record<string, unknown>>,
): Effect.Effect<PublicKeyCredentialRequestOptions, PasskeyFailed> =>
  Effect.gen(function* () {
    const options = yield* Schema.decodeUnknownEffect(RequestOptionsJson)(json).pipe(
      Effect.mapError(badOptions),
    );
    return {
      challenge: yield* bytes("challenge", options.challenge),
      allowCredentials: yield* descriptors(options.allowCredentials),
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      ...(options.rpId === undefined ? {} : { rpId: options.rpId }),
      ...(options.userVerification === undefined
        ? {}
        : { userVerification: options.userVerification }),
    };
  });

const base64Url = (buffer: ArrayBuffer): string => bytesToBase64Url(new Uint8Array(buffer));

const attachment = (credential: PublicKeyCredential): Record<string, string> =>
  credential.authenticatorAttachment === "platform" ||
  credential.authenticatorAttachment === "cross-platform"
    ? { authenticatorAttachment: credential.authenticatorAttachment }
    : {};

/**
 * The transports of a new credential that the API accepts. Some browsers
 * have no `getTransports` method: the JSON then has no `transports` field.
 */
const transports = (response: AuthenticatorAttestationResponse): Record<string, unknown> =>
  typeof response.getTransports === "function"
    ? {
        transports: Arr.filter(response.getTransports(), (transport) =>
          TRANSPORTS.includes(transport),
        ),
      }
    : {};

/** A new credential as the registration JSON that the API verifies. */
const registrationJson = (
  credential: PublicKeyCredential,
  response: AuthenticatorAttestationResponse,
): Record<string, unknown> => ({
  id: credential.id,
  rawId: base64Url(credential.rawId),
  type: "public-key",
  response: {
    clientDataJSON: base64Url(response.clientDataJSON),
    attestationObject: base64Url(response.attestationObject),
    ...transports(response),
  },
  clientExtensionResults: {},
  ...attachment(credential),
});

/** An assertion as the sign-in JSON that the API verifies. */
const authenticationJson = (
  credential: PublicKeyCredential,
  response: AuthenticatorAssertionResponse,
): Record<string, unknown> => ({
  id: credential.id,
  rawId: base64Url(credential.rawId),
  type: "public-key",
  response: {
    clientDataJSON: base64Url(response.clientDataJSON),
    authenticatorData: base64Url(response.authenticatorData),
    signature: base64Url(response.signature),
    ...(response.userHandle === null ? {} : { userHandle: base64Url(response.userHandle) }),
  },
  clientExtensionResults: {},
  ...attachment(credential),
});

/** The credentials container of a browser that supports passkeys. */
const browserCredentials: Effect.Effect<CredentialsContainer, PasskeyFailed> = Effect.suspend(() =>
  typeof PublicKeyCredential === "undefined" ||
  typeof navigator === "undefined" ||
  navigator.credentials === undefined
    ? Effect.fail(new PasskeyFailed({ message: "This browser has no passkey support." }))
    : Effect.succeed(navigator.credentials),
);

/**
 * The text of a request without an answer. The browser gives the same error
 * after a cancel, after a timeout and on a device without the passkey.
 */
export const NO_PASSKEY = "No passkey was confirmed.";

const ceremonyFailed = (cause: unknown): PasskeyFailed | PasskeyDismissed =>
  cause instanceof DOMException && cause.name === "NotAllowedError"
    ? new PasskeyDismissed({ message: NO_PASSKEY })
    : new PasskeyFailed({ message: "The passkey request failed." });

/** The browser refuses a new passkey on an authenticator that holds one of the excluded ones. */
const registrationFailed = (cause: unknown): PasskeyFailed | PasskeyDismissed =>
  cause instanceof DOMException && cause.name === "InvalidStateError"
    ? new PasskeyFailed({ message: "This device already has a passkey for this account." })
    : ceremonyFailed(cause);

/**
 * The passkey ceremonies: each takes the API options and gives the credential
 * JSON. An interruption closes the dialog. The browser allows one request at a
 * time, so an open one makes the next one fail.
 */
export class Passkeys extends Context.Service<
  Passkeys,
  {
    readonly register: (
      options: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<Record<string, unknown>, PasskeyFailed | PasskeyDismissed>;
    readonly authenticate: (
      options: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<Record<string, unknown>, PasskeyFailed | PasskeyDismissed>;
  }
>()("@leveret/web/Passkeys") {
  /** The ceremonies of the browser, through `navigator.credentials`. */
  static readonly layerBrowser = Layer.succeed(Passkeys, {
    register: (json) =>
      Effect.gen(function* () {
        const credentials = yield* browserCredentials;
        const publicKey = yield* creationOptions(json);
        const credential = yield* Effect.tryPromise({
          try: (signal) => credentials.create({ publicKey, signal }),
          catch: registrationFailed,
        });
        if (
          !(credential instanceof PublicKeyCredential) ||
          !(credential.response instanceof AuthenticatorAttestationResponse)
        ) {
          return yield* new PasskeyFailed({ message: "The browser gave no passkey." });
        }
        return registrationJson(credential, credential.response);
      }),
    authenticate: (json) =>
      Effect.gen(function* () {
        const credentials = yield* browserCredentials;
        const publicKey = yield* requestOptions(json);
        const credential = yield* Effect.tryPromise({
          try: (signal) => credentials.get({ publicKey, signal }),
          catch: ceremonyFailed,
        });
        if (
          !(credential instanceof PublicKeyCredential) ||
          !(credential.response instanceof AuthenticatorAssertionResponse)
        ) {
          return yield* new PasskeyFailed({ message: "The browser gave no passkey." });
        }
        return authenticationJson(credential, credential.response);
      }),
  });
}

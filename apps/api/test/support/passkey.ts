/** A passkey in software (ES256), for the tests that sign a challenge of the API. */
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { bytesToBase64Url, randomToken } from "../../src/auth/crypto.ts";

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };

/** The flags of the authenticator data: user present, user verified, and a new credential. */
const PRESENT = 0x01;
const VERIFIED = 0x04;
const ATTESTED = 0x40;

const ClientData = Schema.fromJsonString(
  Schema.Struct({ type: Schema.String, challenge: Schema.String, origin: Schema.String }),
);

export interface TestPasskey {
  readonly id: string;
  /** The COSE key as the accounts database holds it. */
  readonly publicKey: string;
  /** The response JSON of a browser for the challenge of a new passkey. */
  readonly register: (challenge: string, gesture?: Gesture) => Effect.Effect<ResponseJson>;
  /** The response JSON of a browser for a challenge. */
  readonly answer: (challenge: string, gesture?: Gesture) => Effect.Effect<ResponseJson>;
}

type ResponseJson = Readonly<Record<string, unknown>>;

/**
 * What the runner does at the passkey request: `verified` with a finger, a
 * face or a PIN, or only `present` with a touch.
 */
export type Gesture = "verified" | "present";

const flagsOf = (gesture: Gesture): number =>
  gesture === "verified" ? PRESENT | VERIFIED : PRESENT;

const join = (...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(Arr.flatMap(parts, (part) => Array.from(part)));

const sha256 = (bytes: Uint8Array<ArrayBuffer>): Effect.Effect<Uint8Array> =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)),
    (digest) => new Uint8Array(digest),
  );

/** One number of a signature as a DER integer. The zero in front keeps it positive. */
const derInteger = (bytes: Uint8Array): Uint8Array => {
  const start = bytes.findIndex((byte) => byte !== 0);
  const digits = join([0], bytes.subarray(start));
  const body = (digits[1] ?? 0) < 0x80 ? digits.subarray(1) : digits;
  return join([0x02, body.length], body);
};

/** The two numbers of a WebCrypto signature in the DER form of WebAuthn. */
const derSignature = (raw: Uint8Array): Uint8Array => {
  const numbers = join(derInteger(raw.subarray(0, 32)), derInteger(raw.subarray(32)));
  return join([0x30, numbers.length], numbers);
};

/** A passkey with an identifier of `idBytes` random bytes. */
export const makePasskeyOf = (idBytes: number): Effect.Effect<TestPasskey> =>
  Effect.gen(function* () {
    const { privateKey, publicKey } = yield* Effect.promise(() =>
      crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]),
    );
    const { x = "", y = "" } = yield* Effect.promise(() =>
      crypto.subtle.exportKey("jwk", publicKey),
    );
    const coseKey = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, isoBase64URL.toBuffer(x)],
        [-3, isoBase64URL.toBuffer(y)],
      ]),
    );
    const id = randomToken(idBytes);
    const relyingParty = yield* sha256(join(new TextEncoder().encode("localhost")));
    const clientBytesOf = (type: string, challenge: string) =>
      Schema.encodeEffect(ClientData)({ type, challenge, origin: "http://localhost" }).pipe(
        Effect.map((text) => join(new TextEncoder().encode(text))),
        Effect.orDie,
      );
    let counter = 0;
    return {
      id,
      publicKey: bytesToBase64Url(coseKey),
      register: (challenge, gesture = "verified") =>
        Effect.gen(function* () {
          const clientBytes = yield* clientBytesOf("webauthn.create", challenge);
          const credentialId = isoBase64URL.toBuffer(id);
          const authenticatorData = join(
            relyingParty,
            [flagsOf(gesture) | ATTESTED, 0, 0, 0, 0],
            Arr.makeBy(16, () => 0),
            [credentialId.length >> 8, credentialId.length & 0xff],
            credentialId,
            coseKey,
          );
          const attestation = isoCBOR.encode(
            new Map<string, string | Uint8Array | Map<string, string>>([
              ["fmt", "none"],
              ["attStmt", new Map<string, string>()],
              ["authData", authenticatorData],
            ]),
          );
          return {
            id,
            rawId: id,
            type: "public-key",
            response: {
              clientDataJSON: bytesToBase64Url(clientBytes),
              attestationObject: bytesToBase64Url(attestation),
            },
            clientExtensionResults: {},
          };
        }),
      answer: (challenge, gesture = "verified") =>
        Effect.gen(function* () {
          counter += 1;
          const clientBytes = yield* clientBytesOf("webauthn.get", challenge);
          const authenticatorData = join(relyingParty, [flagsOf(gesture), 0, 0, 0, counter]);
          const signed = join(authenticatorData, yield* sha256(clientBytes));
          const signature = yield* Effect.promise(() =>
            crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, signed),
          );
          return {
            id,
            rawId: id,
            type: "public-key",
            response: {
              clientDataJSON: bytesToBase64Url(clientBytes),
              authenticatorData: bytesToBase64Url(authenticatorData),
              signature: bytesToBase64Url(derSignature(new Uint8Array(signature))),
            },
            clientExtensionResults: {},
          };
        }),
    };
  });

export const makePasskey: Effect.Effect<TestPasskey> = makePasskeyOf(16);

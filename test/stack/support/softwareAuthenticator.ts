/**
 * Minimal software WebAuthn authenticator (ES256 / P-256, `none` attestation)
 * for exercising real passkey registration and login in the local stack lane.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const ClientDataSchema = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literals(["webauthn.create", "webauthn.get"]),
    challenge: Schema.String,
    origin: Schema.String,
    crossOrigin: Schema.Boolean,
  }),
);

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const b64 = btoa(binary);
  return Str.replace(/=+$/u, "")(Str.replaceAll("/", "_")(Str.replaceAll("+", "-")(b64)));
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
};

const concatBytes = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

const sha256 = (bytes: Uint8Array): Effect.Effect<Uint8Array> =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", toArrayBuffer(bytes))).pipe(
    Effect.map((digest) => new Uint8Array(digest)),
  );

const cborHead = (major: number, value: number): Uint8Array => {
  const prefix = major << 5;
  if (value < 24) {
    return new Uint8Array([prefix | value]);
  }
  if (value < 256) {
    return new Uint8Array([prefix | 24, value]);
  }
  return new Uint8Array([prefix | 25, (value >>> 8) & 0xff, value & 0xff]);
};

const cborUint = (value: number): Uint8Array => cborHead(0, value);
const cborNegInt = (value: number): Uint8Array => cborHead(1, -1 - value);
const cborBytes = (bytes: Uint8Array): Uint8Array =>
  concatBytes([cborHead(2, bytes.byteLength), bytes]);
const cborText = (text: string): Uint8Array => {
  const encoded = new TextEncoder().encode(text);
  return concatBytes([cborHead(3, encoded.byteLength), encoded]);
};
const cborMap = (entries: ReadonlyArray<readonly [Uint8Array, Uint8Array]>): Uint8Array =>
  concatBytes([cborHead(5, entries.length), ...Arr.flatMap(entries, ([k, v]) => [k, v])]);

const trimDerInteger = (bytes: Uint8Array): Uint8Array => {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start += 1;
  }
  const slice = bytes.subarray(start);
  if ((slice[0] ?? 0) >= 0x80) {
    return concatBytes([new Uint8Array([0x00]), slice]);
  }
  return slice;
};

/** Converts a 64-byte IEEE P1363 ECDSA P-256 signature (`r || s`) to ASN.1 DER. */
const p1363ToDer = (raw: Uint8Array): Uint8Array => {
  const r = trimDerInteger(raw.subarray(0, 32));
  const s = trimDerInteger(raw.subarray(32, 64));
  const seqLen = 2 + r.byteLength + 2 + s.byteLength;
  return concatBytes([
    new Uint8Array([0x30, seqLen, 0x02, r.byteLength]),
    r,
    new Uint8Array([0x02, s.byteLength]),
    s,
  ]);
};

const uint32Be = (value: number): Uint8Array =>
  new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);

interface SoftwareAuthenticator {
  readonly credentialId: string;
  readonly register: (
    challenge: string,
    rpId: string,
    origin: string,
  ) => Effect.Effect<Readonly<Record<string, unknown>>>;
  readonly authenticate: (
    challenge: string,
    rpId: string,
    origin: string,
  ) => Effect.Effect<Readonly<Record<string, unknown>>>;
}

/** Creates an in-memory ES256 software authenticator for stack tests. */
export const makeSoftwareAuthenticator: Effect.Effect<SoftwareAuthenticator> = Effect.gen(
  function* () {
    const keyPair = yield* Effect.promise(() =>
      crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]),
    );
    const rawPublicKey = yield* Effect.promise(() =>
      crypto.subtle.exportKey("raw", keyPair.publicKey),
    ).pipe(Effect.map((buf) => new Uint8Array(buf)));

    const x = rawPublicKey.subarray(1, 33);
    const y = rawPublicKey.subarray(33, 65);
    const cosePublicKey = cborMap([
      [cborUint(1), cborUint(2)], // kty: EC2
      [cborUint(3), cborNegInt(-7)], // alg: ES256
      [cborNegInt(-1), cborUint(1)], // crv: P-256
      [cborNegInt(-2), cborBytes(x)], // x
      [cborNegInt(-3), cborBytes(y)], // y
    ]);

    const credIdBytes = new Uint8Array(16);
    crypto.getRandomValues(credIdBytes);
    const credIdB64u = toBase64Url(credIdBytes);
    let signCount = 0;

    return {
      credentialId: credIdB64u,

      register: (challenge, rpId, origin) =>
        Effect.gen(function* () {
          signCount += 1;
          const clientDataStr = yield* Schema.encodeUnknownEffect(ClientDataSchema)({
            type: "webauthn.create",
            challenge,
            origin,
            crossOrigin: false,
          }).pipe(Effect.orDie);
          const clientDataBytes = new TextEncoder().encode(clientDataStr);
          const rpIdHash = yield* sha256(new TextEncoder().encode(rpId));
          const flags = new Uint8Array([0x45]); // UP | UV | AT
          const aaguid = new Uint8Array(16);
          const credIdLen = new Uint8Array([
            (credIdBytes.byteLength >>> 8) & 0xff,
            credIdBytes.byteLength & 0xff,
          ]);
          const authData = concatBytes([
            rpIdHash,
            flags,
            uint32Be(signCount),
            aaguid,
            credIdLen,
            credIdBytes,
            cosePublicKey,
          ]);
          const attestationObject = cborMap([
            [cborText("fmt"), cborText("none")],
            [cborText("attStmt"), cborMap([])],
            [cborText("authData"), cborBytes(authData)],
          ]);

          return {
            id: credIdB64u,
            rawId: credIdB64u,
            type: "public-key",
            response: {
              clientDataJSON: toBase64Url(clientDataBytes),
              attestationObject: toBase64Url(attestationObject),
              transports: ["internal"],
            },
            clientExtensionResults: {},
          };
        }),

      authenticate: (challenge, rpId, origin) =>
        Effect.gen(function* () {
          signCount += 1;
          const clientDataStr = yield* Schema.encodeUnknownEffect(ClientDataSchema)({
            type: "webauthn.get",
            challenge,
            origin,
            crossOrigin: false,
          }).pipe(Effect.orDie);
          const clientDataBytes = new TextEncoder().encode(clientDataStr);
          const clientDataHash = yield* sha256(clientDataBytes);
          const rpIdHash = yield* sha256(new TextEncoder().encode(rpId));
          const authData = concatBytes([rpIdHash, new Uint8Array([0x05]), uint32Be(signCount)]);
          const signedPayload = concatBytes([authData, clientDataHash]);
          const rawSig = yield* Effect.promise(() =>
            crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              keyPair.privateKey,
              toArrayBuffer(signedPayload),
            ),
          ).pipe(Effect.map((buf) => new Uint8Array(buf)));
          const derSig = p1363ToDer(rawSig);

          return {
            id: credIdB64u,
            rawId: credIdB64u,
            type: "public-key",
            response: {
              clientDataJSON: toBase64Url(clientDataBytes),
              authenticatorData: toBase64Url(authData),
              signature: toBase64Url(derSig),
            },
            clientExtensionResults: {},
          };
        }),
    };
  },
);

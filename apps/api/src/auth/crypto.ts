/**
 * WebCrypto helpers for opaque session tokens, SHA-256 hashing, and
 * base64 / base64url encoding. Uses standard Web APIs only (Workers + Node 24).
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

class AuthCryptoError extends Schema.TaggedError<AuthCryptoError>()(
  "@leveret/api/AuthCryptoError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

/** Encodes raw bytes to URL-safe base64 without padding. */
export const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const b64 = btoa(binary);
  return Str.replace(/=+$/u, "")(Str.replaceAll("/", "_")(Str.replaceAll("+", "-")(b64)));
};

/** Decodes a standard or URL-safe base64 string into a `Uint8Array<ArrayBuffer>`. */
export const decodeBase64Bytes = (
  encoded: string,
): Effect.Effect<Uint8Array<ArrayBuffer>, AuthCryptoError> =>
  Effect.try({
    try: () => {
      const normalized = Str.replaceAll("_", "/")(Str.replaceAll("-", "+")(Str.trim(encoded)));
      const padLen = (4 - (normalized.length % 4)) % 4;
      const padded = `${normalized}${Str.repeat(padLen)("=")}`;
      const binary = atob(padded);
      const buffer = new ArrayBuffer(binary.length);
      const out = new Uint8Array(buffer);
      for (let i = 0; i < binary.length; i += 1) {
        out[i] = Option.getOrElse(Str.charCodeAt(i)(binary), () => 0);
      }
      return out;
    },
    catch: (error) =>
      new AuthCryptoError({
        operation: "decodeBase64Bytes",
        message: String(error),
      }),
  });

/** Generates a cryptographically random base64url token of `byteLength` bytes. */
export const randomToken = (byteLength = 32): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
};

const WATCH_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const WATCH_CODE_LENGTH = 6;
const WATCH_CODE_REJECTION_LIMIT = 248; // 31 * 8

/** Generates a 6-character uppercase watch pairing code without ambiguous glyphs. */
export const randomWatchCode = (): string => {
  const chars: Array<string> = [];
  const buf = new Uint8Array(16);
  while (chars.length < WATCH_CODE_LENGTH) {
    crypto.getRandomValues(buf);
    for (const byte of buf) {
      if (byte < WATCH_CODE_REJECTION_LIMIT && chars.length < WATCH_CODE_LENGTH) {
        const ch = Option.getOrElse(
          Str.charAt(byte % WATCH_CODE_ALPHABET.length)(WATCH_CODE_ALPHABET),
          () => "2",
        );
        chars.push(ch);
      }
    }
  }
  return Arr.join(chars, "");
};

/** Generates a random 128-bit hex identifier using `crypto.getRandomValues`. */
export const randomId = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Arr.join(
    Arr.map(Array.from(bytes), (b) => Str.padStart(2, "0")(b.toString(16))),
    "",
  );
};

/** Computes lowercase hex SHA-256 of a UTF-8 string. */
export const sha256HexString = (value: string): Effect.Effect<string, AuthCryptoError> =>
  Effect.tryPromise({
    try: () => {
      const encoded = new TextEncoder().encode(value);
      const buffer = new ArrayBuffer(encoded.byteLength);
      new Uint8Array(buffer).set(encoded);
      return crypto.subtle.digest("SHA-256", buffer);
    },
    catch: (error) =>
      new AuthCryptoError({
        operation: "sha256HexString",
        message: String(error),
      }),
  }).pipe(
    Effect.map((digest) =>
      Arr.join(
        Arr.map(Array.from(new Uint8Array(digest)), (b) => Str.padStart(2, "0")(b.toString(16))),
        "",
      ),
    ),
  );

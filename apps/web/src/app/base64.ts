/**
 * Base64 and base64url codecs for bytes. They run the same in the browser,
 * in Node and in workerd, and they never throw: a decode of text with a
 * character outside the alphabet gives `null`.
 */

import * as Arr from "effect/Array";
import * as Str from "effect/String";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** The 6-bit value of each character of both alphabets. */
const SEXTETS: ReadonlyMap<string, number> = new Map([
  ...Array.from(ALPHABET, (char, index): [string, number] => [char, index]),
  ["-", 62],
  ["_", 63],
]);

const charAt = (alphabet: string, index: number): string => alphabet[index] ?? "";

const encodeWith = (bytes: Uint8Array, alphabet: string, pad: boolean): string => {
  const parts: Array<string> = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const triple = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    parts.push(
      charAt(alphabet, (triple >> 18) & 63),
      charAt(alphabet, (triple >> 12) & 63),
      second === undefined ? (pad ? "=" : "") : charAt(alphabet, (triple >> 6) & 63),
      third === undefined ? (pad ? "=" : "") : charAt(alphabet, triple & 63),
    );
  }
  return Arr.join(parts, "");
};

/** Bytes as standard base64 with padding, as the FIT import payload needs. */
export const bytesToBase64 = (bytes: Uint8Array): string => encodeWith(bytes, ALPHABET, true);

/** Bytes as base64url without padding, as WebAuthn JSON uses. */
export const bytesToBase64Url = (bytes: Uint8Array): string =>
  encodeWith(bytes, URL_ALPHABET, false);

/**
 * The bytes of base64 or base64url text, with or without padding. A
 * character outside both alphabets, or a length that no encoding gives,
 * returns `null`.
 */
export const base64ToBytes = (text: string): Uint8Array<ArrayBuffer> | null => {
  const body = Str.replace(/=+$/u, "")(text);
  if (body.length % 4 === 1) {
    return null;
  }
  const bytes = new Uint8Array(new ArrayBuffer(Math.floor((body.length * 3) / 4)));
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (const char of body) {
    const sextet = SEXTETS.get(char);
    if (sextet === undefined) {
      return null;
    }
    buffer = ((buffer << 6) | sextet) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[written] = (buffer >> bits) & 0xff;
      written += 1;
    }
  }
  return bytes;
};

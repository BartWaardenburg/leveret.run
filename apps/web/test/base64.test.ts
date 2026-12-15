import { Buffer } from "node:buffer";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { base64ToBytes, bytesToBase64, bytesToBase64Url } from "../src/app/base64.ts";

/** Byte arrays of every length from 0 to 9 and one long array, with all byte values. */
const SAMPLES: ReadonlyArray<Uint8Array> = [
  ...Arr.makeBy(
    10,
    (length) => new Uint8Array(Arr.makeBy(length, (index) => (index * 97 + 251) % 256)),
  ),
  new Uint8Array(Arr.makeBy(1024, (index) => index % 256)),
];

describe("the base64 codecs", () => {
  it.each(SAMPLES)("match Node for %#", (bytes) => {
    const node = Buffer.from(bytes);
    expect(bytesToBase64(bytes)).toBe(node.toString("base64"));
    expect(bytesToBase64Url(bytes)).toBe(node.toString("base64url"));
    expect(base64ToBytes(node.toString("base64"))).toStrictEqual(new Uint8Array(bytes));
    expect(base64ToBytes(node.toString("base64url"))).toStrictEqual(new Uint8Array(bytes));
  });

  it("rejects text outside the alphabets and impossible lengths", () => {
    expect(base64ToBytes("ab$d")).toBeNull();
    expect(base64ToBytes("abcde")).toBeNull();
  });
});

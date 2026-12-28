import routePackVector from "../../contract/vectors/route-pack.json" with { type: "json" };
import {
  bytesToHex,
  decodeRoutePack,
  encodeRoutePack,
  hexToBytes8,
  ringAreaM2,
  ROUTE_PACK_FLAG_DROPPED_CLASSES,
  ROUTE_PACK_FORMAT_VERSION,
  type RoutePack,
  type RoutePackClass,
  type RoutePackLayer,
  routePackBoundsE5,
  simplifyRing,
} from "../src/RoutePack.ts";
import { type GeoPoint } from "../src/Route.ts";
import { describe, expect, it } from "vite-plus/test";

/**
 * Deterministic golden pack shared with `swift/LeveretCore` tests
 * (`packages/contract/vectors/route-pack.json`).
 */
const GOLDEN_PACK: RoutePack = {
  version: ROUTE_PACK_FORMAT_VERSION,
  flags: 0,
  bufferM: 750,
  bounds: {
    originLatE5: 5_236_000,
    originLonE5: 490_000,
    extentLatE5: 200,
    extentLonE5: 300,
  },
  routeHash: "0123456789abcdef",
  tilesetHash: "fedcba9876543210",
  layers: [
    {
      kind: "waterArea",
      lod: 0,
      geometry: "polygon",
      features: [
        [
          [
            { lat: 52.3601, lon: 4.9002 },
            { lat: 52.3605, lon: 4.9002 },
            { lat: 52.3605, lon: 4.9008 },
            { lat: 52.3601, lon: 4.9008 },
          ],
        ],
      ],
    },
    {
      kind: "path",
      lod: 0,
      geometry: "line",
      features: [
        [
          { lat: 52.36, lon: 4.9 },
          { lat: 52.361, lon: 4.9015 },
          { lat: 52.362, lon: 4.903 },
        ],
      ],
    },
    {
      kind: "roadMajor",
      lod: 1,
      geometry: "line",
      features: [
        [
          { lat: 52.36, lon: 4.902 },
          { lat: 52.362, lon: 4.902 },
        ],
      ],
    },
  ],
};

/**
 * Exact byte sequence of `GOLDEN_PACK` in lowercase hexadecimal.
 * Keep in sync with `packages/contract/vectors/route-pack.json`.
 */
const GOLDEN_HEX =
  "4c5250310100ee0220e54f00107a0700c80000002c0100000123456789abcdeffedcba987654321003" +
  "0100020b0000000101041428500000784f00" +
  "0700010c00000001030000c801ac02c801ac02" +
  "050101080000000102009003900300";

const makePrng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

const randomPoints = (count: number, nextPoint: () => GeoPoint): ReadonlyArray<GeoPoint> =>
  Array.from({ length: count }, nextPoint);

const randomLineLayer = (
  kind: RoutePackClass,
  rand: () => number,
  nextPoint: () => GeoPoint,
): RoutePackLayer | null => {
  const count = Math.floor(rand() * 4);
  if (count === 0) return null;
  const features = Array.from({ length: count }, () =>
    randomPoints(2 + Math.floor(rand() * 6), nextPoint),
  );
  return { kind, lod: 0, geometry: "line", features };
};

const randomPolygonLayer = (
  kind: RoutePackClass,
  rand: () => number,
  nextPoint: () => GeoPoint,
): RoutePackLayer | null => {
  const count = Math.floor(rand() * 3);
  if (count === 0) return null;
  const features = Array.from({ length: count }, () =>
    Array.from({ length: 1 + Math.floor(rand() * 2) }, () =>
      randomPoints(3 + Math.floor(rand() * 5), nextPoint),
    ),
  );
  return { kind, lod: 0, geometry: "polygon", features };
};

describe("RoutePack LRP1 codec", () => {
  it("encodes and decodes the golden pack to exact bytes", () => {
    const encoded = encodeRoutePack(GOLDEN_PACK);
    expect(encoded).not.toBeNull();
    if (encoded === null) {
      return;
    }
    expect(bytesToHex(encoded)).toBe(GOLDEN_HEX);
    const decoded = decodeRoutePack(encoded);
    expect(decoded).toEqual(GOLDEN_PACK);
  });

  it("rejects every truncated prefix of the golden pack", () => {
    const encoded = encodeRoutePack(GOLDEN_PACK);
    expect(encoded).not.toBeNull();
    if (encoded === null) {
      return;
    }
    for (let len = 0; len < encoded.length; len += 1) {
      expect(decodeRoutePack(encoded.slice(0, len))).toBeNull();
    }
  });

  it("rejects bad magic, unknown version, and trailing garbage", () => {
    const encoded = encodeRoutePack(GOLDEN_PACK);
    expect(encoded).not.toBeNull();
    if (encoded === null) {
      return;
    }

    const badMagic = encoded.slice();
    badMagic[0] = 0x58;
    expect(decodeRoutePack(badMagic)).toBeNull();

    const badVersion = encoded.slice();
    badVersion[4] = 2;
    expect(decodeRoutePack(badVersion)).toBeNull();

    const trailing = new Uint8Array(encoded.length + 1);
    trailing.set(encoded, 0);
    trailing[encoded.length] = 0x00;
    expect(decodeRoutePack(trailing)).toBeNull();
  });

  it("skips layers with an unknown class or lod while keeping known layers readable", () => {
    const encoded = encodeRoutePack(GOLDEN_PACK);
    expect(encoded).not.toBeNull();
    if (encoded === null) {
      return;
    }

    // Splice an unknown class (99) and an unknown lod (3) layer between header and known layers.
    const unknownClassBody = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const unknownLodBody = new Uint8Array([0xaa, 0xbb]);
    const extraLen = 7 + unknownClassBody.length + 7 + unknownLodBody.length;
    const patched = new Uint8Array(encoded.length + extraLen);

    // Header (41 bytes), increment layerCount by 2.
    patched.set(encoded.slice(0, 41), 0);
    patched[40] = (encoded[40] ?? 0) + 2;

    const view = new DataView(patched.buffer);
    let offset = 41;

    // Unknown class 99, lod 0, geometry 1.
    view.setUint8(offset, 99);
    view.setUint8(offset + 1, 0);
    view.setUint8(offset + 2, 1);
    view.setUint32(offset + 3, unknownClassBody.length, true);
    patched.set(unknownClassBody, offset + 7);
    offset += 7 + unknownClassBody.length;

    // Known class 7 (path), unknown lod 3, geometry 1.
    view.setUint8(offset, 7);
    view.setUint8(offset + 1, 3);
    view.setUint8(offset + 2, 1);
    view.setUint32(offset + 3, unknownLodBody.length, true);
    patched.set(unknownLodBody, offset + 7);
    offset += 7 + unknownLodBody.length;

    // Original layers follow unchanged.
    patched.set(encoded.slice(41), offset);

    const decoded = decodeRoutePack(patched);
    expect(decoded).toEqual(GOLDEN_PACK);
  });

  it("round-trips random multi-layer packs with negative and positive deltas", () => {
    const rand = makePrng(20261228);
    const lineKinds: ReadonlyArray<RoutePackClass> = [
      "waterLine",
      "roadMajor",
      "roadMinor",
      "path",
    ];
    const polyKinds: ReadonlyArray<RoutePackClass> = ["waterArea", "woods", "open"];

    for (let trial = 0; trial < 25; trial += 1) {
      const originLatE5 = Math.round((rand() * 140 - 70) * 100_000);
      const originLonE5 = Math.round((rand() * 320 - 160) * 100_000);
      const nextPoint = (): GeoPoint => ({
        lat: (originLatE5 + Math.floor(rand() * 2000)) / 100_000,
        lon: (originLonE5 + Math.floor(rand() * 2000)) / 100_000,
      });

      const layers: Array<RoutePackLayer> = [];
      for (const kind of lineKinds) {
        const layer = randomLineLayer(kind, rand, nextPoint);
        if (layer !== null) layers.push(layer);
      }
      for (const kind of polyKinds) {
        const layer = randomPolygonLayer(kind, rand, nextPoint);
        if (layer !== null) layers.push(layer);
      }

      const pack: RoutePack = {
        version: ROUTE_PACK_FORMAT_VERSION,
        flags: trial % 2 === 0 ? 0 : ROUTE_PACK_FLAG_DROPPED_CLASSES,
        bufferM: 250 + trial * 20,
        bounds: routePackBoundsE5(layers),
        routeHash: "a1b2c3d4e5f60718",
        tilesetHash: "1029384756abcdef",
        layers,
      };

      const encoded = encodeRoutePack(pack);
      expect(encoded).not.toBeNull();
      if (encoded === null) {
        return;
      }
      expect(decodeRoutePack(encoded)).toEqual(pack);
    }
  });

  it("matches the shared golden vector file in packages/contract/vectors/route-pack.json", () => {
    expect(routePackVector.hex).toBe(GOLDEN_HEX);
    const decoded = decodeRoutePack(
      Uint8Array.from(
        Array.from({ length: routePackVector.hex.length / 2 }, (_, i) =>
          Number.parseInt(
            `${routePackVector.hex[i * 2] ?? ""}${routePackVector.hex[i * 2 + 1] ?? ""}`,
            16,
          ),
        ),
      ),
    );
    expect(decoded).toEqual(routePackVector.pack);
    if (decoded === null) {
      return;
    }
    const reencoded = encodeRoutePack(decoded);
    expect(reencoded).not.toBeNull();
    if (reencoded !== null) {
      expect(bytesToHex(reencoded)).toBe(routePackVector.hex);
    }
  });

  it("refuses mismatched class geometry, lines with fewer than 2 points, and rings with fewer than 3 points", () => {
    const encoded = encodeRoutePack(GOLDEN_PACK);
    expect(encoded).not.toBeNull();
    if (encoded === null) {
      return;
    }

    // Layer 1 is waterArea (class 1, polygon = 2). Flip geometry byte at offset 43 to 1 (line).
    const wrongGeometry = encoded.slice();
    wrongGeometry[43] = 1;
    expect(decodeRoutePack(wrongGeometry)).toBeNull();

    // Line with 1 point.
    const shortLine = encodeRoutePack({
      ...GOLDEN_PACK,
      layers: [
        {
          kind: "path",
          lod: 0,
          geometry: "line",
          features: [[{ lat: 52.36, lon: 4.9 }]],
        },
      ],
    });
    expect(shortLine).not.toBeNull();
    if (shortLine !== null) {
      expect(decodeRoutePack(shortLine)).toBeNull();
    }

    // Polygon ring with 2 points.
    const shortRing = encodeRoutePack({
      ...GOLDEN_PACK,
      layers: [
        {
          kind: "waterArea",
          lod: 0,
          geometry: "polygon",
          features: [
            [
              [
                { lat: 52.3601, lon: 4.9002 },
                { lat: 52.3605, lon: 4.9002 },
              ],
            ],
          ],
        },
      ],
    });
    expect(shortRing).not.toBeNull();
    if (shortRing !== null) {
      expect(decodeRoutePack(shortRing)).toBeNull();
    }
  });

  it("rejects invalid hex hashes on encode", () => {
    expect(hexToBytes8("short")).toBeNull();
    expect(hexToBytes8("zzzzzzzzzzzzzzzz")).toBeNull();
    expect(encodeRoutePack({ ...GOLDEN_PACK, routeHash: "not-hex" })).toBeNull();
  });

  it("computes polygon ring area in square metres and simplifies rings", () => {
    // Roughly 111 m north-south by ~68 m east-west at 52.36 N => ~7550 m2.
    const square: ReadonlyArray<GeoPoint> = [
      { lat: 52.36, lon: 4.9 },
      { lat: 52.3605, lon: 4.9 },
      { lat: 52.361, lon: 4.9 },
      { lat: 52.361, lon: 4.901 },
      { lat: 52.36, lon: 4.901 },
    ];
    const area = ringAreaM2(square);
    expect(area).toBeGreaterThan(7000);
    expect(area).toBeLessThan(8200);

    const simplified = simplifyRing(square, 5);
    expect(simplified.length).toBe(4);
  });
});

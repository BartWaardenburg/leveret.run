import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import { PbfWriter } from "pbf";
import { type Source, zxyToTileId } from "pmtiles";
import { buildPlacesIndexFromSource } from "../src/placesIndex.ts";

interface PointFeatureSpec {
  readonly properties: Readonly<Record<string, string | number | boolean>>;
  readonly x: number;
  readonly y: number;
}

interface LayerSpec {
  readonly name: string;
  readonly features: ReadonlyArray<PointFeatureSpec>;
}

const EXTENT = 4096;
const HEADER_BYTES = 127;

const zigzag = (n: number): number => ((n << 1) ^ (n >> 31)) >>> 0;
const command = (id: number, count: number): number => ((id & 0x7) | (count << 3)) >>> 0;

const varint = (value: number): ReadonlyArray<number> => {
  const out: Array<number> = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
};

const writeValue = (val: string | number | boolean, pbf: PbfWriter): void => {
  if (typeof val === "string") {
    pbf.writeStringField(1, val);
  } else if (typeof val === "boolean") {
    pbf.writeBooleanField(7, val);
  } else {
    pbf.writeSVarintField(6, Math.round(val));
  }
};

const writePointLayer = (layer: LayerSpec, pbf: PbfWriter): void => {
  const keys: Array<string> = [];
  const keyIndex = new Map<string, number>();
  const values: Array<string | number | boolean> = [];
  const valIndex = new Map<string, number>();

  const internKey = (key: string): number => {
    const existing = keyIndex.get(key);
    if (existing !== undefined) return existing;
    const idx = keys.length;
    keys.push(key);
    keyIndex.set(key, idx);
    return idx;
  };

  const internValue = (val: string | number | boolean): number => {
    const sig = `${typeof val}:${String(val)}`;
    const existing = valIndex.get(sig);
    if (existing !== undefined) return existing;
    const idx = values.length;
    values.push(val);
    valIndex.set(sig, idx);
    return idx;
  };

  pbf.writeVarintField(15, 2);
  pbf.writeStringField(1, layer.name);
  pbf.writeVarintField(5, EXTENT);

  for (const feature of layer.features) {
    const tags: Array<number> = [];
    for (const [k, v] of Rec.toEntries(feature.properties)) {
      tags.push(internKey(k), internValue(v));
    }
    const geom = [command(1, 1), zigzag(Math.round(feature.x)), zigzag(Math.round(feature.y))];
    pbf.writeMessage(
      2,
      (payload, fpbf) => {
        if (payload.tags.length > 0) {
          fpbf.writePackedVarint(2, payload.tags);
        }
        fpbf.writeVarintField(3, 1);
        fpbf.writePackedVarint(4, payload.geom);
      },
      { tags, geom },
    );
  }

  for (const key of keys) {
    pbf.writeStringField(3, key);
  }
  for (const val of values) {
    pbf.writeMessage(4, writeValue, val);
  }
};

const encodePointMvt = (layers: ReadonlyArray<LayerSpec>): Uint8Array => {
  const pbf = new PbfWriter();
  for (const layer of layers) {
    pbf.writeMessage(3, writePointLayer, layer);
  }
  return pbf.finish();
};

const buildArchive = (
  tiles: ReadonlyArray<{
    readonly z: number;
    readonly x: number;
    readonly y: number;
    readonly bytes: Uint8Array;
  }>,
  bounds: {
    readonly west: number;
    readonly south: number;
    readonly east: number;
    readonly north: number;
  },
  maxZoom: number,
): Uint8Array => {
  const sorted = Arr.map(tiles, (tile) => ({
    ...tile,
    tileId: zxyToTileId(tile.z, tile.x, tile.y),
  })).sort((a, b) => a.tileId - b.tileId);

  const offsets = Arr.scan(sorted, 0, (acc, tile) => acc + tile.bytes.length);
  const directory = new Uint8Array([
    ...varint(sorted.length),
    ...Arr.flatMap(sorted, (tile, idx) =>
      varint(tile.tileId - (idx === 0 ? 0 : (sorted[idx - 1]?.tileId ?? 0))),
    ),
    ...Arr.flatMap(sorted, () => varint(1)),
    ...Arr.flatMap(sorted, (tile) => varint(tile.bytes.length)),
    ...Arr.flatMap(sorted, (_tile, idx) => varint((offsets[idx] ?? 0) + 1)),
  ]);

  const data = Arr.flatMap(sorted, (tile) => Arr.fromIterable(tile.bytes));
  const dataOffset = HEADER_BYTES + directory.length;
  const archive = new Uint8Array(dataOffset + data.length);
  const view = new DataView(archive.buffer);
  const u64 = (offset: number, value: number): void =>
    view.setBigUint64(offset, BigInt(value), true);
  const degrees = (value: number): number => Math.round(value * 10_000_000);

  archive.set(new TextEncoder().encode("PMTiles"), 0);
  view.setUint8(7, 3);
  u64(8, HEADER_BYTES);
  u64(16, directory.length);
  u64(24, dataOffset);
  u64(32, 0);
  u64(40, dataOffset);
  u64(48, 0);
  u64(56, dataOffset);
  u64(64, data.length);
  u64(72, sorted.length);
  u64(80, sorted.length);
  u64(88, sorted.length);
  view.setUint8(96, 1);
  view.setUint8(97, 1);
  view.setUint8(98, 1);
  view.setUint8(99, 1);
  view.setUint8(100, 0);
  view.setUint8(101, maxZoom);
  view.setInt32(102, degrees(bounds.west), true);
  view.setInt32(106, degrees(bounds.south), true);
  view.setInt32(110, degrees(bounds.east), true);
  view.setInt32(114, degrees(bounds.north), true);
  view.setUint8(118, 0);
  view.setInt32(119, degrees((bounds.west + bounds.east) / 2), true);
  view.setInt32(123, degrees((bounds.south + bounds.north) / 2), true);
  archive.set(directory, HEADER_BYTES);
  archive.set(data, dataOffset);
  return archive;
};

const memorySource = (bytes: Uint8Array): Source => ({
  getKey: () => "synthetic.pmtiles",
  getBytes: (offset, length) =>
    Promise.resolve({ data: bytes.slice(offset, offset + length).buffer }),
});

describe("buildPlacesIndexFromSource", () => {
  // Single z12 tile covering central Utrecht: z=12, x=2106, y=1352.
  const z = 12;
  const x = 2106;
  const y = 1352;
  const bounds = { west: 5.1, south: 52.05, east: 5.15, north: 52.12 };

  const sampleTile = encodePointMvt([
    {
      name: "places",
      features: [
        {
          properties: { name: "Utrecht", kind: "locality", kind_detail: "city", min_zoom: 5 },
          x: 2000,
          y: 2000,
        },
        // Duplicate city closer than 5 km with worse min_zoom should be dropped.
        {
          properties: { name: "Utrecht", kind: "locality", kind_detail: "city", min_zoom: 8 },
          x: 2050,
          y: 2020,
        },
        // Buffer feature outside tile interior should be ignored.
        {
          properties: { name: "BufferTown", kind: "locality", kind_detail: "town", min_zoom: 7 },
          x: -20,
          y: 2000,
        },
        {
          properties: { name: "De Bilt", kind: "locality", kind_detail: "town", min_zoom: 8 },
          x: 2800,
          y: 1900,
        },
        {
          properties: { name: "Bunnik", kind: "locality", kind_detail: "village", min_zoom: 10 },
          x: 3100,
          y: 2600,
        },
        {
          properties: { name: "Elden", kind: "locality", kind_detail: "village", min_zoom: 13 },
          x: 2140,
          y: 2045,
        },
        { properties: { name: "Oudwijk", kind: "neighbourhood", min_zoom: 12 }, x: 2150, y: 2050 },
      ],
    },
    {
      name: "pois",
      features: [
        { properties: { name: "Wilhelminapark", kind: "park", min_zoom: 13 }, x: 2200, y: 2100 },
        { properties: { name: "Hooge Kampse Plas", kind: "park", min_zoom: 13 }, x: 2600, y: 2200 },
        { properties: { name: "Amelisweerd", kind: "forest", min_zoom: 13 }, x: 2700, y: 2400 },
        { properties: { name: "Soesterduinen", kind: "heath", min_zoom: 13 }, x: 2900, y: 1600 },
        // Non-green POI must be excluded.
        { properties: { name: "Coffee Shop", kind: "cafe", min_zoom: 14 }, x: 2050, y: 2050 },
      ],
    },
    {
      name: "water",
      features: [
        { properties: { name: "Kromme Rijn", min_zoom: 12 }, x: 2500, y: 2300 },
        // Cross-kind duplicate of Hooge Kampse Plas in pois should be collapsed.
        { properties: { name: "Hooge Kampse Plas", min_zoom: 13 }, x: 2610, y: 2210 },
        { properties: { kind: "river" }, x: 2500, y: 2350 },
      ],
    },
    {
      name: "roads",
      features: [{ properties: { name: "Maliebaan", kind: "minor_road" }, x: 2100, y: 2050 }],
    },
  ]);

  const archiveBytes = buildArchive([{ z, x, y, bytes: sampleTile }], bounds, z);

  it.effect(
    "extracts places, green POIs, and water points while excluding roads and duplicates",
    () =>
      Effect.gen(function* () {
        const result = yield* buildPlacesIndexFromSource(memorySource(archiveBytes));
        expect(result.fellBackToPlacesLayer).toBe(false);
        expect(Arr.map(result.places, (p) => `${p.name}:${p.kind}`)).toEqual([
          "Utrecht:city",
          "De Bilt:town",
          "Bunnik:village",
          "Elden:village",
          "Oudwijk:neighbourhood",
          "Hooge Kampse Plas:park",
          "Wilhelminapark:park",
          "Amelisweerd:forest",
          "Soesterduinen:heath",
          "Kromme Rijn:water",
        ]);

        const utrecht = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "Utrecht"),
        );
        const deBilt = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "De Bilt"),
        );
        const bunnik = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "Bunnik"),
        );
        const elden = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "Elden"),
        );
        const oudwijk = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "Oudwijk"),
        );
        const park = Option.getOrUndefined(
          Arr.findFirst(result.places, (p) => p.name === "Wilhelminapark"),
        );
        expect(utrecht?.region).toBe("");
        expect(deBilt?.region).toBe("Utrecht");
        // Neighbourhood resolves to the city Utrecht rather than closer village Elden.
        expect(oudwijk?.region).toBe("Utrecht");
        expect(park?.region).toBe("Utrecht");
        // min_zoom above 9 stays distinct (Bunnik z10 outranks Elden z13).
        expect((bunnik?.rank ?? 999) < (elden?.rank ?? 0)).toBe(true);
        expect(result.byteLength).toBeGreaterThan(0);
      }),
  );

  it.effect(
    "falls back to the places layer only when the combined index exceeds the byte guard and fails if places-only still exceeds it",
    () =>
      Effect.gen(function* () {
        const result = yield* buildPlacesIndexFromSource(memorySource(archiveBytes), {
          maxBytes: 600,
        });
        expect(result.fellBackToPlacesLayer).toBe(true);
        expect(Arr.map(result.places, (p) => p.kind)).toEqual([
          "city",
          "town",
          "village",
          "village",
          "neighbourhood",
        ]);

        const tooSmall = yield* Effect.exit(
          buildPlacesIndexFromSource(memorySource(archiveBytes), { maxBytes: 10 }),
        );
        expect(tooSmall._tag).toBe("Failure");
      }),
  );
});

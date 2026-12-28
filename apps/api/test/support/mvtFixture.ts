/**
 * Synthetic MVT v2 tile encoder on `pbf` and PMTiles v3 archive builder for
 * `routePack` tests so no binary fixture enters the repository.
 */
import type { MapBounds } from "@leveret/contract/Maps";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import { PbfWriter } from "pbf";
import { zxyToTileId } from "pmtiles";
import type { TilePoint } from "../../src/maps/routePack/mvt.ts";

/** One synthetic MVT feature in tile coordinates (`[0..extent]`, buffer allowed). */
export interface SyntheticMvtFeature {
  readonly type: "line" | "polygon";
  readonly properties?: Readonly<Record<string, string | number | boolean>>;
  readonly geometry: ReadonlyArray<ReadonlyArray<TilePoint>>;
}

/** One synthetic MVT layer. */
export interface SyntheticMvtLayer {
  readonly name: string;
  readonly extent?: number;
  readonly features: ReadonlyArray<SyntheticMvtFeature>;
}

const zigzag = (n: number): number => ((n << 1) ^ (n >> 31)) >>> 0;

const command = (id: number, count: number): number => ((id & 0x7) | (count << 3)) >>> 0;

const encodeGeometry = (
  type: "line" | "polygon",
  parts: ReadonlyArray<ReadonlyArray<TilePoint>>,
): Array<number> => {
  const cmds: Array<number> = [];
  let cursorX = 0;
  let cursorY = 0;

  for (const part of parts) {
    const first = part[0];
    if (first === undefined || part.length < 2) {
      continue;
    }
    const x0 = Math.round(first.x);
    const y0 = Math.round(first.y);
    cmds.push(command(1, 1), zigzag(x0 - cursorX), zigzag(y0 - cursorY));
    cursorX = x0;
    cursorY = y0;

    const linePoints = part.slice(1);
    cmds.push(command(2, linePoints.length));
    for (const pt of linePoints) {
      const x = Math.round(pt.x);
      const y = Math.round(pt.y);
      cmds.push(zigzag(x - cursorX), zigzag(y - cursorY));
      cursorX = x;
      cursorY = y;
    }

    if (type === "polygon") {
      cmds.push(command(7, 1));
    }
  }
  return cmds;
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

const writeLayer = (layer: SyntheticMvtLayer, pbf: PbfWriter): void => {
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
  pbf.writeVarintField(5, layer.extent ?? 4096);

  for (const feature of layer.features) {
    const tags: Array<number> = [];
    if (feature.properties !== undefined) {
      for (const [k, v] of Rec.toEntries(feature.properties)) {
        tags.push(internKey(k), internValue(v));
      }
    }
    const geom = encodeGeometry(feature.type, feature.geometry);
    pbf.writeMessage(
      2,
      (payload, fpbf) => {
        if (payload.tags.length > 0) {
          fpbf.writePackedVarint(2, payload.tags);
        }
        fpbf.writeVarintField(3, payload.type === "line" ? 2 : 3);
        fpbf.writePackedVarint(4, payload.geom);
      },
      { tags, type: feature.type, geom },
    );
  }

  for (const key of keys) {
    pbf.writeStringField(3, key);
  }
  for (const val of values) {
    pbf.writeMessage(4, writeValue, val);
  }
};

/** Encodes one uncompressed MVT v2 tile. */
export const encodeMvtTile = (layers: ReadonlyArray<SyntheticMvtLayer>): Uint8Array => {
  const pbf = new PbfWriter();
  for (const layer of layers) {
    pbf.writeMessage(3, writeLayer, layer);
  }
  return pbf.finish();
};

/** One tile for `buildPmTilesArchive`. */
interface SyntheticArchiveTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly bytes: Uint8Array;
}

const HEADER_BYTES = 127;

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

/** Builds an uncompressed PMTiles v3 archive containing `tiles`. */
export const buildPmTilesArchive = (
  tiles: ReadonlyArray<SyntheticArchiveTile>,
  bounds: MapBounds,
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

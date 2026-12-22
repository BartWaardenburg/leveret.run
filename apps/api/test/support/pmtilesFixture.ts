/**
 * A PMTiles v3 archive with three uncompressed tiles, written in test code
 * so that no binary file enters the repository. The layout follows the
 * PMTiles v3 specification: a 127 byte header, the root directory, and the
 * tile data. `bytesToHeader` and `deserializeIndex` of `pmtiles` read it.
 */
import * as Arr from "effect/Array";

/** One tile of the fixture, with its Hilbert tile id. */
interface FixtureTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly tileId: number;
  readonly bytes: Uint8Array;
}

const HEADER_BYTES = 127;

/** The area of the fixture, in degrees: central Amsterdam. */
export const FIXTURE_BOUNDS = { west: 4.85, south: 52.35, east: 4.95, north: 52.4 } as const;

/** The highest zoom of the fixture. */
export const FIXTURE_MAX_ZOOM = 1;

const tileBytes = (label: string): Uint8Array => new TextEncoder().encode(`tile ${label}`);

/**
 * The tiles of the fixture, sorted by tile id. Tile ids count the tiles of
 * the lower zooms first: zoom 0 has id 0, and zoom 1 has the ids 1 to 4
 * along the Hilbert curve, so `1/0/0` is 1 and `1/1/1` is 3.
 */
export const FIXTURE_TILES: ReadonlyArray<FixtureTile> = [
  { z: 0, x: 0, y: 0, tileId: 0, bytes: tileBytes("0/0/0") },
  { z: 1, x: 0, y: 0, tileId: 1, bytes: tileBytes("1/0/0") },
  { z: 1, x: 1, y: 1, tileId: 3, bytes: tileBytes("1/1/1") },
];

/**
 * The tiles of a second archive that replaces the first one. Each tile has
 * new bytes at a new offset, and `1/1/0` (tile id 4) exists only here.
 */
export const REPLACEMENT_TILES: ReadonlyArray<FixtureTile> = [
  { z: 0, x: 0, y: 0, tileId: 0, bytes: tileBytes("new 0/0/0") },
  { z: 1, x: 0, y: 0, tileId: 1, bytes: tileBytes("new 1/0/0") },
  { z: 1, x: 1, y: 1, tileId: 3, bytes: tileBytes("new 1/1/1") },
  { z: 1, x: 1, y: 0, tileId: 4, bytes: tileBytes("new 1/1/0") },
];

const varint = (value: number): ReadonlyArray<number> => {
  const bytes: Array<number> = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return bytes;
};

/**
 * The root directory: the count, then the tile id deltas, the run lengths,
 * the lengths, and the offsets plus one.
 */
const rootDirectory = (tiles: ReadonlyArray<FixtureTile>): Uint8Array => {
  const offsets = Arr.scan(tiles, 0, (offset, tile) => offset + tile.bytes.length);
  const ids = Arr.map(tiles, (tile) => tile.tileId);
  return new Uint8Array([
    ...varint(tiles.length),
    ...Arr.flatMap(ids, (id, index) => varint(id - (index === 0 ? 0 : (ids[index - 1] ?? 0)))),
    ...Arr.flatMap(tiles, () => varint(1)),
    ...Arr.flatMap(tiles, (tile) => varint(tile.bytes.length)),
    ...Arr.flatMap(tiles, (_tile, index) => varint((offsets[index] ?? 0) + 1)),
  ]);
};

const degrees = (value: number): number => Math.round(value * 10_000_000);

/** The bytes of an archive with `tiles`, sorted by tile id. */
export const pmtilesFixture = (tiles: ReadonlyArray<FixtureTile> = FIXTURE_TILES): Uint8Array => {
  const directory = rootDirectory(tiles);
  const data = Arr.flatMap(tiles, (tile) => Arr.fromIterable(tile.bytes));
  const dataOffset = HEADER_BYTES + directory.length;
  const archive = new Uint8Array(dataOffset + data.length);
  const view = new DataView(archive.buffer);
  const u64 = (offset: number, value: number): void =>
    view.setBigUint64(offset, BigInt(value), true);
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
  u64(72, tiles.length);
  u64(80, tiles.length);
  u64(88, tiles.length);
  // Clustered, no internal compression, no tile compression, vector tiles.
  view.setUint8(96, 1);
  view.setUint8(97, 1);
  view.setUint8(98, 1);
  view.setUint8(99, 1);
  view.setUint8(100, 0);
  view.setUint8(101, FIXTURE_MAX_ZOOM);
  view.setInt32(102, degrees(FIXTURE_BOUNDS.west), true);
  view.setInt32(106, degrees(FIXTURE_BOUNDS.south), true);
  view.setInt32(110, degrees(FIXTURE_BOUNDS.east), true);
  view.setInt32(114, degrees(FIXTURE_BOUNDS.north), true);
  view.setUint8(118, 0);
  view.setInt32(119, degrees((FIXTURE_BOUNDS.west + FIXTURE_BOUNDS.east) / 2), true);
  view.setInt32(123, degrees((FIXTURE_BOUNDS.south + FIXTURE_BOUNDS.north) / 2), true);
  archive.set(directory, HEADER_BYTES);
  archive.set(data, dataOffset);
  return archive;
};

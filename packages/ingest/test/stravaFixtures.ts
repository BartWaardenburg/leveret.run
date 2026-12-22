/**
 * Synthetic Strava export fixtures: GPX tracks, gzip data, and ZIP archives
 * with stored and deflated entries. No fixture holds real athlete data.
 */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const copyToArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
};

/** Compresses bytes with the Web `CompressionStream`. */
export const compressBytes = (
  bytes: Uint8Array,
  format: "gzip" | "deflate-raw",
): Effect.Effect<Uint8Array> =>
  Effect.promise(() =>
    new Response(
      new Blob([copyToArrayBuffer(bytes)]).stream().pipeThrough(new CompressionStream(format)),
    ).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

/**
 * A GPX track with one point per second that moves north at about 3.3 m/s,
 * with heart rate, per-leg cadence, and power extensions. `activityType`
 * sets the `<trk><type>` element, and `null` leaves it out.
 */
export const buildSyntheticGpx = (
  startMs: number,
  seconds: number,
  activityType: string | null = "running",
): string => {
  const points = Arr.join(
    Arr.makeBy(seconds + 1, (sec) => {
      const time = DateTime.formatIso(DateTime.makeUnsafe(startMs + sec * 1000));
      const lat = (52.1 + sec * 0.00003).toFixed(6);
      return `<trkpt lat="${lat}" lon="5.1"><ele>${(4 + sec * 0.02).toFixed(2)}</ele><time>${time}</time><extensions><power>${250 + (sec % 10)}</power><gpxtpx:TrackPointExtension><gpxtpx:hr>${140 + Math.floor(sec / 60)}</gpxtpx:hr><gpxtpx:cad>88</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>`;
    }),
    "\n",
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx creator="Synthetic" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
<trk><name>Synthetic run</name>${activityType === null ? "" : `<type>${activityType}</type>`}<trkseg>
${points}
</trkseg></trk></gpx>`;
};

/** One file of a synthetic ZIP archive. */
interface ZipFixtureEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly deflate: boolean;
}

const u16 = (value: number): Array<number> => [value & 0xff, (value >>> 8) & 0xff];
const u32 = (value: number): Array<number> => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];

const CRC_TABLE = Arr.makeBy(256, (n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

/** Builds a ZIP archive with stored or deflated entries and a central directory. */
export const buildZip = (entries: ReadonlyArray<ZipFixtureEntry>): Effect.Effect<Uint8Array> =>
  Effect.gen(function* () {
    const encoder = new TextEncoder();
    const local: Array<number> = [];
    const central: Array<number> = [];
    for (const entry of entries) {
      const name = encoder.encode(entry.path);
      const data = entry.deflate ? yield* compressBytes(entry.bytes, "deflate-raw") : entry.bytes;
      const method = entry.deflate ? 8 : 0;
      const crc = crc32(entry.bytes);
      const offset = local.length;
      local.push(
        ...u32(0x04034b50),
        ...u16(20),
        ...u16(0x0800),
        ...u16(method),
        ...u16(0),
        ...u16(0),
        ...u32(crc),
        ...u32(data.byteLength),
        ...u32(entry.bytes.byteLength),
        ...u16(name.byteLength),
        ...u16(0),
        ...name,
        ...data,
      );
      central.push(
        ...u32(0x02014b50),
        ...u16(20),
        ...u16(20),
        ...u16(0x0800),
        ...u16(method),
        ...u16(0),
        ...u16(0),
        ...u32(crc),
        ...u32(data.byteLength),
        ...u32(entry.bytes.byteLength),
        ...u16(name.byteLength),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(offset),
        ...name,
      );
    }
    const end = [
      ...u32(0x06054b50),
      ...u16(0),
      ...u16(0),
      ...u16(entries.length),
      ...u16(entries.length),
      ...u32(central.length),
      ...u32(local.length),
      ...u16(0),
    ];
    return Uint8Array.from([...local, ...central, ...end]);
  });

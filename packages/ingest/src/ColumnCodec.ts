/**
 * Column sample binary encoder and decoder (ADR 0003).
 *
 * Format (before gzip):
 * - Header (11 bytes): magic "LVRC" (4), version uint8 (1), flags uint8 (1),
 *   sampleCount uint32 LE (4), columnCount uint8 (1).
 * - For each present column:
 *   - columnId uint8 (1)
 *   - scale uint32 LE (4)
 *   - presence bitmask: ceil(sampleCount / 8) bytes (LSB-first per byte)
 *   - zigzag unsigned varint deltas for each present sample (scaled int32)
 *
 * Compressed with Web Streams `CompressionStream("gzip")` so it runs identically
 * in Cloudflare Workers and Node 24.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const COLUMN_FORMAT_VERSION = 1;

const MAGIC = [0x4c, 0x56, 0x52, 0x43] as const; // "LVRC"

/**
 * Why good bytes do not decode: a `version` that this code does not know, or
 * a `size` above a limit. An error without a reason means damaged bytes.
 */
export const DecodeRefusal = Schema.Literals(["version", "size"]);

export type DecodeRefusal = typeof DecodeRefusal.Type;

export class ColumnCodecError extends Schema.TaggedError<ColumnCodecError>()(
  "@leveret/ingest/ColumnCodecError",
  {
    operation: Schema.String,
    message: Schema.String,
    refusal: Schema.optionalKey(DecodeRefusal),
  },
) {}

export interface RunSampleColumns {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly powerW: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
  readonly speedMps: ReadonlyArray<number | null>;
  readonly cadenceSpm: ReadonlyArray<number | null>;
  readonly altitudeM: ReadonlyArray<number | null>;
  readonly distanceM: ReadonlyArray<number | null>;
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly formPowerW?: ReadonlyArray<number | null> | undefined;
  readonly legSpringStiffness?: ReadonlyArray<number | null> | undefined;
  readonly airPowerW?: ReadonlyArray<number | null> | undefined;
  readonly temperatureC?: ReadonlyArray<number | null> | undefined;
}

export interface EncodedColumnObject {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly sampleCount: number;
  readonly version: number;
}

type ColumnKey = keyof RunSampleColumns;

/** One column of the sample format. A stored value is the value times `scale`. */
interface ColumnSpec {
  readonly id: number;
  readonly key: ColumnKey;
  readonly scale: number;
  readonly optional: boolean;
}

/** The columns of the sample format in the order of the file. */
export const COLUMN_SPECS: ReadonlyArray<ColumnSpec> = [
  { id: 0, key: "elapsedSec", scale: 1, optional: false },
  { id: 1, key: "powerW", scale: 1, optional: false },
  { id: 2, key: "heartRateBpm", scale: 1, optional: false },
  { id: 3, key: "speedMps", scale: 1000, optional: false },
  { id: 4, key: "cadenceSpm", scale: 1, optional: false },
  { id: 5, key: "altitudeM", scale: 10, optional: false },
  { id: 6, key: "distanceM", scale: 10, optional: false },
  { id: 7, key: "lat", scale: 100_000, optional: false },
  { id: 8, key: "lon", scale: 100_000, optional: false },
  { id: 9, key: "formPowerW", scale: 1, optional: true },
  { id: 10, key: "legSpringStiffness", scale: 100, optional: true },
  { id: 11, key: "airPowerW", scale: 1, optional: true },
  { id: 12, key: "temperatureC", scale: 10, optional: true },
];

const KNOWN_COLUMN_IDS: ReadonlySet<number> = new Set(Arr.map(COLUMN_SPECS, ({ id }) => id));

const zigzagEncode = (value: number): number => ((value << 1) ^ (value >> 31)) >>> 0;
const zigzagDecode = (value: number): number => (value >>> 1) ^ -(value & 1);

const pushVarint = (out: Array<number>, value: number): void => {
  let remaining = value >>> 0;
  while (remaining >= 0x80) {
    out.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  out.push(remaining);
};

interface VarintRead {
  readonly value: number;
  readonly nextOffset: number;
}

const readVarint = (
  bytes: Uint8Array,
  offset: number,
): Effect.Effect<VarintRead, ColumnCodecError> => {
  let result = 0;
  let shift = 0;
  let cursor = offset;
  while (cursor < bytes.length) {
    const byte = bytes[cursor] ?? 0;
    cursor += 1;
    result = (result | ((byte & 0x7f) << shift)) >>> 0;
    if ((byte & 0x80) === 0) {
      return Effect.succeed({ value: result, nextOffset: cursor });
    }
    shift += 7;
    if (shift > 35) {
      return Effect.fail(
        new ColumnCodecError({ operation: "readVarint", message: "Varint overflow." }),
      );
    }
  }
  return Effect.fail(
    new ColumnCodecError({ operation: "readVarint", message: "Unexpected end of buffer." }),
  );
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const gzipCompress = (raw: Uint8Array): Effect.Effect<Uint8Array, ColumnCodecError> =>
  Effect.tryPromise({
    try: () => {
      const stream = new Blob([toArrayBuffer(raw)])
        .stream()
        .pipeThrough(new CompressionStream("gzip"));
      return new Response(stream).arrayBuffer();
    },
    catch: (error) => new ColumnCodecError({ operation: "gzipCompress", message: String(error) }),
  }).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

const gzipDecompress = (compressed: Uint8Array): Effect.Effect<Uint8Array, ColumnCodecError> =>
  Effect.tryPromise({
    try: () => {
      const stream = new Blob([toArrayBuffer(compressed)])
        .stream()
        .pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).arrayBuffer();
    },
    catch: (error) => new ColumnCodecError({ operation: "gzipDecompress", message: String(error) }),
  }).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

/** Computes lowercase hex SHA-256 of raw bytes using WebCrypto. */
export const sha256Hex = (bytes: Uint8Array): Effect.Effect<string, ColumnCodecError> =>
  Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", toArrayBuffer(bytes)),
    catch: (error) => new ColumnCodecError({ operation: "sha256Hex", message: String(error) }),
  }).pipe(
    Effect.map((digest) =>
      Arr.join(
        Arr.map(Array.from(new Uint8Array(digest)), (b) => Str.padStart(2, "0")(b.toString(16))),
        "",
      ),
    ),
  );

const hasAnyNonNull = (values: ReadonlyArray<number | null> | undefined): boolean =>
  values !== undefined && Arr.some(values, (v) => v !== null);

interface ActiveColumn {
  readonly spec: ColumnSpec;
  readonly values: ReadonlyArray<number | null>;
}

const collectActiveColumns = (
  columns: RunSampleColumns,
  sampleCount: number,
): Effect.Effect<ReadonlyArray<ActiveColumn>, ColumnCodecError> => {
  const active: Array<ActiveColumn> = [];
  for (const spec of COLUMN_SPECS) {
    const values = columns[spec.key];
    if (values === undefined) {
      continue;
    }
    if (values.length !== sampleCount) {
      return Effect.fail(
        new ColumnCodecError({
          operation: "encodeSampleColumns",
          message: `Column ${spec.key} length ${values.length} does not match elapsedSec length ${sampleCount}.`,
        }),
      );
    }
    if (spec.optional && !hasAnyNonNull(values)) {
      continue;
    }
    active.push({ spec, values });
  }
  return Effect.succeed(active);
};

const writeColumnBytes = (
  out: Array<number>,
  column: ActiveColumn,
  sampleCount: number,
  maskBytes: number,
): void => {
  const { spec, values } = column;
  out.push(
    spec.id,
    spec.scale & 0xff,
    (spec.scale >>> 8) & 0xff,
    (spec.scale >>> 16) & 0xff,
    (spec.scale >>> 24) & 0xff,
  );
  const maskStart = out.length;
  for (let i = 0; i < maskBytes; i += 1) {
    out.push(0);
  }
  let previous = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const value = values[i] ?? null;
    if (value !== null && Number.isFinite(value)) {
      const byteIndex = maskStart + (i >>> 3);
      out[byteIndex] = (out[byteIndex] ?? 0) | (1 << (i & 7));
      const scaled = Math.round(value * spec.scale) | 0;
      pushVarint(out, zigzagEncode((scaled - previous) | 0));
      previous = scaled;
    }
  }
};

/** Encodes `RunSampleColumns` into an uncompressed LVRC binary buffer. */
export const encodeSampleColumnsRaw = (
  columns: RunSampleColumns,
): Effect.Effect<Uint8Array, ColumnCodecError> =>
  Effect.gen(function* () {
    const sampleCount = columns.elapsedSec.length;
    const activeSpecs = yield* collectActiveColumns(columns, sampleCount);
    const out: Array<number> = [
      MAGIC[0],
      MAGIC[1],
      MAGIC[2],
      MAGIC[3],
      COLUMN_FORMAT_VERSION,
      0,
      sampleCount & 0xff,
      (sampleCount >>> 8) & 0xff,
      (sampleCount >>> 16) & 0xff,
      (sampleCount >>> 24) & 0xff,
      activeSpecs.length,
    ];
    const maskBytes = Math.ceil(sampleCount / 8);
    for (const column of activeSpecs) {
      writeColumnBytes(out, column, sampleCount, maskBytes);
    }
    return new Uint8Array(out);
  });

/** Encodes `RunSampleColumns` into a delta-encoded, gzipped binary object with SHA-256. */
export const encodeSampleColumns = (
  columns: RunSampleColumns,
): Effect.Effect<EncodedColumnObject, ColumnCodecError> =>
  Effect.gen(function* () {
    const raw = yield* encodeSampleColumnsRaw(columns);
    const compressed = yield* gzipCompress(raw);
    const sha256 = yield* sha256Hex(compressed);
    return {
      bytes: compressed,
      sha256,
      sampleCount: columns.elapsedSec.length,
      version: COLUMN_FORMAT_VERSION,
    };
  });

const readUint32Le = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)) >>>
  0;

const emptyNullableColumn = (length: number): Array<number | null> =>
  Array.from({ length }, () => null);

interface DecodedHeader {
  readonly sampleCount: number;
  readonly columnCount: number;
}

const parseHeader = (raw: Uint8Array): Effect.Effect<DecodedHeader, ColumnCodecError> => {
  if (raw.length < 11) {
    return Effect.fail(
      new ColumnCodecError({
        operation: "decodeSampleColumns",
        message: "Buffer shorter than column header.",
      }),
    );
  }
  const magicMatches =
    raw[0] === MAGIC[0] && raw[1] === MAGIC[1] && raw[2] === MAGIC[2] && raw[3] === MAGIC[3];
  if (!magicMatches) {
    return Effect.fail(
      new ColumnCodecError({
        operation: "decodeSampleColumns",
        message: "Invalid column object magic header.",
      }),
    );
  }
  const version = raw[4] ?? 0;
  if (version !== COLUMN_FORMAT_VERSION) {
    return Effect.fail(
      new ColumnCodecError({
        operation: "decodeSampleColumns",
        message: `Unsupported column object version ${version}.`,
        refusal: "version",
      }),
    );
  }
  return Effect.succeed({
    sampleCount: readUint32Le(raw, 6),
    columnCount: raw[10] ?? 0,
  });
};

interface DecodedColumnChunk {
  readonly columnId: number;
  readonly values: ReadonlyArray<number | null>;
  readonly nextCursor: number;
}

const decodeSingleColumn = (
  raw: Uint8Array,
  startCursor: number,
  sampleCount: number,
  maskBytes: number,
): Effect.Effect<DecodedColumnChunk, ColumnCodecError> =>
  Effect.gen(function* () {
    if (startCursor + 5 + maskBytes > raw.length) {
      return yield* new ColumnCodecError({
        operation: "decodeSampleColumns",
        message: "Truncated column header or presence bitmap.",
      });
    }
    const columnId = raw[startCursor] ?? 0;
    const scale = readUint32Le(raw, startCursor + 1);
    if (scale === 0) {
      return yield* new ColumnCodecError({
        operation: "decodeSampleColumns",
        message: `Column ${columnId} has zero scale.`,
      });
    }
    const maskStart = startCursor + 5;
    let cursor = maskStart + maskBytes;
    const values = emptyNullableColumn(sampleCount);
    let previous = 0;
    for (let i = 0; i < sampleCount; i += 1) {
      const maskByte = raw[maskStart + (i >>> 3)] ?? 0;
      if ((maskByte & (1 << (i & 7))) !== 0) {
        const read = yield* readVarint(raw, cursor);
        cursor = read.nextOffset;
        const scaled = (previous + zigzagDecode(read.value)) | 0;
        previous = scaled;
        values[i] = scaled / scale;
      }
    }
    return { columnId, values, nextCursor: cursor };
  });

const assembleColumns = (
  decodedById: ReadonlyMap<number, ReadonlyArray<number | null>>,
  sampleCount: number,
): RunSampleColumns => {
  const elapsedRaw = decodedById.get(0);
  const elapsedSec: Array<number> =
    elapsedRaw === undefined
      ? Array.from({ length: sampleCount }, (_, i) => i)
      : Arr.map(elapsedRaw, (value, index) => (value === null ? index : value));

  const requiredCol = (id: number): ReadonlyArray<number | null> =>
    decodedById.get(id) ?? emptyNullableColumn(sampleCount);

  const formPowerW = decodedById.get(9);
  const legSpringStiffness = decodedById.get(10);
  const airPowerW = decodedById.get(11);
  const temperatureC = decodedById.get(12);

  return {
    elapsedSec,
    powerW: requiredCol(1),
    heartRateBpm: requiredCol(2),
    speedMps: requiredCol(3),
    cadenceSpm: requiredCol(4),
    altitudeM: requiredCol(5),
    distanceM: requiredCol(6),
    lat: requiredCol(7),
    lon: requiredCol(8),
    ...(formPowerW !== undefined ? { formPowerW } : {}),
    ...(legSpringStiffness !== undefined ? { legSpringStiffness } : {}),
    ...(airPowerW !== undefined ? { airPowerW } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
  };
};

/** Maximum supported 1 Hz sample count per run (24 hours). */
export const MAX_SAMPLE_COUNT = 86_400;

/** Decodes an uncompressed LVRC binary buffer back into `RunSampleColumns`. */
export const decodeSampleColumnsRaw = (
  raw: Uint8Array,
): Effect.Effect<RunSampleColumns, ColumnCodecError> =>
  Effect.gen(function* () {
    const { sampleCount, columnCount } = yield* parseHeader(raw);
    if (sampleCount > MAX_SAMPLE_COUNT) {
      return yield* new ColumnCodecError({
        operation: "decodeSampleColumnsRaw",
        message: `Sample count ${String(sampleCount)} exceeds maximum supported count ${String(MAX_SAMPLE_COUNT)}.`,
        refusal: "size",
      });
    }
    if (sampleCount > 0 && columnCount === 0) {
      return yield* new ColumnCodecError({
        operation: "decodeSampleColumnsRaw",
        message: "Non-empty sample buffer must declare at least one column.",
      });
    }
    const maskBytes = Math.ceil(sampleCount / 8);
    const decodedById = new Map<number, ReadonlyArray<number | null>>();
    let cursor = 11;
    for (let c = 0; c < columnCount; c += 1) {
      const chunk = yield* decodeSingleColumn(raw, cursor, sampleCount, maskBytes);
      // A file can declare 255 columns of 24 hours. Together they do not fit in the memory of a Worker.
      if (KNOWN_COLUMN_IDS.has(chunk.columnId)) {
        decodedById.set(chunk.columnId, chunk.values);
      }
      cursor = chunk.nextCursor;
    }
    return assembleColumns(decodedById, sampleCount);
  });

/** Decodes a gzipped ADR 0003 column sample object back into `RunSampleColumns`. */
export const decodeSampleColumns = (
  compressed: Uint8Array,
): Effect.Effect<RunSampleColumns, ColumnCodecError> =>
  Effect.flatMap(gzipDecompress(compressed), decodeSampleColumnsRaw);

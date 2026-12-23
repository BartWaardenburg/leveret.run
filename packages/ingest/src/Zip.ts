/**
 * A ZIP archive reader for Strava exports. It reads the central directory
 * and single entries through a random-access source, so a browser reads a
 * large archive one entry at a time. Deflated entries go through the Web
 * `DecompressionStream`, which Workers, browsers, and Node 24 all provide.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const NOT_ZIP = "This is not a ZIP file. Choose the ZIP of the export.";

/** The text of an archive or a compressed file that ends too early or does not decompress. */
export const DAMAGED = "The file is damaged or incomplete. Download it again.";

/** The text of a file inside an archive that is larger than the limit. */
const tooLarge = (maxBytes: number): string =>
  `A file in the archive is larger than ${Math.floor(maxBytes / (1024 * 1024))} MB. Remove it and try again.`;

/**
 * The archive is not a ZIP file, uses a feature that the reader does not
 * support, or is damaged. The import page shows the message.
 */
export class ZipError extends Schema.TaggedError<ZipError>()("@leveret/ingest/ZipError", {
  message: Schema.String,
}) {}

/** Random access to the bytes of an archive: a `File` in the browser, a buffer in the API. */
export interface ZipSource {
  readonly size: number;
  readonly read: (offset: number, length: number) => Effect.Effect<Uint8Array, ZipError>;
}

/** One file in the central directory of an archive. */
export interface ZipEntry {
  readonly path: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

export const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
export const CENTRAL_SIGNATURE = 0x02014b50;
export const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_LENGTH = 22;
const MAX_COMMENT_LENGTH = 0xffff;
export const U32_SENTINEL = 0xffffffff;
export const U16_SENTINEL = 0xffff;
export const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** A source over bytes that are already in memory. */
export const zipSourceFromBytes = (bytes: Uint8Array): ZipSource => ({
  size: bytes.byteLength,
  read: (offset, length) =>
    offset < 0 || offset + length > bytes.byteLength
      ? Effect.fail(new ZipError({ message: DAMAGED }))
      : Effect.succeed(bytes.subarray(offset, offset + length)),
});

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const readU64 = (view: DataView, offset: number): number =>
  view.getUint32(offset, true) + view.getUint32(offset + 4, true) * 0x1_0000_0000;

const copyToArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
};

/**
 * The most bytes that one decompressed file may hold: 64 MiB. A 50,000
 * second GPX track with all extensions stays far below it. The limit stops
 * a small compressed file that expands to gigabytes.
 */
const MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

/** Joins the chunks of a stream into one buffer of `total` bytes. */
const concatChunks = (chunks: ReadonlyArray<Uint8Array>, total: number): Uint8Array => {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

/**
 * Decompresses `gzip` or raw `deflate` bytes with the Web
 * `DecompressionStream`, chunk by chunk. When the output passes `maxBytes`,
 * the reader cancels the stream and fails with a `ZipError`, so the
 * decompressor never produces the rest.
 */
export const decompressBytes = (
  bytes: Uint8Array,
  format: "gzip" | "deflate-raw",
  maxBytes: number = MAX_DECOMPRESSED_BYTES,
): Effect.Effect<Uint8Array, ZipError> =>
  Effect.gen(function* () {
    const reader = new Blob([copyToArrayBuffer(bytes)])
      .stream()
      .pipeThrough(new DecompressionStream(format))
      .getReader();
    const chunks: Array<Uint8Array> = [];
    let total = 0;
    for (;;) {
      const next = yield* Effect.tryPromise({
        try: () => reader.read(),
        catch: () => new ZipError({ message: DAMAGED }),
      });
      if (next.done) {
        return concatChunks(chunks, total);
      }
      total += next.value.byteLength;
      if (total > maxBytes) {
        yield* Effect.ignore(Effect.tryPromise(() => reader.cancel()));
        return yield* new ZipError({
          message: tooLarge(maxBytes),
        });
      }
      chunks.push(next.value);
    }
  });

interface DirectoryLocation {
  readonly entryCount: number;
  readonly offset: number;
  readonly size: number;
}

const findEndOfDirectory = (
  tail: Uint8Array,
): Effect.Effect<{ readonly index: number; readonly view: DataView }, ZipError> => {
  const view = viewOf(tail);
  for (let index = tail.byteLength - EOCD_MIN_LENGTH; index >= 0; index -= 1) {
    if (view.getUint32(index, true) === EOCD_SIGNATURE) {
      return Effect.succeed({ index, view });
    }
  }
  return Effect.fail(new ZipError({ message: NOT_ZIP }));
};

const readZip64Location = (
  source: ZipSource,
  tail: Uint8Array,
  eocdIndex: number,
): Effect.Effect<DirectoryLocation, ZipError> =>
  Effect.gen(function* () {
    const locatorIndex = eocdIndex - 20;
    const view = viewOf(tail);
    if (locatorIndex < 0 || view.getUint32(locatorIndex, true) !== ZIP64_LOCATOR_SIGNATURE) {
      return yield* new ZipError({ message: DAMAGED });
    }
    const recordOffset = readU64(view, locatorIndex + 8);
    const record = yield* source.read(recordOffset, 56);
    const recordView = viewOf(record);
    if (recordView.getUint32(0, true) !== ZIP64_EOCD_SIGNATURE) {
      return yield* new ZipError({ message: DAMAGED });
    }
    return {
      entryCount: readU64(recordView, 32),
      size: readU64(recordView, 40),
      offset: readU64(recordView, 48),
    };
  });

const readDirectoryLocation = (source: ZipSource): Effect.Effect<DirectoryLocation, ZipError> =>
  Effect.gen(function* () {
    if (source.size < EOCD_MIN_LENGTH) {
      return yield* new ZipError({ message: NOT_ZIP });
    }
    const tailLength = Math.min(source.size, EOCD_MIN_LENGTH + MAX_COMMENT_LENGTH + 20);
    const tailStart = source.size - tailLength;
    const tail = yield* source.read(tailStart, tailLength);
    const { index, view } = yield* findEndOfDirectory(tail);
    const entryCount = view.getUint16(index + 10, true);
    const size = view.getUint32(index + 12, true);
    const offset = view.getUint32(index + 16, true);
    if (entryCount === U16_SENTINEL || size === U32_SENTINEL || offset === U32_SENTINEL) {
      return yield* readZip64Location(source, tail, index);
    }
    return { entryCount, size, offset };
  });

interface Zip64Fields {
  readonly uncompressedSize: number;
  readonly compressedSize: number;
  readonly localHeaderOffset: number;
}

/** Reads the ZIP64 extra field (id 1), which holds each 32-bit field that is set to the sentinel. */
const readZip64Extra = (extra: Uint8Array, base: Zip64Fields): Zip64Fields => {
  const view = viewOf(extra);
  let index = 0;
  while (index + 4 <= extra.byteLength) {
    const id = view.getUint16(index, true);
    const length = view.getUint16(index + 2, true);
    if (id === 1) {
      let cursor = index + 4;
      const next = (current: number): number => {
        if (current !== U32_SENTINEL || cursor + 8 > index + 4 + length) {
          return current;
        }
        const value = readU64(view, cursor);
        cursor += 8;
        return value;
      };
      const uncompressedSize = next(base.uncompressedSize);
      const compressedSize = next(base.compressedSize);
      const localHeaderOffset = next(base.localHeaderOffset);
      return { uncompressedSize, compressedSize, localHeaderOffset };
    }
    index += 4 + length;
  }
  return base;
};

const UTF8 = new TextDecoder("utf-8");

/** Reads the list of files of an archive. Directories and encrypted entries are left out. */
export const readZipEntries = (
  source: ZipSource,
): Effect.Effect<ReadonlyArray<ZipEntry>, ZipError> =>
  Effect.gen(function* () {
    const location = yield* readDirectoryLocation(source);
    const directory = yield* source.read(location.offset, location.size);
    const view = viewOf(directory);
    const entries: Array<ZipEntry> = [];
    let index = 0;
    for (let count = 0; count < location.entryCount; count += 1) {
      if (index + 46 > directory.byteLength || view.getUint32(index, true) !== CENTRAL_SIGNATURE) {
        return yield* new ZipError({ message: DAMAGED });
      }
      const flags = view.getUint16(index + 8, true);
      const method = view.getUint16(index + 10, true);
      const nameLength = view.getUint16(index + 28, true);
      const extraLength = view.getUint16(index + 30, true);
      const commentLength = view.getUint16(index + 32, true);
      const nameStart = index + 46;
      const path = UTF8.decode(directory.subarray(nameStart, nameStart + nameLength));
      const fields = readZip64Extra(
        directory.subarray(nameStart + nameLength, nameStart + nameLength + extraLength),
        {
          compressedSize: view.getUint32(index + 20, true),
          uncompressedSize: view.getUint32(index + 24, true),
          localHeaderOffset: view.getUint32(index + 42, true),
        },
      );
      const encrypted = (flags & 1) === 1;
      if (!encrypted && !Str.endsWith("/")(path)) {
        entries.push({ path, method, ...fields });
      }
      index = nameStart + nameLength + extraLength + commentLength;
    }
    return entries;
  });

/** Reads and decompresses the bytes of one entry. The output may hold at most `maxBytes`. */
export const readZipEntry = (
  source: ZipSource,
  entry: ZipEntry,
  maxBytes: number = MAX_DECOMPRESSED_BYTES,
): Effect.Effect<Uint8Array, ZipError> =>
  Effect.gen(function* () {
    const header = yield* source.read(entry.localHeaderOffset, 30);
    const view = viewOf(header);
    if (view.getUint32(0, true) !== LOCAL_SIGNATURE) {
      return yield* new ZipError({ message: DAMAGED });
    }
    const dataStart =
      entry.localHeaderOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
    const data = yield* source.read(dataStart, entry.compressedSize);
    if (entry.method === METHOD_STORED) {
      if (data.byteLength > maxBytes) {
        return yield* new ZipError({
          message: tooLarge(maxBytes),
        });
      }
      return data;
    }
    if (entry.method === METHOD_DEFLATE) {
      return yield* decompressBytes(data, "deflate-raw", maxBytes);
    }
    return yield* new ZipError({
      message: "The ZIP uses a compression that Leveret cannot read. Download it again.",
    });
  });

/**
 * A ZIP archive writer for the account export. It stores each file without
 * compression, reads the files one after another, and holds one file in
 * memory. The size of each file is known before the first byte, so the size
 * of the archive is known too, and each header is complete.
 *
 * The writer has no ZIP64. It refuses an archive above the limits of the
 * plain format, so the caller must split. It never writes a broken archive.
 */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  CENTRAL_SIGNATURE,
  EOCD_SIGNATURE,
  LOCAL_SIGNATURE,
  METHOD_STORED,
  U16_SENTINEL,
  U32_SENTINEL,
  ZipError,
} from "./Zip.ts";

/** One file of an archive. `read` runs when the stream reaches the file. */
export interface ZipFile<E = never, R = never> {
  readonly path: string;
  readonly size: number;
  readonly modifiedAtMs: number;
  readonly read: Effect.Effect<Uint8Array, E, R>;
}

/** An archive with its exact size in bytes. */
export interface ZipArchive<E, R> {
  readonly size: number;
  readonly stream: Stream.Stream<Uint8Array, E | ZipError, R>;
}

/** The most files of an archive. 65,535 marks a ZIP64 archive. */
export const MAX_ZIP_ENTRIES = U16_SENTINEL - 1;

/** The most bytes of an archive. 4 GiB minus 1 marks a ZIP64 archive. */
export const MAX_ZIP_BYTES = U32_SENTINEL - 1;

const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_BYTES = 22;

/** The extra field with the UTC time of the file. The DOS time has no time zone. */
const TIMESTAMP_ID = 0x5455;
const TIMESTAMP_BYTES = 9;
const MAX_UNIX_SECONDS = 0x7fffffff;

/** The entry stores its name in UTF-8. */
const UTF8_FLAG = 0x0800;

/** Version 2.0 of the format, written on Unix, so readers take the file mode. */
const VERSION_NEEDED = 20;
const VERSION_MADE_BY = 0x0300 | VERSION_NEEDED;

/** A regular file that its owner can write and all can read. */
const FILE_MODE = 0o100644;

const FIRST_DOS_MS = Date.UTC(1980, 0, 1);
const LAST_DOS_MS = Date.UTC(2107, 11, 31, 23, 59, 58);

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value;
});

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

/** The date and the time of the DOS format in UTC, in steps of 2 seconds. */
const dosDateTime = (epochMs: number): { readonly date: number; readonly time: number } => {
  const { year, month, day, hour, minute, second } = DateTime.toPartsUtc(
    DateTime.makeUnsafe(Math.min(Math.max(epochMs, FIRST_DOS_MS), LAST_DOS_MS)),
  );
  return {
    date: ((year - 1980) << 9) | (month << 5) | day,
    time: (hour << 11) | (minute << 5) | Math.floor(second / 2),
  };
};

/** A file with its encoded name and its place in the archive. */
interface PlannedFile<E, R> {
  readonly file: ZipFile<E, R>;
  readonly name: Uint8Array;
  readonly offset: number;
}

/** Writes little-endian fields of 2 and 4 bytes one after another. */
const fieldWriter = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer);
  let offset = 0;
  return {
    u16: (value: number): void => {
      view.setUint16(offset, value, true);
      offset += 2;
    },
    u32: (value: number): void => {
      view.setUint32(offset, value, true);
      offset += 4;
    },
    bytes: (value: Uint8Array): void => {
      bytes.set(value, offset);
      offset += value.byteLength;
    },
  };
};

type FieldWriter = ReturnType<typeof fieldWriter>;

/** The fields that a local header and a directory entry share, from the version to the lengths. */
const writeCommonFields = <E, R>(
  out: FieldWriter,
  { file, name }: PlannedFile<E, R>,
  crc: number,
): void => {
  const { date, time } = dosDateTime(file.modifiedAtMs);
  out.u16(VERSION_NEEDED);
  out.u16(UTF8_FLAG);
  out.u16(METHOD_STORED);
  out.u16(time);
  out.u16(date);
  out.u32(crc);
  out.u32(file.size);
  out.u32(file.size);
  out.u16(name.byteLength);
  out.u16(TIMESTAMP_BYTES);
};

const writeTimestamp = (out: FieldWriter, epochMs: number): void => {
  const seconds = Math.min(Math.max(Math.floor(epochMs / 1000), 0), MAX_UNIX_SECONDS);
  out.u16(TIMESTAMP_ID);
  out.u16(TIMESTAMP_BYTES - 4);
  // One byte of flags says that the modification time follows.
  out.bytes(Uint8Array.of(1));
  out.u32(seconds);
};

const localHeader = <E, R>(planned: PlannedFile<E, R>, crc: number): Uint8Array => {
  const bytes = new Uint8Array(LOCAL_HEADER_BYTES + planned.name.byteLength + TIMESTAMP_BYTES);
  const out = fieldWriter(bytes);
  out.u32(LOCAL_SIGNATURE);
  writeCommonFields(out, planned, crc);
  out.bytes(planned.name);
  writeTimestamp(out, planned.file.modifiedAtMs);
  return bytes;
};

const directoryBytes = (name: Uint8Array): number =>
  CENTRAL_HEADER_BYTES + name.byteLength + TIMESTAMP_BYTES;

/** The central directory and the end record. */
const directory = <E, R>(
  planned: ReadonlyArray<PlannedFile<E, R>>,
  crcs: ReadonlyArray<number>,
  start: number,
): Uint8Array => {
  const size = Arr.reduce(planned, 0, (sum, { name }) => sum + directoryBytes(name));
  const bytes = new Uint8Array(size + END_BYTES);
  const out = fieldWriter(bytes);
  Arr.forEach(planned, (entry, index) => {
    out.u32(CENTRAL_SIGNATURE);
    out.u16(VERSION_MADE_BY);
    writeCommonFields(out, entry, crcs[index] ?? 0);
    // No comment, disk 0, no internal attributes.
    out.u16(0);
    out.u16(0);
    out.u16(0);
    out.u32((FILE_MODE << 16) >>> 0);
    out.u32(entry.offset);
    out.bytes(entry.name);
    writeTimestamp(out, entry.file.modifiedAtMs);
  });
  out.u32(EOCD_SIGNATURE);
  out.u16(0);
  out.u16(0);
  out.u16(planned.length);
  out.u16(planned.length);
  out.u32(size);
  out.u32(start);
  out.u16(0);
  return bytes;
};

/** Reads one file, and fails when it does not have the size that the archive announced. */
const readPlanned = <E, R>(file: ZipFile<E, R>): Effect.Effect<Uint8Array, E | ZipError, R> =>
  Effect.filterOrFail(
    file.read,
    (bytes) => bytes.byteLength === file.size,
    (bytes) =>
      new ZipError({ message: `${file.path} has ${bytes.byteLength} bytes and not ${file.size}.` }),
  );

/**
 * Plans an archive of `files` in the given order. It fails before the first
 * byte when the files do not fit in one archive or two files have one path.
 * The stream fails when a file does not read or has another size. A failed
 * stream has no directory, so no reader takes the part for an archive.
 */
export const makeZip = <E, R>(
  files: ReadonlyArray<ZipFile<E, R>>,
): Effect.Effect<ZipArchive<E, R>, ZipError> =>
  Effect.gen(function* () {
    if (files.length > MAX_ZIP_ENTRIES) {
      return yield* new ZipError({
        message: `An archive holds at most ${MAX_ZIP_ENTRIES} files, and this one has ${files.length}.`,
      });
    }
    const encoder = new TextEncoder();
    const paths = new Set<string>();
    const planned: Array<PlannedFile<E, R>> = [];
    let start = 0;
    let end = END_BYTES;
    for (const file of files) {
      const name = encoder.encode(file.path);
      if (name.byteLength === 0 || name.byteLength > U16_SENTINEL || paths.has(file.path)) {
        return yield* new ZipError({
          message: `The path "${file.path}" is empty, too long or not unique.`,
        });
      }
      paths.add(file.path);
      planned.push({ file, name, offset: start });
      start += LOCAL_HEADER_BYTES + name.byteLength + TIMESTAMP_BYTES + file.size;
      end += directoryBytes(name);
    }
    const directoryStart = start;
    const size = start + end;
    if (size > MAX_ZIP_BYTES) {
      return yield* new ZipError({
        message: `An archive has at most ${MAX_ZIP_BYTES} bytes, and this one has ${size}.`,
      });
    }
    const stream = Stream.suspend(() => {
      const crcs: Array<number> = [];
      const entries = Stream.flatMap(Stream.fromIterable(planned), (entry) =>
        Stream.unwrap(
          Effect.map(readPlanned(entry.file), (bytes) => {
            const crc = crc32(bytes);
            crcs.push(crc);
            return Stream.make(localHeader(entry, crc), bytes);
          }),
        ),
      );
      return Stream.concat(
        entries,
        Stream.suspend(() => Stream.make(directory(planned, crcs, directoryStart))),
      );
    });
    return { size, stream };
  });

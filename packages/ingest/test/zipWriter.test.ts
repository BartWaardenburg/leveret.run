import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { readZipEntries, readZipEntry, ZipError, zipSourceFromBytes } from "../src/Zip.ts";
import {
  makeZip,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  ZIP_END_BYTES,
  zipEntryBytes,
  type ZipFile,
} from "../src/ZipWriter.ts";

const MODIFIED_AT = Date.UTC(2026, 11, 21, 7, 30, 14);

const fileOf = (path: string, bytes: Uint8Array): ZipFile => ({
  path,
  size: bytes.byteLength,
  modifiedAtMs: MODIFIED_AT,
  read: Effect.succeed({ path, bytes }),
});

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** Made bytes with each value, so a wrong CRC or a wrong offset shows. */
const FILES: ReadonlyArray<ZipFile> = [
  fileOf("README.txt", text("Made file.\n")),
  fileOf(
    "runs/run-1/original.fit",
    Uint8Array.from({ length: 70_001 }, (_, index) => (index * 31) % 256),
  ),
  fileOf("runs/zoë-跑/samples.bin", Uint8Array.of(0x50, 0x4b, 5, 6, 0, 0)),
  fileOf("runs/empty/original.gpx", new Uint8Array(0)),
];

const collect = <E = never>(
  files: ReadonlyArray<ZipFile<E>>,
): Effect.Effect<{ readonly bytes: Uint8Array; readonly size: number }, E | ZipError> =>
  Effect.gen(function* () {
    const { size, stream } = yield* makeZip(files);
    const chunks = yield* Stream.runCollect(stream);
    return { size, bytes: new Uint8Array(Buffer.concat(Arr.fromIterable(chunks))) };
  });

/** Runs a command and gives its exit code and its output. */
const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make(command, [...args]));
    const output = yield* Stream.mkString(Stream.decodeText(handle.all));
    return { output, code: Number(yield* handle.exitCode) };
  }).pipe(Effect.scoped);

/** Lists what Python `zipfile` reads after its own CRC check. */
const PYTHON_READER = `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    print(json.dumps({
        "damaged": archive.testzip(),
        "files": [[i.filename, i.file_size, list(i.date_time),
                   hashlib.sha256(archive.read(i)).hexdigest()] for i in archive.infolist()],
    }))
`;

const PythonReport = Schema.fromJsonString(
  Schema.Struct({
    damaged: Schema.NullOr(Schema.String),
    files: Schema.Array(
      Schema.Tuple([Schema.String, Schema.Int, Schema.Array(Schema.Int), Schema.String]),
    ),
  }),
);

const sha256 = (bytes: Uint8Array): Effect.Effect<string> =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    (digest) => Buffer.from(digest).toString("hex"),
  );

describe("makeZip", () => {
  it.effect("writes an archive that the reader of this package reads back", () =>
    Effect.gen(function* () {
      const { bytes, size } = yield* collect(FILES);
      expect(bytes.byteLength).toBe(size);
      const source = zipSourceFromBytes(bytes);
      const entries = yield* readZipEntries(source);
      expect(Arr.map(entries, (entry) => entry.path)).toEqual(Arr.map(FILES, (file) => file.path));
      for (const [entry, file] of Arr.zip(entries, FILES)) {
        expect(entry.uncompressedSize).toBe(file.size);
        expect(yield* readZipEntry(source, entry)).toEqual((yield* file.read)?.bytes);
      }
    }),
  );

  it.effect("passes unzip -t and the reader of Python, with names, sizes, dates and bytes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const archive = path.join(yield* fs.makeTempDirectoryScoped(), "archive.zip");
      yield* fs.writeFile(archive, (yield* collect(FILES)).bytes);

      const unzip = yield* run("unzip", ["-t", archive]);
      expect(unzip.output).toContain("No errors detected");
      expect(unzip.code).toBe(0);

      const python = yield* run("python3", ["-I", "-c", PYTHON_READER, archive]);
      expect(python.code).toBe(0);
      const report = yield* Schema.decodeEffect(PythonReport)(python.output);
      expect(report.damaged).toBeNull();
      expect(report.files).toEqual(
        yield* Effect.forEach(FILES, (file) =>
          Effect.gen(function* () {
            return [
              file.path,
              file.size,
              [2026, 12, 21, 7, 30, 14],
              yield* sha256((yield* file.read)?.bytes ?? new Uint8Array(0)),
            ];
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("writes an empty archive that reads back", () =>
    Effect.gen(function* () {
      const { bytes, size } = yield* collect<never>([]);
      expect(size).toBe(22);
      expect(yield* readZipEntries(zipSourceFromBytes(bytes))).toEqual([]);
    }),
  );

  it.effect("holds the most files that the plain format allows, and refuses one more", () =>
    Effect.gen(function* () {
      const files = Arr.makeBy(MAX_ZIP_ENTRIES, (index) => fileOf(`${index}`, new Uint8Array(0)));
      const { bytes } = yield* collect(files);
      expect(yield* readZipEntries(zipSourceFromBytes(bytes))).toHaveLength(MAX_ZIP_ENTRIES);
      const error = yield* Effect.flip(makeZip([...files, fileOf("more", new Uint8Array(0))]));
      expect(error).toBeInstanceOf(ZipError);
    }),
  );

  it.effect("refuses an archive of 4 GiB before it reads a file", () =>
    Effect.gen(function* () {
      const large = (size: number): ZipFile => ({
        path: "large",
        size,
        modifiedAtMs: MODIFIED_AT,
        read: Effect.die("The writer read a file of a refused archive."),
      });
      const overhead = (yield* makeZip([large(0)])).size;
      expect((yield* makeZip([large(MAX_ZIP_BYTES - overhead)])).size).toBe(MAX_ZIP_BYTES);
      const error = yield* Effect.flip(makeZip([large(MAX_ZIP_BYTES - overhead + 1)]));
      expect(error).toBeInstanceOf(ZipError);
    }),
  );

  it.effect("refuses two files with one path", () =>
    Effect.gen(function* () {
      const file = fileOf("runs/a/samples.bin", text("a"));
      expect(yield* Effect.flip(makeZip([file, file]))).toBeInstanceOf(ZipError);
      expect(yield* Effect.flip(makeZip([fileOf("", text("a"))]))).toBeInstanceOf(ZipError);
    }),
  );

  for (const [name, read] of [
    ["does not read", Effect.fail("R2 is down")],
    ["has another size than announced", Effect.succeed({ path: "second", bytes: text("short") })],
  ] as const) {
    it.effect(`fails without a directory when a file ${name}`, () =>
      Effect.gen(function* () {
        const written: Array<Uint8Array> = [];
        const { stream } = yield* makeZip<string, never>([
          fileOf("first", text("first")),
          { path: "second", size: 9, modifiedAtMs: MODIFIED_AT, read },
          fileOf("third", text("third")),
        ]);
        const exit = yield* Effect.exit(
          Stream.runForEach(stream, (chunk) => Effect.sync(() => written.push(chunk))),
        );
        expect(exit._tag).toBe("Failure");
        const part = zipSourceFromBytes(new Uint8Array(Buffer.concat(written)));
        expect(part.size).toBeGreaterThan(0);
        expect(yield* Effect.flip(readZipEntries(part))).toBeInstanceOf(ZipError);
      }),
    );
  }

  it.effect("leaves out a file that is gone, and writes another size under another path", () =>
    Effect.gen(function* () {
      const { bytes, size } = yield* collect([
        { ...fileOf("first", text("first")), read: Effect.succeed(null) },
        {
          ...fileOf("second", text("second")),
          read: Effect.succeed({ path: "second.damaged", bytes: text("half") }),
        },
        fileOf("third", text("third")),
      ]);
      expect(bytes.byteLength).not.toBe(size);
      const source = zipSourceFromBytes(bytes);
      const entries = yield* readZipEntries(source);
      expect(Arr.map(entries, ({ path }) => path)).toEqual(["second.damaged", "third"]);
      expect(yield* Effect.forEach(entries, (entry) => readZipEntry(source, entry))).toEqual([
        text("half"),
        text("third"),
      ]);
    }),
  );

  it.effect("fails when a file takes the path of another one", () =>
    Effect.gen(function* () {
      const file = fileOf("a", text("a"));
      const { stream } = yield* makeZip([file, { ...file, path: "b" }]);
      expect(yield* Effect.flip(Stream.runDrain(stream))).toBeInstanceOf(ZipError);
    }),
  );

  it.effect("tells the bytes of a file with its header and its line in the directory", () =>
    Effect.gen(function* () {
      const sizes = Arr.map(FILES, ({ path, size }) => zipEntryBytes(path, size));
      expect((yield* makeZip(FILES)).size).toBe(Arr.reduce(sizes, ZIP_END_BYTES, (a, b) => a + b));
    }),
  );

  it.effect("reads a file only after the reader took the one before it", () =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const traced = (path: string): ZipFile => ({
        ...fileOf(path, text(path)),
        read: Effect.sync(() => {
          events.push(`read ${path}`);
          return { path, bytes: text(path) };
        }),
      });
      const { stream } = yield* makeZip([traced("a"), traced("b"), traced("c")]);
      yield* Stream.runForEach(stream, (chunk) =>
        Effect.sync(() => {
          const value = new TextDecoder().decode(chunk);
          if (value.length === 1) {
            events.push(`took ${value}`);
          }
        }),
      );
      expect(events).toEqual(["read a", "took a", "read b", "took b", "read c", "took c"]);
    }),
  );

  it.effect("fails before the directory when other bytes make the archive too large", () =>
    Effect.gen(function* () {
      // The file only claims this size, so the test needs no 4 GiB of memory.
      const large = Object.defineProperty(Uint8Array.of(1), "byteLength", {
        value: MAX_ZIP_BYTES,
      });
      const changed: ZipFile = {
        ...fileOf("runs/run-1/original.fit", Uint8Array.of(1)),
        read: Effect.succeed({ path: "runs/run-1/original.fit.damaged", bytes: large }),
      };
      const error = yield* Effect.flip(collect([fileOf("README.txt", text("Made")), changed]));
      expect(error).toBeInstanceOf(ZipError);
      expect(error.message).toContain("at most");
    }),
  );
});

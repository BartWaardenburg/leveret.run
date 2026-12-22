/**
 * The files of the runs in the account export, and the ZIP archives that
 * hold them. An archive holds only bytes that match the stored hash under
 * the name of a file. Its last file lists each file that does not.
 */
import type {
  ExportArchive,
  ExportedFileFormat,
  ExportedRunFile,
  OversizedRun,
  UnreadableRow,
} from "@leveret/contract/AccountExport";
import { InternalError, NotFoundError } from "@leveret/contract/Errors";
import { sha256Hex } from "@leveret/ingest/ColumnCodec";
import {
  makeZip,
  MAX_ZIP_BYTES,
  ZIP_END_BYTES,
  type ZipArchive,
  zipEntryBytes,
  type ZipFile,
} from "@leveret/ingest/ZipWriter";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { StoredRunObjects } from "../userStore/runObjects.ts";
import {
  type FileStatus,
  MANIFEST_FRAME_BYTES,
  manifestBytes,
  manifestName,
  manifestRunBytes,
} from "./archiveManifest.ts";
import { EXPORT_README, README_NAME } from "./exportReadme.ts";
import { runFolder } from "./runFolders.ts";

/** What the export needs from the stores. */
interface ExportFilesBackend {
  readonly listRunObjects: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<StoredRunObjects>, InternalError>;
  /** The size of each run object of a user in the object store, by key. */
  readonly listRunObjectSizes: (
    userId: string,
  ) => Effect.Effect<ReadonlyMap<string, number>, InternalError>;
  readonly getRunObject: (key: string) => Effect.Effect<Uint8Array | null, InternalError>;
}

/** The limits of one archive. */
interface ArchiveLimits {
  readonly runs: number;
  /** The most bytes of an archive with more than one run. */
  readonly bytes: number;
  /** The most bytes of an archive with one run. */
  readonly singleRunBytes: number;
}

/**
 * One request can make 1,000 calls to Cloudflare services on the Free plan
 * and 10,000 on the Paid plan
 * (https://developers.cloudflare.com/workers/platform/limits/). An archive
 * needs 2 reads for each run, and some calls for the session and the user
 * store. With 400 runs it stays below the lower limit. The limit in bytes
 * counts the whole archive, and keeps the CRC and the hashes below the
 * default limit of 30 seconds of CPU time.
 */
export const ARCHIVE_LIMITS: ArchiveLimits = {
  runs: 400,
  bytes: 1024 * 1024 * 1024,
  singleRunBytes: MAX_ZIP_BYTES,
};

interface FileType {
  readonly ending: string;
  readonly format: ExportedFileFormat;
}

/** The endings of the object keys. The longer endings come first. */
const FILE_TYPES: ReadonlyArray<FileType> = [
  { ending: "fit.gz", format: "fit-gzip" },
  { ending: "gpx.gz", format: "gpx-gzip" },
  { ending: "fit", format: "fit" },
  { ending: "gpx", format: "gpx" },
  { ending: "lvrr", format: "leveret-recording-1" },
  { ending: "bin", format: "leveret-samples-1" },
];

/** A file of the export with its place in the object store. */
interface StoredFile extends ExportedRunFile {
  readonly key: string;
}

/** A run with at least one file. */
interface RunFiles {
  readonly runId: string;
  readonly startedAt: number;
  readonly folder: string;
  readonly files: ReadonlyArray<StoredFile>;
}

/** The files of all runs, and the ones that the store names and does not have. */
export interface ExportFiles {
  readonly runs: ReadonlyArray<RunFiles>;
  readonly missing: ReadonlyArray<UnreadableRow>;
}

const toFile = (folder: string, { key, kind, sha256 }: FileSource, bytes: number): StoredFile => {
  const type = Arr.findFirst(FILE_TYPES, ({ ending }) => Str.endsWith(`.${ending}`)(key));
  const ending = Option.match(type, { onNone: () => "bin", onSome: (found) => found.ending });
  return {
    kind,
    name: `runs/${folder}/${kind}.${ending}`,
    sha256,
    bytes,
    ...Option.match(type, { onNone: () => ({}), onSome: ({ format }) => ({ format }) }),
    key,
  };
};

/** A file as the row of its run names it. */
interface FileSource {
  readonly kind: ExportedRunFile["kind"];
  readonly key: string;
  readonly sha256: string;
  readonly bytes: number | null;
}

const sourcesOf = (run: StoredRunObjects): ReadonlyArray<FileSource> => [
  {
    kind: "original",
    key: run.originalObjectKey,
    sha256: run.originalSha256,
    bytes: run.originalBytes,
  },
  { kind: "samples", key: run.sampleObjectKey, sha256: run.sampleSha256, bytes: run.sampleBytes },
];

const runFilesOf = (
  run: StoredRunObjects,
  sizeOf: (source: FileSource) => number | null,
): Effect.Effect<
  { readonly run: RunFiles; readonly missing: ExportFiles["missing"] },
  InternalError
> =>
  Effect.map(runFolder(run.runId), (folder) => {
    const files: Array<StoredFile> = [];
    const missing: Array<UnreadableRow> = [];
    for (const source of sourcesOf(run)) {
      const bytes = sizeOf(source);
      if (bytes === null) {
        missing.push({ table: "run_files", id: `${run.runId}/${source.kind}` });
      } else {
        files.push(toFile(folder, source, bytes));
      }
    }
    return { run: { runId: run.runId, startedAt: run.startedAt, folder, files }, missing };
  });

const NO_SIZES: ReadonlyMap<string, number> = new Map();

/**
 * The files of the runs in the order of `objects`. The user store has the
 * size of a file. A run from before version 13 of the store has no sizes, so
 * the object store then lists them. A key outside the folder of the user
 * never gives a file.
 */
export const resolveRunFiles = (
  backend: Pick<ExportFilesBackend, "listRunObjectSizes">,
  userId: string,
  objects: ReadonlyArray<StoredRunObjects>,
): Effect.Effect<ExportFiles, InternalError> =>
  Effect.gen(function* () {
    const isListNeeded = Arr.some(
      objects,
      ({ originalBytes, sampleBytes }) => originalBytes === null || sampleBytes === null,
    );
    const listed = isListNeeded ? yield* backend.listRunObjectSizes(userId) : NO_SIZES;
    const sizeOf = ({ bytes, key }: FileSource): number | null =>
      Str.startsWith(`${userId}/runs/`)(key) ? (bytes ?? listed.get(key) ?? null) : null;
    const runs = yield* Effect.forEach(objects, (run) => runFilesOf(run, sizeOf));
    return {
      runs: Arr.filter(
        Arr.map(runs, ({ run: found }) => found),
        ({ files }) => files.length > 0,
      ),
      missing: Arr.flatMap(runs, ({ missing }) => missing),
    };
  });

/** Reads the files of the runs of a user. */
export const readRunFiles = (
  backend: ExportFilesBackend,
  userId: string,
): Effect.Effect<ExportFiles, InternalError> =>
  Effect.flatMap(backend.listRunObjects(userId), (objects) =>
    resolveRunFiles(backend, userId, objects),
  );

const README_BYTES = new TextEncoder().encode(EXPORT_README);

/** The bytes of an archive without a run: the text file, the list of files and the end record. */
const frameBytes = (index: number): number =>
  ZIP_END_BYTES +
  zipEntryBytes(manifestName(index), MANIFEST_FRAME_BYTES) +
  (index === 0 ? zipEntryBytes(README_NAME, README_BYTES.byteLength) : 0);

/** The bytes that a run adds to an archive, with its headers and its line in the list of files. */
const archivedBytes = (run: RunFiles): number =>
  Arr.reduce(
    run.files,
    manifestRunBytes(run),
    (sum, { bytes, name }) => sum + zipEntryBytes(name, bytes),
  );

/** The runs of each archive, and the runs that fit in none. */
interface ArchivePlan {
  readonly parts: ReadonlyArray<ReadonlyArray<RunFiles>>;
  readonly oversized: ReadonlyArray<OversizedRun>;
}

/**
 * Splits the runs, in their order, into archives within the limits. A run
 * above the limit of a shared archive gets an archive of its own.
 */
export const planArchives = (runs: ReadonlyArray<RunFiles>, limits: ArchiveLimits): ArchivePlan => {
  const parts: Array<Array<RunFiles>> = [];
  const oversized: Array<OversizedRun> = [];
  let bytes = 0;
  for (const run of runs) {
    const part = parts.at(-1);
    const size = archivedBytes(run);
    if (part !== undefined && part.length < limits.runs && bytes + size <= limits.bytes) {
      part.push(run);
      bytes += size;
    } else if (frameBytes(parts.length) + size <= limits.singleRunBytes) {
      bytes = frameBytes(parts.length) + size;
      parts.push([run]);
    } else {
      oversized.push({
        runId: run.runId,
        bytes: Arr.reduce(run.files, 0, (sum, file) => sum + file.bytes),
      });
    }
  }
  return { parts, oversized };
};

const hashOf = (bytes: Uint8Array): Effect.Effect<string, InternalError> =>
  Effect.mapError(sha256Hex(bytes), (error) => new InternalError({ message: error.message }));

/**
 * The ZIP archive of one part. It reads a whole file and checks the hash
 * before the first byte of that file goes out. A file with other bytes gets
 * the ending `.damaged`, and a file that is gone is only in the list.
 */
const zipOf = (
  getRunObject: ExportFilesBackend["getRunObject"],
  part: ReadonlyArray<RunFiles>,
  index: number,
): Effect.Effect<ZipArchive<InternalError, never>, InternalError> => {
  const statuses = new Map<string, FileStatus>();
  const modifiedAtMs = part.at(-1)?.startedAt ?? 0;
  const readme: ZipFile = {
    path: README_NAME,
    size: README_BYTES.byteLength,
    modifiedAtMs,
    read: Effect.succeed({ path: README_NAME, bytes: README_BYTES }),
  };
  const files = Arr.flatMap(part, (run) =>
    Arr.map(run.files, (file): ZipFile<InternalError> => ({
      path: file.name,
      size: file.bytes,
      modifiedAtMs: run.startedAt,
      read: Effect.gen(function* () {
        const bytes = yield* getRunObject(file.key);
        if (bytes === null) {
          statuses.set(file.name, "missing");
          return null;
        }
        const isIntact = bytes.byteLength === file.bytes && (yield* hashOf(bytes)) === file.sha256;
        statuses.set(file.name, isIntact ? "intact" : "damaged");
        return { path: isIntact ? file.name : `${file.name}.damaged`, bytes };
      }),
    })),
  );
  const manifest: ZipFile = {
    path: manifestName(index),
    size: Arr.reduce(part, MANIFEST_FRAME_BYTES, (sum, run) => sum + manifestRunBytes(run)),
    modifiedAtMs,
    read: Effect.sync(() => ({
      path: manifestName(index),
      bytes: manifestBytes(part, ({ name }) => statuses.get(name) ?? "missing"),
    })),
  };
  return Effect.mapError(
    makeZip<InternalError, never>([...(index === 0 ? [readme] : []), ...files, manifest]),
    (error) => new InternalError({ message: error.message }),
  );
};

/** The keys of a document that tell which archives hold the files. */
export interface ArchiveList {
  readonly archives: ReadonlyArray<ExportArchive>;
  readonly oversizedRuns?: ReadonlyArray<OversizedRun>;
}

/** The list of archives with the size of each one. It reads no object. */
export const listArchives = ({ runs }: ExportFiles): Effect.Effect<ArchiveList, InternalError> => {
  const { oversized, parts } = planArchives(runs, ARCHIVE_LIMITS);
  return Effect.map(
    Effect.forEach(parts, (part, index) =>
      Effect.map(
        zipOf(() => Effect.succeed(null), part, index),
        ({ size }) => ({
          index,
          runCount: part.length,
          bytes: size,
          href: `/account/export/files?archive=${index}`,
        }),
      ),
    ),
    (archives) => ({
      archives,
      ...(oversized.length === 0 ? {} : { oversizedRuns: oversized }),
    }),
  );
};

/** An archive to download. */
interface ArchiveDownload extends ZipArchive<InternalError, never> {
  readonly filename: string;
}

/** Opens the archive with `index`, or fails for an index after the last one. */
export const openArchive = (
  backend: ExportFilesBackend,
  userId: string,
  index: number,
): Effect.Effect<ArchiveDownload, NotFoundError | InternalError> =>
  Effect.gen(function* () {
    const { parts } = planArchives((yield* readRunFiles(backend, userId)).runs, ARCHIVE_LIMITS);
    const part = parts[index];
    if (part === undefined) {
      return yield* new NotFoundError({ message: `Archive ${index} does not exist.` });
    }
    const archive = yield* zipOf(backend.getRunObject, part, index);
    return {
      ...archive,
      filename: `leveret-recordings-${index + 1}-of-${parts.length}.zip`,
    };
  });

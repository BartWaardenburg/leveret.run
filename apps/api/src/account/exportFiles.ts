/**
 * The files of the runs in the account export, and the ZIP archives that
 * hold them. The object store decides which files exist: a run whose object
 * is gone keeps its other file.
 */
import type {
  ExportArchive,
  ExportedFileFormat,
  ExportedRunFile,
} from "@leveret/contract/AccountExport";
import { InternalError, NotFoundError } from "@leveret/contract/Errors";
import { makeZip, type ZipArchive, type ZipFile } from "@leveret/ingest/ZipWriter";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import type { StoredRunObjects } from "../userStore/runObjects.ts";
import { EXPORT_README, README_NAME } from "./exportReadme.ts";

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
  readonly bytes: number;
}

/**
 * One request can make 1,000 calls to Cloudflare services on the Free plan
 * and 10,000 on the Paid plan
 * (https://developers.cloudflare.com/workers/platform/limits/). An archive
 * needs 2 reads for each run, and some calls for the session, the user store
 * and the object list. With 400 runs it stays below the lower limit. The
 * limit in bytes keeps the archive below 4 GiB, and the CRC below the
 * default limit of 30 seconds of CPU time.
 */
export const ARCHIVE_LIMITS: ArchiveLimits = { runs: 400, bytes: 1024 * 1024 * 1024 };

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
export interface RunFiles {
  readonly runId: string;
  readonly startedAt: number;
  readonly files: ReadonlyArray<StoredFile>;
}

/** A run identifier as one path segment. No identifier leaves the folder of the runs. */
const pathSegment = (runId: string): string => {
  const encoded = encodeURIComponent(runId);
  return encoded === "." || encoded === ".." ? Str.replaceAll(".", "%2E")(encoded) : encoded;
};

const toFile = (
  run: StoredRunObjects,
  kind: ExportedRunFile["kind"],
  key: string,
  sha256: string,
  bytes: number,
): StoredFile => {
  const type = Arr.findFirst(FILE_TYPES, ({ ending }) => Str.endsWith(`.${ending}`)(key));
  const ending = Option.match(type, { onNone: () => "bin", onSome: (found) => found.ending });
  return {
    kind,
    name: `runs/${pathSegment(run.runId)}/${kind}.${ending}`,
    sha256,
    bytes,
    ...Option.match(type, { onNone: () => ({}), onSome: ({ format }) => ({ format }) }),
    key,
  };
};

/**
 * The files of the runs that the object store has, the oldest run first.
 * `sizes` holds only objects of the user, so a key of another user in a
 * damaged row gives no file.
 */
export const runFiles = (
  objects: ReadonlyArray<StoredRunObjects>,
  sizes: ReadonlyMap<string, number>,
): ReadonlyArray<RunFiles> => {
  const fileOf = (
    run: StoredRunObjects,
    kind: ExportedRunFile["kind"],
    key: string,
    sha256: string,
  ): ReadonlyArray<StoredFile> => {
    const bytes = sizes.get(key);
    return bytes === undefined ? [] : [toFile(run, kind, key, sha256, bytes)];
  };
  const runs = Arr.map(objects, (run) => ({
    runId: run.runId,
    startedAt: run.startedAt,
    files: [
      ...fileOf(run, "original", run.originalObjectKey, run.originalSha256),
      ...fileOf(run, "samples", run.sampleObjectKey, run.sampleSha256),
    ],
  }));
  return Arr.filter(runs, ({ files }) => files.length > 0);
};

const bytesOf = (run: RunFiles): number =>
  Arr.reduce(run.files, 0, (sum, file) => sum + file.bytes);

/** Splits the runs, in their order, into parts within the limits. A part has at least one run. */
export const splitRuns = (
  runs: ReadonlyArray<RunFiles>,
  limits: ArchiveLimits,
): ReadonlyArray<ReadonlyArray<RunFiles>> => {
  const parts: Array<Array<RunFiles>> = [];
  let bytes = 0;
  for (const run of runs) {
    const part = parts.at(-1);
    const size = bytesOf(run);
    if (part === undefined || part.length >= limits.runs || bytes + size > limits.bytes) {
      parts.push([run]);
      bytes = size;
    } else {
      part.push(run);
      bytes += size;
    }
  }
  return parts;
};

/** The ZIP archive of one part. A file that is gone since the list fails the stream. */
const zipOf = (
  getRunObject: ExportFilesBackend["getRunObject"],
  part: ReadonlyArray<RunFiles>,
  index: number,
): Effect.Effect<ZipArchive<InternalError, never>, InternalError> => {
  const readme = new TextEncoder().encode(EXPORT_README);
  const readmeFile: ZipFile<InternalError> = {
    path: README_NAME,
    size: readme.byteLength,
    modifiedAtMs: part.at(-1)?.startedAt ?? 0,
    read: Effect.succeed(readme),
  };
  const files = Arr.flatMap(part, (run) =>
    Arr.map(run.files, (file): ZipFile<InternalError> => ({
      path: file.name,
      size: file.bytes,
      modifiedAtMs: run.startedAt,
      read: Effect.filterOrFail(
        getRunObject(file.key),
        Predicate.isNotNull,
        () => new InternalError({ message: `${file.name} is gone.` }),
      ),
    })),
  );
  return Effect.mapError(
    makeZip(index === 0 ? [readmeFile, ...files] : files),
    (error) => new InternalError({ message: error.message }),
  );
};

/** The list of archives with the exact size of each one. It reads no object. */
export const listArchives = (
  runs: ReadonlyArray<RunFiles>,
): Effect.Effect<ReadonlyArray<ExportArchive>, InternalError> =>
  Effect.forEach(splitRuns(runs, ARCHIVE_LIMITS), (part, index) =>
    Effect.map(
      zipOf(() => Effect.succeed(null), part, index),
      ({ size }) => ({
        index,
        runCount: part.length,
        bytes: size,
        href: `/account/export/files?archive=${index}`,
      }),
    ),
  );

/** Reads which files of the runs of a user exist. */
export const readRunFiles = (
  backend: ExportFilesBackend,
  userId: string,
): Effect.Effect<ReadonlyArray<RunFiles>, InternalError> =>
  Effect.gen(function* () {
    const objects = yield* backend.listRunObjects(userId);
    return runFiles(objects, yield* backend.listRunObjectSizes(userId));
  });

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
    const parts = splitRuns(yield* readRunFiles(backend, userId), ARCHIVE_LIMITS);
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

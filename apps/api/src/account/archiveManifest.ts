/**
 * The list of files in an export archive, as the last file of that archive.
 * It names the run of each folder and tells for each file if its bytes match
 * the stored hash. Its size does not depend on what the reads give, so the
 * size of the archive is known before the first read.
 */
import type { ExportedRunFile } from "@leveret/contract/AccountExport";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

/**
 * What the archive holds for a file. `damaged` bytes do not match the stored
 * hash, and their file name ends with `.damaged`. A `missing` file is not in
 * the folder of the user in the object store.
 */
const FileStatus = Schema.Literals(["intact", "damaged", "missing"]);

export type FileStatus = typeof FileStatus.Type;

/** A file in the list. `bytes` is `null` for a missing file whose size the store does not have. */
interface ManifestFile extends Omit<ExportedRunFile, "bytes"> {
  readonly bytes: number | null;
}

/** A run in the list of files. */
interface ManifestRun {
  readonly runId: string;
  readonly folder: string;
  readonly startedAt: number;
  readonly files: ReadonlyArray<ManifestFile>;
}

const MANIFEST_VERSION = 1;

/** The name differs for each archive, so all archives unpack into one directory. */
export const manifestName = (index: number): string => `files-${index + 1}.json`;

const OPENING = `{"version":${MANIFEST_VERSION},"runs":[\n`;
const CLOSING = "]}\n";

const ManifestLine = Schema.fromJsonString(
  Schema.Struct({
    runId: Schema.String,
    folder: Schema.String,
    /** Absent when the stored start is no date. */
    startedAt: Schema.optionalKey(Schema.String),
    files: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        kind: Schema.String,
        format: Schema.optionalKey(Schema.String),
        sha256: Schema.String,
        /** Absent for a missing file whose size the store does not have. */
        bytes: Schema.optionalKey(Schema.Finite),
        status: FileStatus,
      }),
    ),
  }),
);

const runLine = (run: ManifestRun, statusOf: (file: ManifestFile) => FileStatus): string =>
  Schema.encodeOption(ManifestLine)({
    runId: run.runId,
    folder: run.folder,
    ...Option.match(DateTime.make(run.startedAt), {
      onNone: () => ({}),
      onSome: (moment) => ({ startedAt: DateTime.formatIso(moment) }),
    }),
    files: Arr.map(run.files, (file) => ({
      name: file.name,
      kind: file.kind,
      ...(file.format === undefined ? {} : { format: file.format }),
      sha256: file.sha256,
      ...(file.bytes === null ? {} : { bytes: file.bytes }),
      status: statusOf(file),
    })),
    // Texts and finite numbers always encode.
  }).pipe(Option.getOrElse(() => "{}"));

const byteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

/** The bytes of the list without a run. */
export const MANIFEST_FRAME_BYTES = byteLength(OPENING) + byteLength(CLOSING);

/** The bytes that a run takes in the list, with room for the longest status, a comma and a line end. */
export const manifestRunBytes = (run: ManifestRun): number =>
  byteLength(runLine(run, () => "damaged")) + 2;

/** The list of files. Each line has the length that `manifestRunBytes` tells. */
export const manifestBytes = (
  runs: ReadonlyArray<ManifestRun>,
  statusOf: (file: ManifestFile) => FileStatus,
): Uint8Array => {
  const lines = Arr.map(runs, (run, index) => {
    const line = `${runLine(run, statusOf)}${index === runs.length - 1 ? "" : ","}`;
    return `${line}${Str.repeat(manifestRunBytes(run) - byteLength(line) - 1)(" ")}\n`;
  });
  return new TextEncoder().encode(`${OPENING}${Arr.join(lines, "")}${CLOSING}`);
};

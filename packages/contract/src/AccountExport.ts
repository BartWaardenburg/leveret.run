/**
 * The parts of the account export that no other document has: the files of
 * each run, the archives that hold them, and the values that only the export
 * shows. An absent value is an absent key.
 */
import * as Schema from "effect/Schema";
import { BestEffortRecord } from "./Records.ts";
import { SavedRoute } from "./Routes.ts";
import { RoutePreference } from "./Routing.ts";
import { RunStepResult, RunSummary, RunTrimRange } from "./Runs.ts";
import { CpMode } from "./Settings.ts";
import { IsoDate } from "./Workouts.ts";

const Version = Schema.Literal(1).check(Schema.isInt());
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * The format of an exported file. `leveret-recording-1` is the recording of
 * the watch and `leveret-samples-1` holds the samples. `README.txt` of the
 * first archive describes both. The other formats are imported files.
 */
export const ExportedFileFormat = Schema.Literals([
  "leveret-recording-1",
  "leveret-samples-1",
  "fit",
  "fit-gzip",
  "gpx",
  "gpx-gzip",
]).annotate({ identifier: "ExportedFileFormat" });

export type ExportedFileFormat = typeof ExportedFileFormat.Type;

/** One file of a run in an export archive. */
export const ExportedRunFile = Schema.Struct({
  /** `original` is the file that the runner recorded or imported. */
  kind: Schema.Literals(["original", "samples"]),
  /** The path in the archive, for example `runs/run_1/original.fit`. */
  name: Schema.NonEmptyString,
  sha256: Schema.NonEmptyString,
  bytes: Count,
  /** Absent for a file with an unknown ending. */
  format: Schema.optionalKey(ExportedFileFormat),
}).annotate({ identifier: "ExportedRunFile" });

export type ExportedRunFile = typeof ExportedRunFile.Type;

/** One ZIP archive with the files of a part of the runs, the oldest runs first. */
export const ExportArchive = Schema.Struct({
  index: Count,
  runCount: Count,
  /** The exact size of the archive. */
  bytes: Count,
  /** The path of the archive on the API. */
  href: Schema.NonEmptyString,
}).annotate({ identifier: "ExportArchive" });

export type ExportArchive = typeof ExportArchive.Type;

/** Response returned by `GET /account/export/archives`. */
export const ExportArchivesDocument = Schema.Struct({
  version: Version,
  archives: Schema.Array(ExportArchive),
}).annotate({ identifier: "ExportArchivesDocument" });

export type ExportArchivesDocument = typeof ExportArchivesDocument.Type;

/** The summary of a trimmed run before the trim. */
export const UntrimmedRunSummary = Schema.Struct({
  durationSec: Schema.Finite,
  distanceM: Schema.Finite,
  averagePowerW: Schema.optionalKey(Schema.Finite),
  maxPowerW: Schema.optionalKey(Schema.Finite),
  averageHeartRateBpm: Schema.optionalKey(Schema.Finite),
  maxHeartRateBpm: Schema.optionalKey(Schema.Finite),
  averageSpeedMps: Schema.optionalKey(Schema.Finite),
  averageCadenceSpm: Schema.optionalKey(Schema.Finite),
  elevationGainM: Schema.optionalKey(Schema.Finite),
  decouplingPct: Schema.optionalKey(Schema.Finite),
  efficiencyWPerBpm: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "UntrimmedRunSummary" });

export type UntrimmedRunSummary = typeof UntrimmedRunSummary.Type;

/** A run of the export: its summary, its files, and what the run detail shows. */
export const ExportedRun = Schema.Struct({
  ...RunSummary.fields,
  /** The files of the run in the archives. A file that is gone is not in the list. */
  files: Schema.optionalKey(Schema.Array(ExportedRunFile)),
  stepResults: Schema.optionalKey(Schema.Array(RunStepResult)),
  bestEfforts: Schema.optionalKey(Schema.Array(BestEffortRecord)),
  trim: Schema.optionalKey(RunTrimRange),
  untrimmed: Schema.optionalKey(UntrimmedRunSummary),
  /** What the runner said about the run. Absent when only the goal race decides `isRace`. */
  raceChoice: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "ExportedRun" });

export type ExportedRun = typeof ExportedRun.Type;

/** A route of the export with the preference that the runner drew it with. */
export const ExportedRoute = Schema.Struct({
  ...SavedRoute.fields,
  preference: Schema.optionalKey(RoutePreference),
}).annotate({ identifier: "ExportedRoute" });

export type ExportedRoute = typeof ExportedRoute.Type;

/** The critical power that the store fitted after one run. */
export const ExportedCriticalPower = Schema.Struct({
  date: IsoDate,
  runId: Schema.NonEmptyString,
  leveretCpWatts: Schema.optionalKey(Schema.Finite),
  wPrimeJoules: Schema.optionalKey(Schema.Finite),
  strydCpWatts: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "ExportedCriticalPower" });

export type ExportedCriticalPower = typeof ExportedCriticalPower.Type;

/** The critical power setting of the runner from `date` on. */
export const ExportedCriticalPowerSetting = Schema.Struct({
  date: IsoDate,
  cpMode: CpMode,
  manualCpWatts: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "ExportedCriticalPowerSetting" });

export type ExportedCriticalPowerSetting = typeof ExportedCriticalPowerSetting.Type;

/** A stored row that does not read. The export holds each other row. */
export const UnreadableRow = Schema.Struct({
  table: Schema.NonEmptyString,
  id: Schema.String,
}).annotate({ identifier: "UnreadableRow" });

export type UnreadableRow = typeof UnreadableRow.Type;

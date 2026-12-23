/**
 * The parts of the account export that no other document has: the files of
 * each run, the archives that hold them, and the values that only the export
 * shows. An absent value is an absent key.
 */
import * as Schema from "effect/Schema";
import { PlanAdaptation, PlanGeneration, TrainingPlan } from "./Plan.ts";
import { PredictionPoint, RacePrediction } from "./Prediction.ts";
import { BestEffortRecord } from "./Records.ts";
import { RunStepResult, RunSummary, RunTrimRange } from "./Runs.ts";
import { StoredScheduledRun } from "./ScheduledRuns.ts";
import { PowerSource } from "./Recording.ts";
import { CpMode } from "./Settings.ts";
import { PersonalStretch, StretchSource } from "./Stretches.ts";
import { EpochMillis } from "./Time.ts";
import { IsoDate, SavedWorkout } from "./Workouts.ts";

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
  /**
   * The path in the archive, for example `runs/run_1/original.fit`. The folder
   * is not always the run identifier: a name that is not safe on each disk is
   * different. A file whose bytes do not match `sha256` has the ending
   * `.damaged` in the archive.
   */
  name: Schema.NonEmptyString,
  /** The hash that the server stored when it got the file. */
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
  /** The size of the archive. It differs only when a file is damaged or gone. */
  bytes: Count,
  /** The path of the archive on the API. */
  href: Schema.NonEmptyString,
}).annotate({ identifier: "ExportArchive" });

export type ExportArchive = typeof ExportArchive.Type;

/** A run whose files are too large for one ZIP archive. No archive holds them. */
export const OversizedRun = Schema.Struct({
  runId: Schema.NonEmptyString,
  /** The size of its files. */
  bytes: Count,
}).annotate({ identifier: "OversizedRun" });

export type OversizedRun = typeof OversizedRun.Type;

/** Response returned by `GET /account/export/archives`. */
export const ExportArchivesDocument = Schema.Struct({
  version: Version,
  archives: Schema.Array(ExportArchive),
  /** Absent when the archives hold the files of each run. */
  oversizedRuns: Schema.optionalKey(Schema.Array(OversizedRun)),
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
  /** The files of the run in the archives. */
  files: Schema.optionalKey(Schema.Array(ExportedRunFile)),
  stepResults: Schema.optionalKey(Schema.Array(RunStepResult)),
  bestEfforts: Schema.optionalKey(Schema.Array(BestEffortRecord)),
  trim: Schema.optionalKey(RunTrimRange),
  untrimmed: Schema.optionalKey(UntrimmedRunSummary),
  /** What the runner said about the run. Absent when only the goal race decides `isRace`. */
  raceChoice: Schema.optionalKey(Schema.Boolean),
  /** The load of the run at a critical power of 1 W. Absent for a run without power. */
  loadBase: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "ExportedRun" });

export type ExportedRun = typeof ExportedRun.Type;

/** A stretch of the export with its ground. A stretch without matching has none of the two keys. */
export const ExportedStretch = Schema.Struct({
  ...PersonalStretch.fields,
  /** The ground that the server searches in each run, encoded with five decimals. */
  line: Schema.optionalKey(Schema.String),
  /** The part of a run that the stretch comes from. The runner can delete that run later. */
  source: Schema.optionalKey(StretchSource),
}).annotate({ identifier: "ExportedStretch" });

export type ExportedStretch = typeof ExportedStretch.Type;

/** A saved workout of the export with the times that the app does not show. */
export const ExportedWorkout = Schema.Struct({
  ...SavedWorkout.fields,
  createdAt: EpochMillis,
  /** Present for a deleted workout. */
  deletedAt: Schema.optionalKey(EpochMillis),
}).annotate({ identifier: "ExportedWorkout" });

export type ExportedWorkout = typeof ExportedWorkout.Type;

/** A scheduled run of the export. */
export const ExportedScheduledRun = Schema.Struct({
  ...StoredScheduledRun.fields,
  createdAt: EpochMillis,
  /** The place in the plan that a generation gave the run. */
  planSlot: Schema.optionalKey(Schema.String),
}).annotate({ identifier: "ExportedScheduledRun" });

export type ExportedScheduledRun = typeof ExportedScheduledRun.Type;

/** A scheduled run that the runner deleted. The server keeps it for some days, for an undo. */
export const ExportedRemovedRun = Schema.Struct({
  ...ExportedScheduledRun.fields,
  removedAt: EpochMillis,
}).annotate({ identifier: "ExportedRemovedRun" });

export type ExportedRemovedRun = typeof ExportedRemovedRun.Type;

/** One week of a generated plan as the next generation reads it. */
const PlanCourseWeek = Schema.Struct({
  start: Schema.Finite,
  factor: Schema.Finite,
  asked: Schema.Finite,
  budget: Schema.Finite,
  longKm: Schema.Finite,
  planned: Schema.Finite,
  longestKm: Schema.Finite,
  runs: Schema.Array(
    Schema.Struct({ slot: Schema.String, day: Schema.Finite, load: Schema.Finite }).annotate({
      identifier: "PlanCourseRun",
    }),
  ),
  kept: Schema.Finite,
}).annotate({ identifier: "PlanCourseWeek" });

/** One week of the full plan, for a runner who did each week before it. */
const PlanCourseFullWeek = Schema.Struct({
  start: Schema.Finite,
  load: Schema.Finite,
  planned: Schema.Finite,
  longKm: Schema.Finite,
}).annotate({ identifier: "PlanCourseFullWeek" });

/** The course of a generated plan. Each day is a number of days since 1970-01-01. */
export const PlanCourse = Schema.Struct({
  startMonday: Schema.Finite,
  startDay: Schema.Finite,
  historyFrom: Schema.Finite,
  firstRunDay: Schema.optionalKey(Schema.Finite),
  recentRuns: Schema.Finite,
  runDays: Schema.Struct({
    weekdays: Schema.Array(Schema.Finite),
    longDay: Schema.Finite,
  }).annotate({ identifier: "PlanCourseRunDays" }),
  startLoad: Schema.Finite,
  fitness: Schema.Finite,
  level: Schema.Finite,
  longestKm: Schema.Finite,
  full: Schema.Array(PlanCourseFullWeek),
  weeks: Schema.Array(PlanCourseWeek),
}).annotate({ identifier: "PlanCourse" });

/** The last generation of the plan with what it started from. */
export const ExportedPlanGeneration = Schema.Struct({
  ...PlanGeneration.fields,
  /** The day of the generation in the zone of the runner. */
  day: Schema.String,
  /** The Monday of week 1. */
  firstMonday: Schema.String,
  raceDate: Schema.String,
  raceDistanceKm: Schema.Finite,
  adaptations: Schema.Array(PlanAdaptation),
  course: Schema.optionalKey(PlanCourse),
}).annotate({ identifier: "ExportedPlanGeneration" });

/** The training plan of the export. */
export const ExportedPlan = Schema.Struct({
  ...TrainingPlan.fields,
  generation: Schema.optionalKey(ExportedPlanGeneration),
}).annotate({ identifier: "ExportedPlan" });

export type ExportedPlan = typeof ExportedPlan.Type;

/** A stored prediction of the export with the values that it came from. */
export const ExportedPrediction = Schema.Struct({
  ...PredictionPoint.fields,
  ...RacePrediction.fields,
  /** The start of the run. Absent for a point after a change of the critical power setting. */
  startedAt: Schema.optionalKey(EpochMillis),
  cpWatts: Schema.Finite.check(Schema.isGreaterThan(0)),
  cpSource: Schema.Literals(["manual", "fitted"]),
  modelVersion: Schema.NonEmptyString,
}).annotate({ identifier: "ExportedPrediction" });

export type ExportedPrediction = typeof ExportedPrediction.Type;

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
  manualCpSource: Schema.optionalKey(PowerSource),
}).annotate({ identifier: "ExportedCriticalPowerSetting" });

export type ExportedCriticalPowerSetting = typeof ExportedCriticalPowerSetting.Type;

/**
 * A stored row that is not in the export, because it does not read or because
 * it belongs to a row that does not read. The export holds each other row.
 * The table `run_files` names a file that is gone.
 */
export const UnreadableRow = Schema.Struct({
  table: Schema.NonEmptyString,
  id: Schema.String,
}).annotate({ identifier: "UnreadableRow" });

export type UnreadableRow = typeof UnreadableRow.Type;

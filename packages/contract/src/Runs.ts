/**
 * Run summaries, 1 Hz sample columns, FIT import payloads, and fitness report
 * documents shared across the API Worker, web app, and Swift clients
 * (ADR 0002, ADR 0003, ADR 0008, ADR 0010).
 */
import * as Schema from "effect/Schema";
import { IncompleteIds, UnreadableIds } from "./Lists.ts";
import { PredictionEffect } from "./Prediction.ts";
import { StepKind } from "./PreparedRun.ts";
import { PowerSource } from "./Recording.ts";
import { PlannedForRun } from "./ScheduledRuns.ts";
import { EpochMillis } from "./Time.ts";
import { WorkoutFamily } from "./Workout.ts";
import { EntityId, IsoDate } from "./Workouts.ts";

/** Version of the runs, import, and fitness documents. */
export const RUN_DOCUMENT_VERSION = 1;

const Version = Schema.Literal(RUN_DOCUMENT_VERSION).check(Schema.isInt());

const NullableNumber = Schema.NullOr(Schema.Finite);

/** 1 Hz sample columns decoded from an R2 column sample object. */
export const RunSampleColumnsSchema = Schema.Struct({
  elapsedSec: Schema.Array(Schema.Int),
  powerW: Schema.Array(NullableNumber),
  heartRateBpm: Schema.Array(NullableNumber),
  speedMps: Schema.Array(NullableNumber),
  cadenceSpm: Schema.Array(NullableNumber),
  altitudeM: Schema.Array(NullableNumber),
  distanceM: Schema.Array(NullableNumber),
  lat: Schema.Array(NullableNumber),
  lon: Schema.Array(NullableNumber),
  formPowerW: Schema.optional(Schema.Array(NullableNumber)),
  legSpringStiffness: Schema.optional(Schema.Array(NullableNumber)),
  airPowerW: Schema.optional(Schema.Array(NullableNumber)),
  temperatureC: Schema.optional(Schema.Array(NullableNumber)),
}).annotate({ identifier: "RunSampleColumns" });

export type RunSampleColumnsDocument = typeof RunSampleColumnsSchema.Type;

/** Best mean-maximal power at one standard duration. */
export const BestPowerEntry = Schema.Struct({
  durationSec: Schema.Int,
  watts: Schema.Finite,
}).annotate({ identifier: "BestPowerEntry" });

/** 64-point pace (sec/km) and heart rate (bpm) signature for run list cards (DESIGN.md). */
export const RunSignature64 = Schema.Struct({
  paceSecPerKm: Schema.Array(NullableNumber),
  heartRateBpm: Schema.Array(NullableNumber),
}).annotate({ identifier: "RunSignature64" });

export type RunSignature64 = typeof RunSignature64.Type;

/** Surface type for a recorded run. */
export const RunSurface = Schema.Literals([
  "road",
  "trail",
  "track",
  "treadmill",
  "mixed",
]).annotate({ identifier: "RunSurface" });

export type RunSurface = typeof RunSurface.Type;

/** Perceived effort rating on a 1 to 5 scale. */
export const RunEffort = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(5),
);

/**
 * The weather at the start of a run, from Apple WeatherKit. `humidity` is a
 * fraction from 0 to 1. `condition` is the WeatherKit condition code, for
 * example `Clear` or `Drizzle`.
 */
export const RunWeather = Schema.Struct({
  tempC: Schema.Finite,
  apparentTempC: NullableNumber,
  humidity: NullableNumber,
  windKph: NullableNumber,
  condition: Schema.NonEmptyString,
  fetchedAt: EpochMillis,
}).annotate({ identifier: "RunWeather" });

export type RunWeather = typeof RunWeather.Type;

/**
 * The device that measured the power of a run: a foot pod or the watch.
 * `unknown` for a run whose file does not tell it.
 */
export const RunPowerSource = Schema.Literals(["pod", "watch", "unknown"]).annotate({
  identifier: "RunPowerSource",
});

export type RunPowerSource = typeof RunPowerSource.Type;

/**
 * What the load of a run comes from:
 * - `critical-power`: the critical power of the power source of the run;
 * - `stryd`: the Stryd critical power that came with the run;
 * - `other-source`: the critical power of the other power source, an estimate;
 * - `average-power`: the average power of the run, without a critical power;
 * - `duration`: the duration, for a run without power.
 */
export const RunLoadBasis = Schema.Literals([
  "critical-power",
  "stryd",
  "other-source",
  "average-power",
  "duration",
]).annotate({ identifier: "RunLoadBasis" });

export type RunLoadBasis = typeof RunLoadBasis.Type;

/** Summary metrics and 64-point signature for one canonical run. */
export const RunSummary = Schema.Struct({
  id: Schema.NonEmptyString,
  sourceId: Schema.NonEmptyString,
  filename: Schema.NonEmptyString,
  startedAt: EpochMillis,
  durationSec: Schema.Int,
  distanceM: Schema.Finite,
  averagePowerW: NullableNumber,
  maxPowerW: NullableNumber,
  averageHeartRateBpm: NullableNumber,
  maxHeartRateBpm: NullableNumber,
  averageSpeedMps: NullableNumber,
  averageCadenceSpm: NullableNumber,
  elevationGainM: NullableNumber,
  strydCpWatts: NullableNumber,
  /**
   * The training load of the run from the load model. A client that reads
   * an older server gets no load and estimates it from the daily load.
   */
  load: Schema.optionalKey(Schema.Finite),
  /** What `load` comes from. An older server does not send it. */
  loadBasis: Schema.optionalKey(RunLoadBasis),
  /**
   * The critical power in use on the day of the run, on the scale of its power
   * source. Absent when there is none, and from an older server.
   */
  cpWatts: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
  /** The device that measured the power. An older server does not send it. */
  powerSource: Schema.optionalKey(RunPowerSource),
  /** The family of the run. A FIT import and an unstructured watch run have no family. */
  family: Schema.optionalKey(WorkoutFamily),
  title: Schema.optionalKey(Schema.String),
  shoeId: Schema.optionalKey(Schema.NonEmptyString),
  effort: Schema.optionalKey(RunEffort),
  note: Schema.optionalKey(Schema.String),
  surface: Schema.optionalKey(RunSurface),
  decouplingPct: Schema.optionalKey(Schema.Finite),
  efficiencyWPerBpm: Schema.optionalKey(Schema.Finite),
  /** The weather at the start. A run without a position, or a server without WeatherKit, has none. */
  weather: Schema.optionalKey(RunWeather),
  /**
   * The run is a race: the choice of the runner, or without a choice a match
   * with the goal race of the plan. The back-test of the prediction uses it.
   */
  isRace: Schema.optionalKey(Schema.Boolean),
  /** Tells if the runner chose `isRace` or if it follows the goal race. */
  raceMark: Schema.optionalKey(Schema.Literals(["automatic", "chosen"])),
  /** The scheduled run that this run completed. */
  scheduledRunId: Schema.optionalKey(EntityId),
  /** The calendar day of the start in `timeZone`. */
  localDate: Schema.optionalKey(IsoDate),
  /** The IANA time zone of the run. */
  timeZone: Schema.optionalKey(Schema.NonEmptyString),
  signature64: RunSignature64,
  bestPowers: Schema.Array(BestPowerEntry),
  changeSeq: Schema.Int,
}).annotate({ identifier: "RunSummary" });

export type RunSummary = typeof RunSummary.Type;

/** Patch request to edit user-editable metadata on a recorded run. */
export const UpdateRunRequest = Schema.Struct({
  title: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  family: Schema.optional(Schema.NullOr(WorkoutFamily)),
  shoeId: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  effort: Schema.optional(Schema.NullOr(RunEffort)),
  note: Schema.optional(Schema.NullOr(Schema.String)),
  surface: Schema.optional(Schema.NullOr(RunSurface)),
  /** The choice of the runner. It holds after each later change of the goal or the run. */
  isRace: Schema.optional(Schema.Boolean),
  /** The power source that the runner gives the run. */
  powerSource: Schema.optional(RunPowerSource),
  /** Removes the choice of the runner, so the goal race decides. With `isRace` it gives 400. */
  raceMark: Schema.optionalKey(Schema.Literal("automatic")),
  /**
   * The `changeSeq` of the run that the edit starts from. Another stored
   * number conflicts. An absent value writes on each stored run.
   */
  baseChangeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).annotate({ identifier: "UpdateRunRequest" });

export type UpdateRunRequest = typeof UpdateRunRequest.Type;

/** Updated run summary returned by `PATCH /runs/:runId`. */
export const UpdateRunResponse = Schema.Struct({
  version: Version,
  run: RunSummary,
}).annotate({ identifier: "UpdateRunResponse" });

export type UpdateRunResponse = typeof UpdateRunResponse.Type;

/** Confirmation returned by `DELETE /runs/:runId`. */
export const DeleteRunResponse = Schema.Struct({
  version: Version,
  deletedRunId: Schema.NonEmptyString,
  changeSeq: Schema.Int,
}).annotate({ identifier: "DeleteRunResponse" });

export type DeleteRunResponse = typeof DeleteRunResponse.Type;

/** The days that a deleted run stays in the trash. */
export const RUN_TRASH_DAYS = 30;

/** A deleted run that a restore can bring back. */
export const TrashedRun = Schema.Struct({
  id: Schema.NonEmptyString,
  filename: Schema.NonEmptyString,
  title: Schema.optionalKey(Schema.String),
  family: Schema.optionalKey(WorkoutFamily),
  startedAt: EpochMillis,
  /** The calendar day of the start in `timeZone`. */
  localDate: IsoDate,
  /** The IANA time zone of the run. */
  timeZone: Schema.NonEmptyString,
  distanceM: Schema.Finite,
  durationSec: Schema.Int,
  /** The change number of the delete. A restore names the delete that it takes back. */
  changeSeq: Schema.Int,
  deletedAt: EpochMillis,
  /** The moment of the permanent removal. */
  purgeAfter: EpochMillis,
}).annotate({ identifier: "TrashedRun" });

export type TrashedRun = typeof TrashedRun.Type;

/** A run of the trash, with the time that is left for a restore. */
export const RunTrashItem = Schema.Struct({
  ...TrashedRun.fields,
  /** The days until the permanent removal, rounded up. */
  daysLeft: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: RUN_TRASH_DAYS })),
}).annotate({ identifier: "RunTrashItem" });

export type RunTrashItem = typeof RunTrashItem.Type;

/** The deleted runs that a restore can bring back, the last deleted run first. */
export const RunTrashDocument = Schema.Struct({
  version: Version,
  runs: Schema.Array(RunTrashItem),
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "RunTrashDocument" });

export type RunTrashDocument = typeof RunTrashDocument.Type;

/** The run that `POST /trash/runs/:runId/restore` brought back. */
export const RestoreRunResponse = Schema.Struct({
  version: Version,
  run: RunSummary,
}).annotate({ identifier: "RestoreRunResponse" });

export type RestoreRunResponse = typeof RestoreRunResponse.Type;

/** The runs that `POST /trash/runs/purge` removed for good. */
export const PurgeRunsResponse = Schema.Struct({
  version: Version,
  purgedRunIds: Schema.Array(Schema.NonEmptyString),
}).annotate({ identifier: "PurgeRunsResponse" });

export type PurgeRunsResponse = typeof PurgeRunsResponse.Type;

/** A critical power in use, with the power source that it comes from. */
const CriticalPowerInUse = Schema.Struct({
  watts: Schema.Finite,
  powerSource: RunPowerSource,
}).annotate({ identifier: "CriticalPowerInUse" });

/** What the delete of a run changes in the values of the runner. */
export const RunDeleteEffect = Schema.Struct({
  version: Version,
  runId: Schema.NonEmptyString,
  /** The days that the run stays in the trash. */
  trashDays: Schema.Int,
  /** The distances whose best time of all time this run holds, the shortest first. */
  recordDistancesM: Schema.Array(Schema.Finite),
  /** The attempts on stretches that go with the run. */
  stretchAttempts: Schema.Int,
  /** The load of the week of the run, Monday to Sunday. Absent when its day does not read. */
  weekLoad: Schema.optionalKey(
    Schema.Struct({ before: Schema.Finite, after: Schema.Finite }).annotate({
      identifier: "WeekLoadChange",
    }),
  ),
  /** The critical power in use today. A side is absent when no critical power is available. */
  criticalPower: Schema.Struct({
    before: Schema.optionalKey(CriticalPowerInUse),
    after: Schema.optionalKey(CriticalPowerInUse),
  }).annotate({ identifier: "CriticalPowerChange" }),
  /** The scheduled run that is planned again. */
  scheduledRunId: Schema.optionalKey(EntityId),
}).annotate({ identifier: "RunDeleteEffect" });

export type RunDeleteEffect = typeof RunDeleteEffect.Type;

/** List of the authenticated user's runs, newest first. */
export const RunListDocument = Schema.Struct({
  version: Version,
  runs: Schema.Array(RunSummary),
  unreadableIds: UnreadableIds,
  incompleteIds: IncompleteIds,
}).annotate({ identifier: "RunListDocument" });

export type RunListDocument = typeof RunListDocument.Type;

/** Planned versus actual summary metrics computed for one workout step. */
export const RunStepResult = Schema.Struct({
  stepIndex: Schema.Int,
  name: Schema.NonEmptyString,
  kind: StepKind,
  /** `true` for a lap of a run without a plan. Absent for a step of a plan. See `RecordingStepEvent`. */
  isLap: Schema.optionalKey(Schema.Boolean),
  startedAtSec: Schema.Int,
  endedAtSec: Schema.Int,
  actualDurationSec: Schema.Int,
  actualDistanceM: Schema.Finite,
  averagePowerW: NullableNumber,
  averageHeartRateBpm: NullableNumber,
  averageSpeedMps: NullableNumber,
  plannedDurationSec: NullableNumber,
  plannedDistanceM: NullableNumber,
  plannedMinPowerW: NullableNumber,
  plannedMaxPowerW: NullableNumber,
  /** The target of a step on heart rate. Absent for each other step. */
  plannedMinHeartRateBpm: Schema.optionalKey(Schema.Finite),
  plannedMaxHeartRateBpm: Schema.optionalKey(Schema.Finite),
  /** The target of a step on pace, in seconds for each kilometer. Absent for each other step. */
  plannedMinPaceSecPerKm: Schema.optionalKey(Schema.Finite),
  plannedMaxPaceSecPerKm: Schema.optionalKey(Schema.Finite),
  inTargetPct: NullableNumber,
}).annotate({ identifier: "RunStepResult" });

export type RunStepResult = typeof RunStepResult.Type;

/** Inclusive non-destructive trim range in seconds on the original run timeline. */
export const RunTrimRange = Schema.Struct({
  startSec: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  endSec: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "RunTrimRange" });

export type RunTrimRange = typeof RunTrimRange.Type;

/** Request payload for `POST /runs/:runId/trim`. */
export const TrimRunRequest = Schema.Struct({
  startSec: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  endSec: Schema.Int.check(Schema.isGreaterThan(0)),
  /**
   * The `changeSeq` of the run that the trim starts from. Another stored
   * number conflicts. An absent value trims each stored run.
   */
  baseChangeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).annotate({ identifier: "TrimRunRequest" });

export type TrimRunRequest = typeof TrimRunRequest.Type;

/** Full run summary paired with decoded 1 Hz sample columns from R2. */
export const RunDetailDocument = Schema.Struct({
  version: Version,
  run: RunSummary,
  columns: RunSampleColumnsSchema,
  stepResults: Schema.optional(Schema.Array(RunStepResult)),
  trim: Schema.optionalKey(Schema.NullOr(RunTrimRange)),
  canRestore: Schema.optionalKey(Schema.Boolean),
  /** The scheduled run that this run completed. Absent for a run without a plan. */
  planned: Schema.optionalKey(PlannedForRun),
  /**
   * The predicted time before and after this run, for the goal distance or
   * for the half marathon. Absent without an earlier prediction.
   */
  predictionEffect: Schema.optionalKey(PredictionEffect),
}).annotate({ identifier: "RunDetailDocument" });

export type RunDetailDocument = typeof RunDetailDocument.Type;

/**
 * The work steps of a run together: their time, their distance and their
 * time-weighted averages. A step without a distance adds no time, so the time
 * and the distance give the pace.
 */
export const RunWork = Schema.Struct({
  durationSec: Schema.Finite,
  distanceM: Schema.Finite,
  averagePowerW: NullableNumber,
  averageHeartRateBpm: NullableNumber,
}).annotate({ identifier: "RunWork" });

export type RunWork = typeof RunWork.Type;

/**
 * The aerobic efficiency of the two halves of a run, and the decoupling
 * between them. A steady workout counts its work steps only.
 */
export const RunHalves = Schema.Struct({
  firstHalfWPerBpm: Schema.Finite,
  secondHalfWPerBpm: Schema.Finite,
  decouplingPct: Schema.Finite,
}).annotate({ identifier: "RunHalves" });

export type RunHalves = typeof RunHalves.Type;

/** An earlier run that compares with a run. `GET /runs` holds its other values. */
export const ComparableRun = Schema.Struct({
  runId: Schema.NonEmptyString,
  /** Absent for a run without work steps. */
  work: Schema.optionalKey(RunWork),
  /** Only on the last run, when the family compares the halves. */
  halves: Schema.optionalKey(RunHalves),
}).annotate({ identifier: "ComparableRun" });

export type ComparableRun = typeof ComparableRun.Type;

/**
 * An earlier run with the same number of work steps, each with the same
 * planned time or distance. The targets can differ.
 */
export const EqualSession = Schema.Struct({
  runId: Schema.NonEmptyString,
  /** The step index of each planned work step. A step without a result was not done. */
  plannedStepIndexes: Schema.Array(Schema.Int),
  /**
   * The results of the work steps inside the trim of the run. A step that the
   * trim cuts has no averages and no distance.
   */
  steps: Schema.Array(RunStepResult),
}).annotate({ identifier: "EqualSession" });

export type EqualSession = typeof EqualSession.Type;

/** The earlier runs that the review of a run compares it with. */
export const RunComparisonDocument = Schema.Struct({
  version: Version,
  runId: Schema.NonEmptyString,
  /** The newest equal sessions, newest first. */
  sessions: Schema.Array(EqualSession),
  /** The newest comparable run. Absent for a run without one. */
  last: Schema.optionalKey(ComparableRun),
  /** The comparable runs that give the usual values, newest first. */
  usual: Schema.Array(ComparableRun),
}).annotate({ identifier: "RunComparisonDocument" });

export type RunComparisonDocument = typeof RunComparisonDocument.Type;

/** Maximum accepted base64-encoded FIT payload length (16 MB). */
export const MAX_FIT_BASE64_LENGTH = 16 * 1024 * 1024;

/** Request payload to import one FIT file. */
export const ImportFitRequest = Schema.Struct({
  filename: Schema.NonEmptyString,
  fitBase64: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_FIT_BASE64_LENGTH)),
  strydCpWatts: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  /** The IANA time zone of the client that sends the file. */
  timeZone: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "ImportFitRequest" });

export type ImportFitRequest = typeof ImportFitRequest.Type;

/** Result of importing a FIT file. */
export const ImportFitResponse = Schema.Struct({
  version: Version,
  runId: Schema.NonEmptyString,
  deduplicated: Schema.Boolean,
  changeSeq: Schema.Int,
}).annotate({ identifier: "ImportFitResponse" });

export type ImportFitResponse = typeof ImportFitResponse.Type;

/** The largest number of activity files in one `POST /imports/strava` request. */
export const MAX_STRAVA_BATCH_FILES = 10;

/**
 * The largest sum of `dataBase64` lengths across all activities in one
 * `POST /imports/strava` request (32 MiB of base64 text, about 24 MiB of raw
 * files), keeping the JSON body under `MAX_UPLOAD_BODY_BYTES` (40 MiB).
 */
export const MAX_STRAVA_BATCH_BASE64_LENGTH = 32 * 1024 * 1024;

/**
 * One activity file of a Strava export with its row of `activities.csv`.
 * `path` is the path in the archive, for example `activities/123.fit.gz`.
 * The API reads `.fit`, `.fit.gz`, `.gpx`, and `.gpx.gz` files.
 */
export const StravaActivityUpload = Schema.Struct({
  path: Schema.NonEmptyString,
  dataBase64: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_FIT_BASE64_LENGTH)),
  activityId: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  activityType: Schema.optionalKey(Schema.String),
  /** The IANA time zone of the client that sends the file. */
  timeZone: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "StravaActivityUpload" });

export type StravaActivityUpload = typeof StravaActivityUpload.Type;

/** Request payload to import one batch of activities from a Strava export. */
export const ImportStravaRequest = Schema.Struct({
  activities: Schema.Array(StravaActivityUpload).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_STRAVA_BATCH_FILES),
    Schema.makeFilter((activities) => {
      let totalLength = 0;
      for (const activity of activities) {
        totalLength += activity.dataBase64.length;
        if (totalLength > MAX_STRAVA_BATCH_BASE64_LENGTH) {
          return `Total base64 payload across activities must be at most ${String(MAX_STRAVA_BATCH_BASE64_LENGTH)} characters.`;
        }
      }
      return undefined;
    }),
  ),
}).annotate({ identifier: "ImportStravaRequest" });

export type ImportStravaRequest = typeof ImportStravaRequest.Type;

/**
 * The result of one Strava activity: a new run, a duplicate of a stored run,
 * an activity that is not a run, or a file that the API could not read.
 */
export const StravaImportStatus = Schema.Literals([
  "imported",
  "duplicate",
  "skipped",
  "failed",
]).annotate({ identifier: "StravaImportStatus" });

export type StravaImportStatus = typeof StravaImportStatus.Type;

/** The result of one activity file of a Strava import. */
export const StravaImportResult = Schema.Struct({
  path: Schema.NonEmptyString,
  status: StravaImportStatus,
  runId: Schema.NullOr(Schema.NonEmptyString),
  reason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "StravaImportResult" });

export type StravaImportResult = typeof StravaImportResult.Type;

/** Result of `POST /imports/strava`. `skipped` counts duplicates and activities that are not runs. */
export const ImportStravaResponse = Schema.Struct({
  version: Version,
  imported: Schema.Int,
  skipped: Schema.Int,
  failed: Schema.Int,
  results: Schema.Array(StravaImportResult),
}).annotate({ identifier: "ImportStravaResponse" });

export type ImportStravaResponse = typeof ImportStravaResponse.Type;

/** One day in the fitness, fatigue, and form time series. */
export const FitnessDailyPoint = Schema.Struct({
  date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  load: Schema.Finite,
  fitness: Schema.Finite,
  fatigue: Schema.Finite,
  form: Schema.Finite,
}).annotate({ identifier: "FitnessDailyPoint" });

export type FitnessDailyPoint = typeof FitnessDailyPoint.Type;

/** One entry comparing Leveret critical power against optional Stryd critical power. */
export const CpHistoryEntry = Schema.Struct({
  date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  leveretCpWatts: NullableNumber,
  strydCpWatts: NullableNumber,
  runId: Schema.NonEmptyString,
}).annotate({ identifier: "CpHistoryEntry" });

export type CpHistoryEntry = typeof CpHistoryEntry.Type;

/** Latest critical power, fitness/fatigue/form series, and CP history report. */
export const FitnessReportDocument = Schema.Struct({
  version: Version,
  latestCpWatts: NullableNumber,
  /** The W' of the fit that gives `latestCpWatts`. Absent when the store does not know it. */
  latestWPrimeJoules: Schema.optionalKey(Schema.Finite),
  /**
   * The power source that the critical power belongs to. Absent when no run
   * with power tells its source and the runner did not choose one.
   */
  powerSource: Schema.optionalKey(PowerSource),
  series: Schema.Array(FitnessDailyPoint),
  cpHistory: Schema.Array(CpHistoryEntry),
  /** The runs whose load or day the server could not read. `series` can lack their load. */
  unreadableIds: UnreadableIds,
  /**
   * The runs whose critical power or power curve the server could not read.
   * `latestCpWatts` can come from an earlier run.
   */
  unreadableCpIds: UnreadableIds,
  /**
   * The change number of the store at this read. Another number in another
   * answer tells that the account changed between them.
   */
  changeSeq: Schema.optionalKey(Schema.Int),
}).annotate({ identifier: "FitnessReportDocument" });

export type FitnessReportDocument = typeof FitnessReportDocument.Type;

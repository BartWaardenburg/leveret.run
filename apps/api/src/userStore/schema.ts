/**
 * Domain schemas, errors, and versioned SQLite migrations for the per-user
 * Durable Object store (docs/architecture/decisions/0015-phone-first.md).
 */
import type { ExportedPlan } from "@leveret/contract/AccountExport";
import type { GoalRace, PutTrainingPlanRequest, TrainingPlan } from "@leveret/contract/Plan";
import type {
  PredictionEffect,
  PredictionRefusal,
  PredictionTarget,
} from "@leveret/contract/Prediction";
import type { WatchDisplaySettings } from "@leveret/contract/PreparedRunV2";
import type { BestEffortRecord, DistanceRecords } from "@leveret/contract/Records";
import type { CreateRouteRequest, SavedRoute, UpdateRouteRequest } from "@leveret/contract/Routes";
import type {
  RunLoadBasis,
  RunPowerSource,
  RunSignature64,
  RunStepResult,
  RunSurface,
  RunWeather,
  TrashedRun,
  UpdateRunRequest,
} from "@leveret/contract/Runs";
import type { ScheduledRun, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { UpdateSettingsRequest, UserSettings } from "@leveret/contract/Settings";
import type { CreateShoeRequest, Shoe, UpdateShoeRequest } from "@leveret/contract/Shoes";
import type {
  CreateStretchRequest,
  PersonalStretch,
  StretchElevation,
  UpdateStretchRequest,
} from "@leveret/contract/Stretches";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { Prediction } from "@leveret/models/Prediction";
import type { MeasuredPowerSource } from "@leveret/models/PowerSource";
import type { BacktestReport, CpChoice } from "@leveret/models/PredictionHistory";
import * as Effect from "effect/Effect";
import type { StretchEffort, TrackBox } from "@leveret/models/Stretch";
import * as Schema from "effect/Schema";
import type { ExportRows } from "./exportRows.ts";
import type { StoredRunObjects } from "./runObjects.ts";

/** A single parameter value accepted by SQLite statements. */
export type SqlParam = string | number | null | ArrayBuffer;

/** A single row returned by SQLite statements. */
export type SqlRow = Readonly<Record<string, SqlParam>>;

/** Cloud-agnostic SQLite interface implemented by the Durable Object adapter and unit tests. */
export interface UserStoreSql<R = never> {
  readonly exec: (
    query: string,
    params?: ReadonlyArray<SqlParam>,
  ) => Effect.Effect<ReadonlyArray<SqlRow>, UserStoreError, R>;
  readonly transaction: <A, E>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | UserStoreError, R>;
}

/** Storage failure inside a user store operation. */
export class UserStoreError extends Schema.TaggedError<UserStoreError>()(
  "@leveret/api/UserStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

/** Decodes a stored row. The error names the read in `operation`. */
export const decodeRow = <S extends Schema.Top>(
  schema: S,
  operation: string,
  row: unknown,
): Effect.Effect<S["Type"], UserStoreError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(
    Effect.mapError(
      (error) =>
        new UserStoreError({
          operation,
          message: String(error),
        }),
    ),
  );

/** Invalid schema migration target or state inside a user store. */
export class UserStoreMigrationError extends Schema.TaggedError<UserStoreMigrationError>()(
  "@leveret/api/UserStoreMigrationError",
  {
    targetVersion: Schema.Finite,
    message: Schema.String,
  },
) {}

/**
 * A write of the plan that the store refused: `conflict` for a stale
 * revision, `invalid` for a value that the plan cannot hold.
 */
export class PlanWriteError extends Schema.TaggedError<PlanWriteError>()(
  "@leveret/api/PlanWriteError",
  {
    code: Schema.Literals(["conflict", "invalid"]),
    message: Schema.String,
  },
) {}

/** Run families from ADR 0015. */
export const RunFamily = Schema.Literals(["easy", "reps", "long", "steady_hard", "test"]);

/** A run family from ADR 0015. */
type RunFamily = typeof RunFamily.Type;

export const UserStoreSnapshot = Schema.Struct({
  schemaVersion: Schema.Int,
  changeSeq: Schema.Int,
});
export type UserStoreSnapshot = typeof UserStoreSnapshot.Type;

export const MigrateResult = Schema.Struct({
  previousVersion: Schema.Int,
  currentVersion: Schema.Int,
});
export type MigrateResult = typeof MigrateResult.Type;

export const MigrateInput = Schema.Struct({
  targetVersion: Schema.optional(Schema.Int),
});

export interface BestPowerInput {
  readonly durationSec: number;
  readonly watts: number;
}

export interface RecordRunInput {
  readonly id: string;
  readonly sourceId: string;
  readonly filename: string;
  readonly startedAt: number;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly strydCpWatts: number | null;
  readonly signature64: RunSignature64;
  readonly bestPowers: ReadonlyArray<BestPowerInput>;
  /** The store sets the date of each effort to the local date of the run. */
  readonly bestEfforts?: ReadonlyArray<BestEffortRecord>;
  readonly stepResults?: ReadonlyArray<RunStepResult>;
  readonly family?: RunFamily;
  readonly title?: string | null;
  readonly shoeId?: string | null;
  readonly effort?: number | null;
  readonly note?: string | null;
  readonly surface?: RunSurface | null;
  readonly decouplingPct?: number | null;
  readonly efficiencyWPerBpm?: number | null;
  readonly powerW: ReadonlyArray<number | null>;
  readonly sampleObjectKey: string;
  readonly sampleSha256: string;
  readonly originalObjectKey: string;
  readonly originalSha256: string;
  /** The device that measured the power. Absent stands for `unknown`. */
  readonly powerSource?: RunPowerSource;
  /** The time zone from the recording header or the import request. */
  readonly timeZone?: string | null;
  /** The prepared run of the recording header. It links the run to its scheduled run. */
  readonly preparedRunId?: string | null;
  /** The ground of the whole recording, or `null` without GPS. Absent: a later read of the samples finds it. */
  readonly box?: TrackBox | null;
}

export interface RecordRunResult {
  readonly runId: string;
  readonly deduplicated: boolean;
  readonly changeSeq: number;
}

export type RecordWatchRecordingResult =
  | {
      readonly status: "created";
      readonly runId: string;
      readonly sha256: string;
      readonly changeSeq: number;
    }
  | {
      readonly status: "deduplicated";
      /** The runner deleted the run, so the recording wrote nothing and needs no objects. */
      readonly deleted: boolean;
      readonly runId: string;
      readonly sha256: string;
      readonly changeSeq: number;
    }
  | {
      readonly status: "conflict";
      readonly deleted: boolean;
      readonly runId: string;
      readonly existingSha256: string;
    };

export interface OriginalRunSummary {
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly decouplingPct: number | null;
  readonly efficiencyWPerBpm: number | null;
}

export interface StoredRun {
  readonly id: string;
  readonly sourceId: string;
  readonly filename: string;
  readonly startedAt: number;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly strydCpWatts: number | null;
  readonly powerSource: RunPowerSource;
  readonly load: number;
  /** `null` only inside the write of a new run. */
  readonly loadBasis: RunLoadBasis | null;
  /** The critical power in use on the day of the run, on the scale of its power source. */
  readonly cpWatts: number | null;
  readonly signature64: RunSignature64;
  readonly bestPowers: ReadonlyArray<BestPowerInput>;
  readonly stepResults: ReadonlyArray<RunStepResult>;
  readonly family: RunFamily | null;
  readonly title: string | null;
  readonly shoeId: string | null;
  readonly effort: number | null;
  readonly note: string | null;
  readonly surface: RunSurface | null;
  readonly decouplingPct: number | null;
  readonly efficiencyWPerBpm: number | null;
  readonly sampleObjectKey: string;
  readonly sampleSha256: string;
  readonly originalObjectKey: string;
  readonly originalSha256: string;
  readonly trimStartSec: number | null;
  readonly trimEndSec: number | null;
  readonly originalDurationSec: number | null;
  readonly originalSummary: OriginalRunSummary | null;
  readonly weather: RunWeather | null;
  readonly isRace: boolean;
  readonly raceMark: "automatic" | "chosen";
  readonly scheduledRunId: string | null;
  readonly timeZone: string;
  /** The calendar day of the start in `timeZone`. */
  readonly localDate: string;
  readonly changeSeq: number;
}

export interface StoredRunMetricsUpdate {
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly signature64: RunSignature64;
  readonly bestPowers: ReadonlyArray<BestPowerInput>;
  readonly bestEfforts: ReadonlyArray<BestEffortRecord>;
  readonly decouplingPct: number | null;
  readonly efficiencyWPerBpm: number | null;
  readonly powerW: ReadonlyArray<number | null>;
  readonly trimStartSec: number | null;
  readonly trimEndSec: number | null;
  readonly originalDurationSec: number;
}

export type StoredPlan = TrainingPlan;
export type StoredPutPlanInput = PutTrainingPlanRequest;

export interface StoredAccountCounts {
  readonly runs: number;
  readonly routes: number;
  readonly stretches: number;
  readonly shoes: number;
  /** The saved workouts without the deleted ones. */
  readonly workouts: number;
  readonly scheduledRuns: number;
}

export interface StoredAccountDeletionState {
  readonly scheduledForMs: number | null;
  readonly counts: StoredAccountCounts;
}

/** The state after a schedule or a cancel, and the time that this write replaced. */
export interface StoredAccountDeletionChange extends StoredAccountDeletionState {
  readonly replacedForMs: number | null;
}

export interface DeleteEntityResult {
  readonly deletedId: string;
  readonly changeSeq: number;
}

/** The runs that a purge of the trash removed, and the files that no run uses any more. */
export interface PurgedRuns {
  readonly runIds: ReadonlyArray<string>;
  readonly objectKeys: ReadonlyArray<string>;
}

export interface StoredRecordsReport {
  readonly year: number;
  readonly distances: ReadonlyArray<DistanceRecords>;
  /** The runs with a best effort that does not read, and that names no distance of the report. */
  readonly unreadableIds: ReadonlyArray<string>;
  /** The change number of the store at the read. */
  readonly changeSeq: number;
}

export type StoredRunPatch = UpdateRunRequest;
export type StoredShoe = Shoe;
export type StoredCreateShoeInput = CreateShoeRequest;
export type StoredUpdateShoeInput = UpdateShoeRequest;
export type StoredRoute = SavedRoute;
export type StoredCreateRouteInput = CreateRouteRequest;
export type StoredStretch = PersonalStretch;
export type StoredCreateStretchInput = CreateStretchRequest;

/** What the samples of a source give for a new stretch. */
export interface StretchMeasurement {
  /** The ground of the stretch, or `null` when the source has no GPS for it. */
  readonly line: string | null;
  /** The profile of the source, or `null` when its samples do not give the whole altitude. */
  readonly elevation: StretchElevation | null;
  readonly effort: StretchEffort;
}

export type StoredUpdateStretchInput = UpdateStretchRequest;
export type StoredUpdateRouteInput = UpdateRouteRequest;
export type StoredSettings = UserSettings;
export type StoredUpdateSettingsInput = UpdateSettingsRequest;

export interface StoredFitnessDaily {
  readonly date: string;
  readonly load: number;
  readonly fitness: number;
  readonly fatigue: number;
  readonly form: number;
}

export interface StoredCpHistory {
  readonly date: string;
  readonly runId: string;
  readonly leveretCpWatts: number | null;
  readonly strydCpWatts: number | null;
}

export interface StoredFitnessReport {
  readonly latestCpWatts: number | null;
  /** The W' of the fit that gives `latestCpWatts`. */
  readonly latestWPrimeJoules: number | null;
  /** The active power source, or `null` when no run tells one. */
  readonly powerSource: MeasuredPowerSource | null;
  readonly series: ReadonlyArray<StoredFitnessDaily>;
  readonly cpHistory: ReadonlyArray<StoredCpHistory>;
  /** The runs whose load or day does not read. */
  readonly unreadableIds: ReadonlyArray<string>;
  /** The runs whose critical power or power curve does not read. */
  readonly unreadableCpIds: ReadonlyArray<string>;
  /** The change number of the store at the read. */
  readonly changeSeq: number;
}

/** The result of a workout write. */
export interface PutWorkoutResult {
  readonly workout: SavedWorkout;
  readonly updatedScheduledRunIds: ReadonlyArray<string>;
}

/** An inclusive range of calendar days. */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

/** The runner deleted the run with this identifier, so no other run can take it. */
export class DeletedRunIdError extends Schema.TaggedError<DeletedRunIdError>()(
  "@leveret/api/DeletedRunIdError",
  { runId: Schema.String },
) {}

/** The store changed after the caller read the runs of a zone fill, so the fill wrote nothing. */
export class StaleZoneFillError extends Schema.TaggedError<StaleZoneFillError>()(
  "@leveret/api/StaleZoneFillError",
  { message: Schema.String },
) {}

/** The result of a batch of scheduled run writes. */
export interface ApplyScheduledRunsResult {
  readonly runs: ReadonlyArray<ScheduledRun>;
  readonly deletedIds: ReadonlyArray<string>;
  /** The last change of the named scheduled runs. */
  readonly changeSeq: number;
}

/** What the compile and the totals of a workout need to know of the runner. */
export interface PlanContext {
  readonly timeZone: string;
  /** The day of the request in `timeZone`. */
  readonly today: string;
  readonly cpWatts: number | null;
  /** The source that `cpWatts` belongs to, or `null` when it is not known. */
  readonly cpSource: MeasuredPowerSource | null;
  /** The average speed of the last 90 days. */
  readonly speedMps: number | null;
}

/** The part of a saved route that the plan shows. */
export interface PlannedRouteLine {
  readonly id: string;
  readonly name: string;
  readonly distanceM: number;
  readonly polyline: string;
  readonly watchPolyline: string;
}

/** The planned runs of the next days with their routes, for the watch. */
export interface PreparedSource {
  readonly context: PlanContext;
  readonly display: WatchDisplaySettings;
  /** The goal race of the plan, or `null` without one or when it does not decode. */
  readonly goalRace: GoalRace | null;
  readonly runs: ReadonlyArray<StoredScheduledRun>;
  /** The scheduled runs of these days whose rows do not decode. */
  readonly unreadableIds: ReadonlyArray<string>;
  readonly routes: ReadonlyArray<PlannedRouteLine>;
}

/** The scheduled run of a recorded run. */
export interface PlannedSource {
  readonly context: PlanContext;
  readonly run: StoredScheduledRun;
  readonly route: PlannedRouteLine | null;
}

/** A stored prediction for one distance. */
export interface StoredPrediction extends Omit<Prediction, "status" | "speedPerWatt"> {
  readonly date: string;
  readonly distanceM: number;
  /** `null` for the start of a day with a new critical power setting. */
  readonly runId: string | null;
  /** The start of the run. 0 without a run. */
  readonly startedAt: number;
}

/** The predicted time before and after a run. */
export type StoredPredictionEffect = PredictionEffect;

/** The prediction of the runner, read in one transaction. */
export interface PredictionSource {
  readonly modelVersion: string;
  readonly computedAt: number;
  readonly cp: CpChoice | null;
  readonly refusal: typeof PredictionRefusal.Type | null;
  readonly goalRace: GoalRace | null;
  readonly goal: StoredPrediction | null;
  readonly target: PredictionTarget | null;
  readonly standard: ReadonlyArray<StoredPrediction>;
  readonly history: ReadonlyArray<StoredPrediction>;
  readonly backtest: BacktestReport;
  /** The days with a critical power setting that does not read. */
  readonly unreadableCpDates: ReadonlyArray<string>;
}

/** A run with its scheduled run and its effect on the prediction, read in one transaction. */
export interface RunDocumentSource {
  readonly run: StoredRun;
  readonly planned: PlannedSource | null;
  readonly predictionEffect: StoredPredictionEffect | null;
}

/** The data of the account export, read in one transaction. */
export interface ExportSource {
  /** One item, also for a runner who never changed a setting. */
  readonly settings: StoredList<StoredSettings>;
  readonly shoes: StoredList<StoredShoe>;
  readonly routes: StoredList<StoredRoute>;
  readonly stretches: StoredList<StoredStretch>;
  /** At most one item. */
  readonly plan: StoredList<ExportedPlan>;
  readonly runs: StoredList<StoredRun>;
  readonly workouts: StoredList<SavedWorkout>;
  readonly scheduledRuns: StoredList<StoredScheduledRun>;
  readonly trashedRuns: StoredList<TrashedRun>;
  readonly rows: ExportRows;
  readonly objects: ReadonlyArray<StoredRunObjects>;
}

/** The rows of a table that read, and the identifiers of the rows that do not. */
export interface StoredList<A> {
  readonly items: ReadonlyArray<A>;
  readonly unreadableIds: ReadonlyArray<string>;
}

/** The items that read, and the ones among them that lack a stored part. */
export interface StoredPartList<A> extends StoredList<A> {
  readonly incompleteIds: ReadonlyArray<string>;
}

/** The runs. A run is incomplete without one of its best powers or steps. */
export type StoredRunList = StoredPartList<StoredRun>;

interface UserStoreMigration {
  readonly version: number;
  readonly statements: ReadonlyArray<string>;
}

export const LATEST_SCHEMA_VERSION = 22;

/**
 * Forward-only SQLite migrations for each per-user store.
 * Version 1 creates `store_meta`, `workouts`, and `planned_runs`.
 * Version 2 adds the `family` column to `workouts` with a safe default for existing rows.
 * Version 3 adds `runs`, `run_best_powers`, `fitness_daily`, and `cp_history`.
 * Version 4 adds `run_step_results` for planned-versus-actual workout step execution.
 * Version 5 adds the nullable `family` column to `runs` for comparisons within one run family.
 * Version 6 adds `shoes`, `routes`, `stretches`, `stretch_attempts`, `user_settings`,
 * `best_efforts`, and editable metadata/efficiency columns on `runs`.
 * Version 7 adds non-destructive trim columns on `runs`, `training_plan`, and `account_deletion`.
 * Version 8 adds the nullable `weather_json` column to `runs` for the WeatherKit conditions at the start.
 * Version 9 adds the control points, the watch line, the elevation profile and the routing
 * preference of a drawn route to `routes`.
 * Version 10 replaces `workouts` and `planned_runs` with the saved workouts and `scheduled_runs`,
 * adds the tombstones of deleted scheduled runs and of deleted runs, adds the plan link, the time
 * zone and the local date to `runs`, and adds the time zone and the power zone boundaries to
 * `user_settings`.
 * Version 11 adds the stored race predictions, the critical power settings by day, the W' on
 * `cp_history`, and on `runs` the race choice of the runner and the load base. Each prediction starts
 * old, so the first read computes it. `completeMigration` in `store.ts` fills the values that need
 * code.
 * Version 12 adds the origin, the lock and the plan slot to `scheduled_runs`, and the revision and
 * the last generation to `training_plan`. Two runs never have the same slot. Each run of an older store is a run of the runner.
 * Version 13 adds `run_files`: the size, the hash and the owner of each file in the object store.
 * Version 14 adds the power source and the load basis to `runs`, and the choice of the power source to
 * `user_settings`. A run of an older store with a Stryd critical power is a run of a pod. Each other run
 * has an unknown source.
 * Version 15 adds the deleted scheduled runs that a restore can bring back, and the critical power
 * of the day to `runs`.
 * Version 16 adds the line and the source to `stretches`, the start to `stretch_attempts`, the ground
 * of each run, and the pairs of a run and a stretch that wait for the search for attempts. A stretch of
 * an older store has no line, because its attempts do not tell where in the run they are. A later
 * version of the search needs a migration that puts each pair in `stretch_matches` again.
 * Version 17 adds the lap mark to `run_step_results`. A step of an older store is a step of a plan.
 * Version 18 makes the climb of `routes` nullable. A route of an older store with a synthetic profile,
 * or with neither a profile nor a climb, has an unknown climb.
 * Version 19 adds the trash to `deleted_runs`. A run that an older store deleted stays deleted.
 * Version 20 adds the elevation profile and the archive time to `stretches`. Each stretch waits for its
 * source run again, because the search takes the profile from the samples of that run.
 * Version 21 puts each pair of a run and a stretch in `stretch_matches` again. An older search could
 * count a pass two times, leave out a lap, or fail, when the runner had a long rest near an end of the
 * stretch.
 * Version 22 indexes `cp_history` by `run_id` so critical power updates and joins find a run directly.
 */
export const USER_STORE_MIGRATIONS: ReadonlyArray<UserStoreMigration> = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS store_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value INTEGER NOT NULL
      ) STRICT`,
      `INSERT OR IGNORE INTO store_meta (key, value) VALUES ('schema_version', 0), ('change_seq', 0)`,
      `CREATE TABLE IF NOT EXISTS workouts (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS planned_runs (
        id TEXT PRIMARY KEY NOT NULL,
        workout_id TEXT NOT NULL REFERENCES workouts(id),
        scheduled_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
    ],
  },
  {
    version: 2,
    statements: [`ALTER TABLE workouts ADD COLUMN family TEXT NOT NULL DEFAULT 'easy'`],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY NOT NULL,
        source_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        duration_sec INTEGER NOT NULL,
        distance_m REAL NOT NULL,
        average_power_w REAL,
        max_power_w REAL,
        average_heart_rate_bpm REAL,
        max_heart_rate_bpm REAL,
        average_speed_mps REAL,
        average_cadence_spm REAL,
        elevation_gain_m REAL,
        stryd_cp_watts REAL,
        load REAL NOT NULL DEFAULT 0,
        signature_64 TEXT NOT NULL,
        sample_object_key TEXT NOT NULL,
        sample_sha256 TEXT NOT NULL,
        original_object_key TEXT NOT NULL,
        original_sha256 TEXT NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs (started_at DESC)`,
      `CREATE TABLE IF NOT EXISTS run_best_powers (
        run_id TEXT NOT NULL REFERENCES runs(id),
        duration_sec INTEGER NOT NULL,
        watts REAL NOT NULL,
        PRIMARY KEY (run_id, duration_sec)
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS fitness_daily (
        date TEXT PRIMARY KEY NOT NULL,
        load REAL NOT NULL,
        fitness REAL NOT NULL,
        fatigue REAL NOT NULL,
        form REAL NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS cp_history (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES runs(id),
        leveret_cp_watts REAL,
        stryd_cp_watts REAL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_cp_history_date ON cp_history (date ASC)`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS run_step_results (
        run_id TEXT NOT NULL REFERENCES runs(id),
        step_index INTEGER NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        started_at_sec INTEGER NOT NULL,
        ended_at_sec INTEGER NOT NULL,
        actual_duration_sec INTEGER NOT NULL,
        actual_distance_m REAL NOT NULL,
        average_power_w REAL,
        average_heart_rate_bpm REAL,
        average_speed_mps REAL,
        planned_duration_sec REAL,
        planned_distance_m REAL,
        planned_min_power_w REAL,
        planned_max_power_w REAL,
        in_target_pct REAL,
        PRIMARY KEY (run_id, step_index)
      ) STRICT`,
    ],
  },
  {
    version: 5,
    statements: [`ALTER TABLE runs ADD COLUMN family TEXT`],
  },
  {
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS shoes (
        id TEXT PRIMARY KEY NOT NULL,
        brand TEXT NOT NULL,
        model TEXT NOT NULL,
        custom_name TEXT,
        starting_km REAL NOT NULL DEFAULT 0,
        limit_km REAL,
        default_families TEXT NOT NULL DEFAULT '[]',
        retired_at INTEGER,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS routes (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        distance_m REAL NOT NULL,
        elevation_gain_m REAL NOT NULL,
        shape TEXT NOT NULL,
        surface_breakdown TEXT NOT NULL DEFAULT '[]',
        waytype_breakdown TEXT NOT NULL DEFAULT '[]',
        polyline TEXT NOT NULL DEFAULT '',
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS stretches (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        route_id TEXT,
        distance_m REAL NOT NULL,
        elevation_gain_m REAL NOT NULL,
        avg_grade_pct REAL NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS stretch_attempts (
        id TEXT PRIMARY KEY NOT NULL,
        stretch_id TEXT NOT NULL REFERENCES stretches(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        date TEXT NOT NULL,
        elapsed_seconds REAL NOT NULL,
        average_power_w REAL,
        average_heart_rate_bpm REAL,
        efficiency_w_per_bpm REAL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_stretch_attempts_stretch_id ON stretch_attempts (stretch_id)`,
      `CREATE TABLE IF NOT EXISTS user_settings (
        id INTEGER PRIMARY KEY NOT NULL,
        distance_unit TEXT NOT NULL DEFAULT 'km',
        power_display TEXT NOT NULL DEFAULT 'watts',
        temp_unit TEXT NOT NULL DEFAULT 'c',
        power_smoothing_sec INTEGER NOT NULL DEFAULT 3,
        auto_pause_easy INTEGER NOT NULL DEFAULT 1,
        cp_mode TEXT NOT NULL DEFAULT 'auto',
        manual_cp_watts REAL,
        change_seq INTEGER NOT NULL DEFAULT 0
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS best_efforts (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        distance_m INTEGER NOT NULL,
        elapsed_seconds REAL NOT NULL,
        date TEXT NOT NULL,
        avg_power REAL,
        avg_hr REAL,
        PRIMARY KEY (run_id, distance_m)
      ) STRICT`,
      `CREATE INDEX IF NOT EXISTS idx_best_efforts_distance ON best_efforts (distance_m, elapsed_seconds ASC)`,
      `ALTER TABLE runs ADD COLUMN title TEXT`,
      `ALTER TABLE runs ADD COLUMN shoe_id TEXT`,
      `ALTER TABLE runs ADD COLUMN effort INTEGER`,
      `ALTER TABLE runs ADD COLUMN note TEXT`,
      `ALTER TABLE runs ADD COLUMN surface TEXT`,
      `ALTER TABLE runs ADD COLUMN decoupling_pct REAL`,
      `ALTER TABLE runs ADD COLUMN efficiency_w_per_bpm REAL`,
    ],
  },
  {
    version: 7,
    statements: [
      `ALTER TABLE runs ADD COLUMN trim_start_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN trim_end_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN original_duration_sec INTEGER`,
      `ALTER TABLE runs ADD COLUMN original_summary_json TEXT`,
      `CREATE TABLE IF NOT EXISTS training_plan (
        id INTEGER PRIMARY KEY NOT NULL,
        goal_race TEXT,
        block_weeks TEXT NOT NULL DEFAULT '[]',
        adaptations TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS account_deletion (
        id INTEGER PRIMARY KEY NOT NULL,
        scheduled_for INTEGER,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
    ],
  },
  {
    version: 8,
    statements: [`ALTER TABLE runs ADD COLUMN weather_json TEXT`],
  },
  {
    version: 9,
    statements: [
      `ALTER TABLE routes ADD COLUMN control_points TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE routes ADD COLUMN watch_polyline TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE routes ADD COLUMN elevation_profile TEXT`,
      `ALTER TABLE routes ADD COLUMN preference TEXT`,
    ],
  },
  {
    version: 10,
    statements: [
      `DROP TABLE IF EXISTS planned_runs`,
      `DROP TABLE IF EXISTS workouts`,
      `CREATE TABLE workouts (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        family TEXT NOT NULL,
        document TEXT NOT NULL,
        template_id TEXT,
        auto_name INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        source_json TEXT NOT NULL,
        workout_id TEXT,
        workout_revision INTEGER,
        workout_json TEXT NOT NULL,
        route_id TEXT,
        status TEXT NOT NULL DEFAULT 'planned',
        run_id TEXT,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE deleted_scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        deleted_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE deleted_runs (
        id TEXT PRIMARY KEY NOT NULL,
        original_sha256 TEXT NOT NULL,
        original_object_key TEXT NOT NULL,
        sample_object_key TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_scheduled_runs_date ON scheduled_runs (date)`,
      `CREATE INDEX idx_scheduled_runs_workout ON scheduled_runs (workout_id)`,
      `CREATE UNIQUE INDEX idx_scheduled_runs_run ON scheduled_runs (run_id) WHERE run_id IS NOT NULL`,
      `ALTER TABLE runs ADD COLUMN scheduled_run_id TEXT`,
      `ALTER TABLE runs ADD COLUMN time_zone TEXT`,
      `ALTER TABLE runs ADD COLUMN local_date TEXT`,
      `CREATE INDEX idx_runs_local_date ON runs (local_date)`,
      `ALTER TABLE user_settings ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'`,
      `ALTER TABLE user_settings ADD COLUMN zone_boundaries_pct TEXT NOT NULL DEFAULT '[75,85,93,100]'`,
    ],
  },
  {
    version: 11,
    statements: [
      `ALTER TABLE cp_history ADD COLUMN w_prime_joules REAL`,
      `ALTER TABLE runs ADD COLUMN race_choice TEXT`,
      `ALTER TABLE runs ADD COLUMN load_base REAL`,
      `CREATE TABLE predictions (
        date TEXT NOT NULL,
        distance_m REAL NOT NULL,
        run_id TEXT,
        started_at INTEGER NOT NULL,
        seconds REAL NOT NULL,
        low_seconds REAL NOT NULL,
        high_seconds REAL NOT NULL,
        power_watts REAL NOT NULL,
        cp_watts REAL NOT NULL,
        cp_source TEXT NOT NULL,
        range_source TEXT NOT NULL,
        riegel_seconds REAL,
        daniels_seconds REAL,
        model_version TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_predictions_distance_date ON predictions (distance_m, date)`,
      // A row without a run is the state at the start of a day.
      `CREATE UNIQUE INDEX idx_predictions_run ON predictions (run_id, distance_m)
       WHERE run_id IS NOT NULL`,
      `CREATE UNIQUE INDEX idx_predictions_state ON predictions (date, distance_m)
       WHERE run_id IS NULL`,
      `CREATE TABLE race_predictions (
        run_id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        distance_m REAL NOT NULL,
        actual_seconds REAL NOT NULL,
        seconds REAL NOT NULL,
        low_seconds REAL NOT NULL,
        high_seconds REAL NOT NULL,
        power_watts REAL NOT NULL,
        cp_watts REAL NOT NULL,
        cp_source TEXT NOT NULL,
        range_source TEXT NOT NULL,
        riegel_seconds REAL,
        daniels_seconds REAL,
        model_version TEXT NOT NULL
      ) STRICT`,
      `CREATE TABLE cp_settings (
        date TEXT PRIMARY KEY NOT NULL,
        cp_mode TEXT NOT NULL,
        manual_cp_watts REAL
      ) STRICT`,
      `CREATE TABLE prediction_state (
        id INTEGER PRIMARY KEY NOT NULL,
        stale_from TEXT,
        model_version TEXT,
        computed_at INTEGER NOT NULL DEFAULT 0,
        cp_watts REAL,
        cp_source TEXT,
        refusal TEXT
      ) STRICT`,
      `INSERT INTO prediction_state (id, stale_from) VALUES (1, '0001-01-01')`,
    ],
  },
  {
    version: 12,
    statements: [
      `ALTER TABLE scheduled_runs ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'`,
      `ALTER TABLE scheduled_runs ADD COLUMN locked INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE scheduled_runs ADD COLUMN plan_slot TEXT`,
      `CREATE UNIQUE INDEX scheduled_runs_plan_slot ON scheduled_runs(plan_slot)
        WHERE plan_slot IS NOT NULL`,
      `ALTER TABLE training_plan ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE training_plan ADD COLUMN generation TEXT`,
    ],
  },
  {
    version: 13,
    statements: [
      `CREATE TABLE run_files (
        key TEXT PRIMARY KEY NOT NULL,
        bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'kept', 'dropped')),
        delete_after INTEGER,
        CHECK ((state = 'kept') = (delete_after IS NULL))
      ) STRICT`,
      `CREATE INDEX idx_run_files_delete_after ON run_files (delete_after)
        WHERE delete_after IS NOT NULL`,
    ],
  },
  {
    version: 14,
    statements: [
      `ALTER TABLE runs ADD COLUMN power_source TEXT NOT NULL DEFAULT 'unknown'`,
      `ALTER TABLE runs ADD COLUMN load_basis TEXT`,
      `ALTER TABLE user_settings ADD COLUMN power_source_mode TEXT NOT NULL DEFAULT 'auto'`,
      `ALTER TABLE user_settings ADD COLUMN manual_cp_source TEXT`,
      `ALTER TABLE cp_settings ADD COLUMN manual_cp_source TEXT`,
      // Only a Stryd pod gives a run this value, and the store holds no other sign of the source.
      `UPDATE runs SET power_source = 'pod' WHERE stryd_cp_watts IS NOT NULL`,
    ],
  },
  {
    version: 15,
    statements: [
      // `day_run_ids` names the other scheduled runs of the day at the moment of the delete.
      `CREATE TABLE removed_scheduled_runs (
        id TEXT PRIMARY KEY NOT NULL,
        date TEXT NOT NULL,
        source_json TEXT NOT NULL,
        workout_id TEXT,
        workout_revision INTEGER,
        workout_json TEXT NOT NULL,
        route_id TEXT,
        status TEXT NOT NULL,
        run_id TEXT,
        origin TEXT NOT NULL,
        locked INTEGER NOT NULL,
        plan_slot TEXT,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL,
        removed_at INTEGER NOT NULL,
        day_run_ids TEXT NOT NULL
      ) STRICT`,
      `CREATE INDEX idx_removed_scheduled_runs_time ON removed_scheduled_runs (removed_at)`,
      `ALTER TABLE runs ADD COLUMN cp_watts REAL`,
    ],
  },
  {
    version: 16,
    statements: [
      // The ends of the line are also columns, because the search for candidates compares them.
      `ALTER TABLE stretches ADD COLUMN line TEXT`,
      `ALTER TABLE stretches ADD COLUMN start_lat REAL`,
      `ALTER TABLE stretches ADD COLUMN start_lon REAL`,
      `ALTER TABLE stretches ADD COLUMN end_lat REAL`,
      `ALTER TABLE stretches ADD COLUMN end_lon REAL`,
      `ALTER TABLE stretches ADD COLUMN source_run_id TEXT`,
      `ALTER TABLE stretches ADD COLUMN source_start_sec REAL`,
      `ALTER TABLE stretches ADD COLUMN source_end_sec REAL`,
      `ALTER TABLE stretch_attempts ADD COLUMN start_sec REAL`,
      `CREATE INDEX idx_stretch_attempts_run_id ON stretch_attempts (run_id)`,
      // Four empty columns stand for a run without GPS. A run without a row is not known yet.
      `CREATE TABLE run_boxes (
        run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        min_lat REAL,
        min_lon REAL,
        max_lat REAL,
        max_lon REAL
      ) STRICT`,
      `CREATE TABLE stretch_matches (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        stretch_id TEXT NOT NULL REFERENCES stretches(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK (state IN ('pending', 'unreadable')),
        tries INTEGER NOT NULL,
        PRIMARY KEY (run_id, stretch_id)
      ) STRICT`,
      `CREATE INDEX idx_stretch_matches_stretch_id ON stretch_matches (stretch_id)`,
    ],
  },
  {
    version: 17,
    statements: [`ALTER TABLE run_step_results ADD COLUMN is_lap INTEGER NOT NULL DEFAULT 0`],
  },
  {
    version: 18,
    statements: [
      // A new column takes the values, because SQLite cannot drop NOT NULL from a column.
      `ALTER TABLE routes ADD COLUMN climb_m REAL`,
      `UPDATE routes SET climb_m = elevation_gain_m
        WHERE CASE
          WHEN elevation_profile IS NULL THEN elevation_gain_m > 0
          ELSE elevation_profile NOT LIKE '%"source":"synthetic"%'
        END`,
      `ALTER TABLE routes DROP COLUMN elevation_gain_m`,
      `ALTER TABLE routes RENAME COLUMN climb_m TO elevation_gain_m`,
    ],
  },
  {
    version: 19,
    statements: [
      // A run in the trash has each value, except a revision without a scheduled run. A run that is gone for good has none.
      `ALTER TABLE deleted_runs ADD COLUMN purge_after INTEGER`,
      `ALTER TABLE deleted_runs ADD COLUMN rows_json TEXT`,
      // The scheduled run and the duplicates as the delete left them, so a restore sees a later change.
      `ALTER TABLE deleted_runs ADD COLUMN scheduled_revision INTEGER`,
      `ALTER TABLE deleted_runs ADD COLUMN duplicate_ids_json TEXT`,
      `CREATE INDEX idx_deleted_runs_purge_after ON deleted_runs (purge_after)
        WHERE purge_after IS NOT NULL`,
    ],
  },
  {
    version: 20,
    statements: [
      `ALTER TABLE stretches ADD COLUMN elevation_profile TEXT`,
      `ALTER TABLE stretches ADD COLUMN archived_at INTEGER`,
      `INSERT INTO stretch_matches (run_id, stretch_id, state, tries)
        SELECT r.id, s.id, 'pending', 0
        FROM stretches s JOIN runs r ON r.id = s.source_run_id
        WHERE true
        ON CONFLICT (run_id, stretch_id) DO UPDATE SET state = 'pending', tries = 0`,
    ],
  },
  {
    version: 21,
    statements: [
      // A run whose known ground is outside a stretch gets no pair, as in `stretchQueue.ts`.
      `INSERT INTO stretch_matches (run_id, stretch_id, state, tries)
        SELECT r.id, s.id, 'pending', 0
        FROM stretches s CROSS JOIN runs r LEFT JOIN run_boxes b ON b.run_id = r.id
        WHERE s.source_run_id = r.id OR (
          s.line IS NOT NULL AND (
            b.run_id IS NULL OR (
              s.start_lat BETWEEN b.min_lat AND b.max_lat
              AND s.start_lon BETWEEN b.min_lon AND b.max_lon
              AND s.end_lat BETWEEN b.min_lat AND b.max_lat
              AND s.end_lon BETWEEN b.min_lon AND b.max_lon
            )
          )
        )
        ON CONFLICT (run_id, stretch_id) DO UPDATE SET state = 'pending', tries = 0`,
    ],
  },
  {
    version: 22,
    statements: [`CREATE INDEX IF NOT EXISTS idx_cp_history_run ON cp_history (run_id)`],
  },
];

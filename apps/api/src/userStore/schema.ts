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

export { LATEST_SCHEMA_VERSION, USER_STORE_MIGRATIONS } from "./migrations.ts";

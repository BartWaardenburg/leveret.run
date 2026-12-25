/** RPC interface exposed by one per-user SQLite Durable Object. */
import type { PlanRefusedError } from "@leveret/contract/Errors";
import type { GeneratePlanResponse, TodaySuggestionDocument } from "@leveret/contract/Generation";
import type { RunDeleteEffect, RunTrashItem, RunWeather } from "@leveret/contract/Runs";
import type { ScheduledRunOperation, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { PutWorkoutRequest, SavedWorkout } from "@leveret/contract/Workouts";
import type * as Effect from "effect/Effect";
import type { ComparisonSource } from "./comparison.ts";
import type { UploadFile } from "./runFiles.ts";
import type { StoredRunObjects } from "./runObjects.ts";
import type {
  ApplyScheduledRunsResult,
  DateRange,
  DeletedRunIdError,
  DeleteEntityResult,
  ExportSource,
  MigrateResult,
  PlanContext,
  PlanWriteError,
  PredictionSource,
  PreparedSource,
  PurgedRuns,
  PutWorkoutResult,
  RecordRunInput,
  RecordRunResult,
  RecordWatchRecordingResult,
  RunDocumentSource,
  StaleZoneFillError,
  StoredAccountDeletionChange,
  StoredAccountDeletionState,
  StoredCreateRouteInput,
  StoredCreateShoeInput,
  StoredCreateStretchInput,
  StoredFitnessReport,
  StoredList,
  StoredPartList,
  StoredPlan,
  StoredPutPlanInput,
  StoredRecordsReport,
  StoredRoute,
  StoredRun,
  StoredRunList,
  StoredRunMetricsUpdate,
  StoredRunPatch,
  StoredSettings,
  StoredShoe,
  StoredStretch,
  StoredUpdateRouteInput,
  StoredUpdateSettingsInput,
  StoredUpdateShoeInput,
  StoredUpdateStretchInput,
  StretchMeasurement,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSnapshot,
} from "./schema.ts";
import type { ZoneFill, ZoneFillPlan } from "./zoneFill.ts";

/** RPC interface exposed by one per-user SQLite Durable Object. */
export interface UserStoreShape<R> {
  readonly migrate: (
    targetVersion?: number,
  ) => Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError, R>;
  readonly snapshot: (
    targetVersion?: number,
  ) => Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, R>;
  readonly getImportRunId: (
    baseId: string,
  ) => Effect.Effect<string, UserStoreError | UserStoreMigrationError, R>;
  readonly openUpload: (
    files: ReadonlyArray<UploadFile>,
  ) => Effect.Effect<ReadonlyArray<string>, UserStoreError | UserStoreMigrationError, R>;
  readonly releaseUpload: (
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, UserStoreError | UserStoreMigrationError, R>;
  readonly forgetFiles: (
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<void, UserStoreError | UserStoreMigrationError, R>;
  readonly recordRun: (
    input: RecordRunInput,
  ) => Effect.Effect<
    RecordRunResult,
    DeletedRunIdError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly recordWatchRecording: (
    input: RecordRunInput,
  ) => Effect.Effect<RecordWatchRecordingResult, UserStoreError | UserStoreMigrationError, R>;
  readonly listRuns: () => Effect.Effect<
    StoredRunList,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getRun: (
    runId: string,
  ) => Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, R>;
  readonly getRecordingHash: (
    runId: string,
  ) => Effect.Effect<string | null, UserStoreError | UserStoreMigrationError, R>;
  readonly getRunDocument: (
    runId: string,
    nowMs: number,
  ) => Effect.Effect<RunDocumentSource | null, UserStoreError | UserStoreMigrationError, R>;
  readonly getRunComparison: (
    runId: string,
  ) => Effect.Effect<ComparisonSource | null, UserStoreError | UserStoreMigrationError, R>;
  readonly listRunObjects: () => Effect.Effect<
    ReadonlyArray<StoredRunObjects>,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getExportSource: () => Effect.Effect<
    ExportSource,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly updateRun: (
    runId: string,
    patch: StoredRunPatch,
  ) => Effect.Effect<
    StoredRun | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly trashRun: (
    runId: string,
    baseChangeSeq: number | null,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getDeleteEffect: (
    runId: string,
    nowMs: number,
  ) => Effect.Effect<RunDeleteEffect | null, UserStoreError | UserStoreMigrationError, R>;
  readonly getRunTrash: () => Effect.Effect<
    StoredList<RunTrashItem>,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly restoreDeletedRun: (
    runId: string,
    baseChangeSeq: number,
  ) => Effect.Effect<
    StoredRun | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly dropExpiredRuns: (
    nowMs: number,
  ) => Effect.Effect<PurgedRuns, UserStoreError | UserStoreMigrationError, R>;
  readonly getFitnessReport: () => Effect.Effect<
    StoredFitnessReport,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getPrediction: (
    nowMs: number,
  ) => Effect.Effect<PredictionSource, UserStoreError | UserStoreMigrationError, R>;
  readonly getRecords: (
    nowMs: number,
  ) => Effect.Effect<StoredRecordsReport, UserStoreError | UserStoreMigrationError, R>;
  readonly listShoes: () => Effect.Effect<
    StoredList<StoredShoe>,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly createShoe: (
    id: string,
    input: StoredCreateShoeInput,
  ) => Effect.Effect<StoredShoe, PlanWriteError | UserStoreError | UserStoreMigrationError, R>;
  readonly updateShoe: (
    shoeId: string,
    patch: StoredUpdateShoeInput,
  ) => Effect.Effect<StoredShoe | null, UserStoreError | UserStoreMigrationError, R>;
  readonly listRoutes: () => Effect.Effect<
    StoredList<StoredRoute>,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly createRoute: (
    id: string,
    input: StoredCreateRouteInput,
  ) => Effect.Effect<StoredRoute, PlanWriteError | UserStoreError | UserStoreMigrationError, R>;
  readonly updateRoute: (
    routeId: string,
    input: StoredUpdateRouteInput,
  ) => Effect.Effect<
    StoredRoute | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly deleteRoute: (
    routeId: string,
  ) => Effect.Effect<DeleteEntityResult | null, UserStoreError | UserStoreMigrationError, R>;
  readonly listStretches: () => Effect.Effect<
    StoredPartList<StoredStretch>,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly createStretch: (
    id: string,
    input: StoredCreateStretchInput,
    measured: StretchMeasurement | null,
  ) => Effect.Effect<StoredStretch, PlanWriteError | UserStoreError | UserStoreMigrationError, R>;
  readonly updateStretch: (
    stretchId: string,
    input: StoredUpdateStretchInput,
  ) => Effect.Effect<
    StoredStretch | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly deleteStretch: (
    stretchId: string,
    baseChangeSeq: number | undefined,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getSettings: () => Effect.Effect<
    StoredSettings,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly listZoneFillRuns: (
    timeZone: string,
  ) => Effect.Effect<ZoneFillPlan, UserStoreError | UserStoreMigrationError, R>;
  readonly updateSettings: (
    patch: StoredUpdateSettingsInput,
    fill: ZoneFill | null,
  ) => Effect.Effect<
    StoredSettings,
    PlanWriteError | StaleZoneFillError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly updateRunMetrics: (
    runId: string,
    update: StoredRunMetricsUpdate,
    baseChangeSeq: number | null,
    nowMs: number,
  ) => Effect.Effect<
    RunDocumentSource | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getPlan: () => Effect.Effect<
    StoredPlan | null,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly putPlan: (
    input: StoredPutPlanInput,
    nowMs: number,
  ) => Effect.Effect<StoredPlan, PlanWriteError | UserStoreError | UserStoreMigrationError, R>;
  readonly generatePlan: (
    applyToken: string | null,
    nowMs: number,
  ) => Effect.Effect<
    GeneratePlanResponse,
    PlanRefusedError | PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly suggestForDay: (
    date: string | null,
    nowMs: number,
  ) => Effect.Effect<TodaySuggestionDocument | null, UserStoreError | UserStoreMigrationError, R>;
  readonly getAccountDeletion: () => Effect.Effect<
    StoredAccountDeletionState,
    UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly setAccountDeletion: (
    scheduledForMs: number | null,
    nowMs: number,
  ) => Effect.Effect<StoredAccountDeletionChange, UserStoreError | UserStoreMigrationError, R>;
  readonly setRunWeather: (
    runId: string,
    weather: RunWeather,
  ) => Effect.Effect<boolean, UserStoreError | UserStoreMigrationError, R>;
  readonly listWorkouts: (
    includeDeleted: boolean,
  ) => Effect.Effect<StoredList<SavedWorkout>, UserStoreError | UserStoreMigrationError, R>;
  readonly putWorkout: (
    workoutId: string,
    request: PutWorkoutRequest,
    nowMs: number,
  ) => Effect.Effect<
    PutWorkoutResult,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly deleteWorkout: (
    workoutId: string,
    baseRevision: number,
    nowMs: number,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly listScheduledRuns: (
    range: DateRange | null,
  ) => Effect.Effect<StoredList<StoredScheduledRun>, UserStoreError | UserStoreMigrationError, R>;
  readonly applyScheduledRuns: (
    operations: ReadonlyArray<ScheduledRunOperation>,
    nowMs: number,
  ) => Effect.Effect<
    ApplyScheduledRunsResult,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    R
  >;
  readonly getPlanContext: (
    nowMs: number,
  ) => Effect.Effect<PlanContext, UserStoreError | UserStoreMigrationError, R>;
  readonly getPreparedSource: (
    nowMs: number,
  ) => Effect.Effect<PreparedSource, UserStoreError | UserStoreMigrationError, R>;
  /** Closes the store for good when its deletion is due. See `closeDueUserStore`. */
  readonly closeWhenDue: (
    nowMs: number,
  ) => Effect.Effect<number | null, UserStoreError | UserStoreMigrationError, R>;
  readonly purgeData: () => Effect.Effect<{ readonly runs: number }, UserStoreError, R>;
  /** Searches the next runs for attempts, purges the trash, and sets the next alarm. */
  readonly alarm: () => Effect.Effect<void, never, R>;
}

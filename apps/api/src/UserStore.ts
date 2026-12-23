import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { PlanRefusedError } from "@leveret/contract/Errors";
import type { GeneratePlanResponse, TodaySuggestionDocument } from "@leveret/contract/Generation";
import type { RunWeather } from "@leveret/contract/Runs";
import type { ScheduledRunOperation, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { PutWorkoutRequest, SavedWorkout } from "@leveret/contract/Workouts";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Effect from "effect/Effect";
import { getExportSource, getRunDocument, updateRunMetrics } from "./userStore/documents.ts";
import {
  createRoute,
  createShoe,
  createStretch,
  deleteRoute,
  getAccountDeletion,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  listStretches,
  setAccountDeletion,
  updateSettings,
  updateShoe,
} from "./userStore/entities.ts";
import { generatePlan, suggestForDay } from "./userStore/generation.ts";
import { getPlan, putPlan } from "./userStore/plan.ts";
import { getPrediction } from "./userStore/predictions.ts";
import {
  applyScheduledRuns,
  getPlanContext,
  getPreparedSource,
  listScheduledRuns,
} from "./userStore/scheduledRuns.ts";
import {
  type ApplyScheduledRunsResult,
  type DateRange,
  type DeleteEntityResult,
  type ExportSource,
  type MigrateResult,
  type PlanContext,
  PlanWriteError,
  type PredictionSource,
  type PreparedSource,
  type PutWorkoutResult,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  type RunDocumentSource,
  DeletedRunIdError,
  type DeletedRun,
  type SqlParam,
  StaleZoneFillError,
  type StoredAccountDeletionState,
  type StoredCreateRouteInput,
  type StoredCreateShoeInput,
  type StoredCreateStretchInput,
  type StoredFitnessReport,
  type StoredList,
  type StoredPartList,
  type StoredPlan,
  type StoredPutPlanInput,
  type StoredRecordsReport,
  type StoredRoute,
  type StoredRun,
  type StoredRunList,
  type StoredRunMetricsUpdate,
  type StoredRunPatch,
  type StoredSettings,
  type StoredShoe,
  type StoredStretch,
  type StoredUpdateSettingsInput,
  type StoredUpdateShoeInput,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
} from "./userStore/schema.ts";
import {
  deleteRun,
  getFitnessReport,
  getImportRunId,
  getRecordingHash,
  getRun,
  listRuns,
  migrateStore,
  purgeUserStoreData,
  readSnapshot,
  setRunWeather,
  updateRun,
} from "./userStore/store.ts";
import { closeUserStore, refuseWhenClosed } from "./userStore/closed.ts";
import {
  commitRun,
  commitWatchRecording,
  forgetFiles,
  openUpload,
  releaseUpload,
  type UploadFile,
} from "./userStore/runFiles.ts";
import { listRunObjects, type StoredRunObjects } from "./userStore/runObjects.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "./userStore/workouts.ts";
import { listZoneFillRuns, type ZoneFill, type ZoneFillPlan } from "./userStore/zoneFill.ts";

/** RPC interface exposed by one per-user SQLite Durable Object. */
interface UserStoreShape {
  readonly migrate: (
    targetVersion?: number,
  ) => Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly snapshot: (
    targetVersion?: number,
  ) => Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getImportRunId: (
    baseId: string,
  ) => Effect.Effect<string, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly openUpload: (
    files: ReadonlyArray<UploadFile>,
  ) => Effect.Effect<
    ReadonlyArray<string>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly releaseUpload: (
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyArray<string>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly forgetFiles: (
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<void, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly recordRun: (
    input: RecordRunInput,
  ) => Effect.Effect<
    RecordRunResult,
    DeletedRunIdError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly recordWatchRecording: (
    input: RecordRunInput,
  ) => Effect.Effect<
    RecordWatchRecordingResult,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listRuns: () => Effect.Effect<
    StoredRunList,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getRun: (
    runId: string,
  ) => Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getRecordingHash: (
    runId: string,
  ) => Effect.Effect<string | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getRunDocument: (
    runId: string,
    nowMs: number,
  ) => Effect.Effect<
    RunDocumentSource | null,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listRunObjects: () => Effect.Effect<
    ReadonlyArray<StoredRunObjects>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getExportSource: () => Effect.Effect<
    ExportSource,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly updateRun: (
    runId: string,
    patch: StoredRunPatch,
  ) => Effect.Effect<
    StoredRun | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly deleteRun: (
    runId: string,
  ) => Effect.Effect<DeletedRun | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getFitnessReport: () => Effect.Effect<
    StoredFitnessReport,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getPrediction: (
    nowMs: number,
  ) => Effect.Effect<PredictionSource, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getRecords: (
    nowMs: number,
  ) => Effect.Effect<StoredRecordsReport, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly listShoes: () => Effect.Effect<
    StoredList<StoredShoe>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly createShoe: (
    id: string,
    input: StoredCreateShoeInput,
  ) => Effect.Effect<
    StoredShoe,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly updateShoe: (
    shoeId: string,
    patch: StoredUpdateShoeInput,
  ) => Effect.Effect<StoredShoe | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly listRoutes: () => Effect.Effect<
    StoredList<StoredRoute>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly createRoute: (
    id: string,
    input: StoredCreateRouteInput,
  ) => Effect.Effect<
    StoredRoute,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly deleteRoute: (
    routeId: string,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listStretches: () => Effect.Effect<
    StoredPartList<StoredStretch>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly createStretch: (
    id: string,
    input: StoredCreateStretchInput,
  ) => Effect.Effect<
    StoredStretch,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getSettings: () => Effect.Effect<
    StoredSettings,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listZoneFillRuns: (
    timeZone: string,
  ) => Effect.Effect<ZoneFillPlan, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly updateSettings: (
    patch: StoredUpdateSettingsInput,
    fill: ZoneFill | null,
  ) => Effect.Effect<
    StoredSettings,
    PlanWriteError | StaleZoneFillError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly updateRunMetrics: (
    runId: string,
    update: StoredRunMetricsUpdate,
    baseChangeSeq: number | null,
    nowMs: number,
  ) => Effect.Effect<
    RunDocumentSource | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getPlan: () => Effect.Effect<
    StoredPlan | null,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly putPlan: (
    input: StoredPutPlanInput,
    nowMs: number,
  ) => Effect.Effect<
    StoredPlan,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly generatePlan: (
    applyToken: string | null,
    nowMs: number,
  ) => Effect.Effect<
    GeneratePlanResponse,
    PlanRefusedError | PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly suggestForDay: (
    date: string | null,
    nowMs: number,
  ) => Effect.Effect<
    TodaySuggestionDocument | null,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getAccountDeletion: () => Effect.Effect<
    StoredAccountDeletionState,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly setAccountDeletion: (
    scheduledForMs: number | null,
    nowMs: number,
  ) => Effect.Effect<
    StoredAccountDeletionState,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly setRunWeather: (
    runId: string,
    weather: RunWeather,
  ) => Effect.Effect<boolean, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly listWorkouts: (
    includeDeleted: boolean,
  ) => Effect.Effect<
    StoredList<SavedWorkout>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly putWorkout: (
    workoutId: string,
    request: PutWorkoutRequest,
    nowMs: number,
  ) => Effect.Effect<
    PutWorkoutResult,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly deleteWorkout: (
    workoutId: string,
    baseRevision: number,
    nowMs: number,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listScheduledRuns: (
    range: DateRange | null,
  ) => Effect.Effect<
    StoredList<StoredScheduledRun>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly applyScheduledRuns: (
    operations: ReadonlyArray<ScheduledRunOperation>,
    nowMs: number,
  ) => Effect.Effect<
    ApplyScheduledRunsResult,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getPlanContext: (
    nowMs: number,
  ) => Effect.Effect<PlanContext, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getPreparedSource: (
    nowMs: number,
  ) => Effect.Effect<PreparedSource, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  /** Closes the store for good, and gives the time of the first close. */
  readonly close: (nowMs: number) => Effect.Effect<number, UserStoreError, RuntimeContext>;
  readonly purgeData: () => Effect.Effect<
    { readonly runs: number },
    UserStoreError,
    RuntimeContext
  >;
}

/**
 * Per-user Durable Object backed by SQLite (default storage mode in Alchemy).
 * Each user owns one object keyed by `user_id`, so writes serialize per user
 * and schema migrations upgrade each store on its next access.
 */
export class UserStore extends Cloudflare.DurableObject<UserStore, UserStoreShape>()("UserStore", {
  errors: [
    DeletedRunIdError,
    PlanRefusedError,
    PlanWriteError,
    StaleZoneFillError,
    UserStoreError,
    UserStoreMigrationError,
  ],
}) {}

type DurableStorage = Effect.Success<typeof Cloudflare.DurableObjectState>["storage"];

const durableSqlOf = (storage: DurableStorage): UserStoreSql<RuntimeContext> => ({
  exec: (query: string, params?: ReadonlyArray<SqlParam>) =>
    Effect.flatMap(storage.sql.exec<Record<string, SqlParam>>(query, ...(params ?? [])), (cursor) =>
      cursor.toArray(),
    ).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(
          new UserStoreError({
            operation: "sql.exec",
            message: String(defect),
          }),
        ),
      ),
    ),
  transaction: (effect) =>
    storage.transaction(effect).pipe(
      Effect.mapError((error) =>
        error instanceof DurableObjectStorageError
          ? new UserStoreError({
              operation: "storage.transaction",
              message: error.message,
            })
          : error,
      ),
    ),
});

export const UserStoreLive = UserStore.make(
  Effect.succeed(
    Effect.map(Cloudflare.DurableObjectState, (state): UserStoreShape => {
      const store = durableSqlOf(state.storage);
      const sql = refuseWhenClosed(store);
      return {
        migrate: (targetVersion) => migrateStore(sql, targetVersion),
        snapshot: (targetVersion) => readSnapshot(sql, targetVersion),
        getImportRunId: (baseId) => getImportRunId(sql, baseId),
        openUpload: (files) => openUpload(sql, files),
        releaseUpload: (keys) => releaseUpload(store, keys),
        forgetFiles: (keys) => forgetFiles(sql, keys),
        recordRun: (input) => commitRun(sql, input),
        recordWatchRecording: (input) => commitWatchRecording(sql, input),
        listRuns: () => listRuns(sql),
        getRun: (runId) => getRun(sql, runId),
        updateRun: (runId, patch) => updateRun(sql, runId, patch),
        deleteRun: (runId) => deleteRun(sql, runId),
        getFitnessReport: () => getFitnessReport(sql),
        getPrediction: (nowMs) => getPrediction(sql, nowMs),
        getRecords: (nowMs) => getRecords(sql, nowMs),
        listShoes: () => listShoes(sql),
        createShoe: (id, input) => createShoe(sql, id, input),
        updateShoe: (shoeId, patch) => updateShoe(sql, shoeId, patch),
        listRoutes: () => listRoutes(sql),
        createRoute: (id, input) => createRoute(sql, id, input),
        deleteRoute: (routeId) => deleteRoute(sql, routeId),
        listStretches: () => listStretches(sql),
        createStretch: (id, input) => createStretch(sql, id, input),
        getSettings: () => getSettings(sql),
        listZoneFillRuns: (timeZone) => listZoneFillRuns(sql, timeZone),
        updateSettings: (patch, fill) => updateSettings(sql, patch, fill),
        updateRunMetrics: (runId, update, baseChangeSeq, nowMs) =>
          updateRunMetrics(sql, runId, update, baseChangeSeq, nowMs),
        getRecordingHash: (runId) => getRecordingHash(sql, runId),
        getRunDocument: (runId, nowMs) => getRunDocument(sql, runId, nowMs),
        listRunObjects: () => listRunObjects(sql),
        getExportSource: () => getExportSource(sql),
        getPlan: () => getPlan(sql),
        putPlan: (input, nowMs) => putPlan(sql, input, nowMs),
        generatePlan: (applyToken, nowMs) => generatePlan(sql, applyToken, nowMs),
        suggestForDay: (date, nowMs) => suggestForDay(sql, date, nowMs),
        getAccountDeletion: () => getAccountDeletion(sql),
        setAccountDeletion: (scheduledForMs, nowMs) =>
          setAccountDeletion(sql, scheduledForMs, nowMs),
        setRunWeather: (runId, weather) => setRunWeather(sql, runId, weather),
        listWorkouts: (includeDeleted) => listWorkouts(sql, includeDeleted),
        putWorkout: (workoutId, request, nowMs) => putWorkout(sql, workoutId, request, nowMs),
        deleteWorkout: (workoutId, baseRevision, nowMs) =>
          deleteWorkout(sql, workoutId, baseRevision, nowMs),
        listScheduledRuns: (range) => listScheduledRuns(sql, range),
        applyScheduledRuns: (operations, nowMs) => applyScheduledRuns(sql, operations, nowMs),
        getPlanContext: (nowMs) => getPlanContext(sql, nowMs),
        getPreparedSource: (nowMs) => getPreparedSource(sql, nowMs),
        close: (nowMs) => closeUserStore(store, nowMs),
        purgeData: () => purgeUserStoreData(store),
      };
    }),
  ),
);

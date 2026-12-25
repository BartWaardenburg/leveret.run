import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { PlanRefusedError } from "@leveret/contract/Errors";
import type { GeneratePlanResponse, TodaySuggestionDocument } from "@leveret/contract/Generation";
import type { RunDeleteEffect, RunTrashItem, RunWeather } from "@leveret/contract/Runs";
import type { ScheduledRunOperation, StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { PutWorkoutRequest, SavedWorkout } from "@leveret/contract/Workouts";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { type ComparisonSource, getRunComparison } from "./userStore/comparison.ts";
import { getExportSource, getRunDocument, updateRunMetrics } from "./userStore/documents.ts";
import {
  closeDueUserStore,
  createRoute,
  createShoe,
  deleteRoute,
  getAccountDeletion,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  setAccountDeletion,
  updateSettings,
  updateRoute,
  updateShoe,
} from "./userStore/entities.ts";
import {
  createStretch,
  deleteStretch,
  listStretches,
  updateStretch,
} from "./userStore/stretches.ts";
import { runAlarm, type StoreAlarm, withAlarm } from "./userStore/storeAlarm.ts";
import {
  dropExpiredRuns,
  getDeleteEffect,
  getRunTrash,
  restoreDeletedRun,
  trashRun,
} from "./userStore/trash.ts";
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
  type PurgedRuns,
  type PutWorkoutResult,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  type RunDocumentSource,
  DeletedRunIdError,
  type SqlParam,
  StaleZoneFillError,
  type StoredAccountDeletionChange,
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
  type StoredUpdateRouteInput,
  type StoredUpdateSettingsInput,
  type StoredUpdateShoeInput,
  type StoredUpdateStretchInput,
  type StretchMeasurement,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
} from "./userStore/schema.ts";
import {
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
import { isStoreClosed, refuseWhenClosed } from "./userStore/closed.ts";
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
  readonly getRunComparison: (
    runId: string,
  ) => Effect.Effect<
    ComparisonSource | null,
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
  readonly trashRun: (
    runId: string,
    baseChangeSeq: number | null,
  ) => Effect.Effect<
    DeleteEntityResult | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getDeleteEffect: (
    runId: string,
    nowMs: number,
  ) => Effect.Effect<
    RunDeleteEffect | null,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getRunTrash: () => Effect.Effect<
    StoredList<RunTrashItem>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly restoreDeletedRun: (
    runId: string,
    baseChangeSeq: number,
  ) => Effect.Effect<
    StoredRun | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly dropExpiredRuns: (
    nowMs: number,
  ) => Effect.Effect<PurgedRuns, UserStoreError | UserStoreMigrationError, RuntimeContext>;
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
  readonly updateRoute: (
    routeId: string,
    input: StoredUpdateRouteInput,
  ) => Effect.Effect<
    StoredRoute | null,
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
    measured: StretchMeasurement | null,
  ) => Effect.Effect<
    StoredStretch,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly updateStretch: (
    stretchId: string,
    input: StoredUpdateStretchInput,
  ) => Effect.Effect<
    StoredStretch | null,
    PlanWriteError | UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly deleteStretch: (
    stretchId: string,
    baseChangeSeq: number | undefined,
  ) => Effect.Effect<
    DeleteEntityResult | null,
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
    StoredAccountDeletionChange,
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
  /** Closes the store for good when its deletion is due. See `closeDueUserStore`. */
  readonly closeWhenDue: (
    nowMs: number,
  ) => Effect.Effect<number | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly purgeData: () => Effect.Effect<
    { readonly runs: number },
    UserStoreError,
    RuntimeContext
  >;
  /** Searches the next runs for attempts, purges the trash, and sets the next alarm. */
  readonly alarm: () => Effect.Effect<void, never, RuntimeContext>;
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

/** The time until the next alarm after one that failed as a whole. */
const FAILED_ALARM_WAIT_MS = 60_000;

const alarmOf = (storage: DurableStorage): StoreAlarm<RuntimeContext> => ({
  get: storage.getAlarm(),
  set: (atMs) => storage.setAlarm(atMs),
});

export const UserStoreLive = UserStore.make(
  Effect.map(bindRunSamplesBucket, (runSamples) =>
    Effect.map(Cloudflare.DurableObjectState, (state): UserStoreShape => {
      const store = durableSqlOf(state.storage);
      const sql = refuseWhenClosed(store);
      const alarm = alarmOf(state.storage);
      const readObject = (key: string) =>
        Effect.flatMap(runSamples.get(key), (object) =>
          object === null ? Effect.succeed(null) : object.bytes(),
        );
      return {
        migrate: (targetVersion) => migrateStore(sql, targetVersion),
        snapshot: (targetVersion) => readSnapshot(sql, targetVersion),
        getImportRunId: (baseId) => getImportRunId(sql, baseId),
        openUpload: (files) => withAlarm(sql, alarm, openUpload(sql, files)),
        releaseUpload: (keys) => releaseUpload(store, keys),
        forgetFiles: (keys) => forgetFiles(sql, keys),
        recordRun: (input) => withAlarm(sql, alarm, commitRun(sql, input)),
        recordWatchRecording: (input) => withAlarm(sql, alarm, commitWatchRecording(sql, input)),
        listRuns: () => listRuns(sql),
        getRun: (runId) => getRun(sql, runId),
        updateRun: (runId, patch) => updateRun(sql, runId, patch),
        trashRun: (runId, baseChangeSeq) =>
          withAlarm(sql, alarm, trashRun(sql, runId, baseChangeSeq)),
        getDeleteEffect: (runId, nowMs) => getDeleteEffect(sql, runId, nowMs),
        // A list also sets a lost alarm again.
        getRunTrash: () => withAlarm(sql, alarm, getRunTrash(sql)),
        restoreDeletedRun: (runId, baseChangeSeq) =>
          withAlarm(sql, alarm, restoreDeletedRun(sql, runId, baseChangeSeq)),
        dropExpiredRuns: (nowMs) => withAlarm(sql, alarm, dropExpiredRuns(sql, nowMs)),
        getFitnessReport: () => getFitnessReport(sql),
        getPrediction: (nowMs) => getPrediction(sql, nowMs),
        getRecords: (nowMs) => getRecords(sql, nowMs),
        listShoes: () => listShoes(sql),
        createShoe: (id, input) => createShoe(sql, id, input),
        updateShoe: (shoeId, patch) => updateShoe(sql, shoeId, patch),
        listRoutes: () => listRoutes(sql),
        createRoute: (id, input) => createRoute(sql, id, input),
        updateRoute: (routeId, input) => updateRoute(sql, routeId, input),
        deleteRoute: (routeId) => deleteRoute(sql, routeId),
        // A list also sets a lost alarm again.
        listStretches: () => withAlarm(sql, alarm, listStretches(sql)),
        createStretch: (id, input, measured) =>
          withAlarm(sql, alarm, createStretch(sql, id, input, measured)),
        updateStretch: (stretchId, input) => updateStretch(sql, stretchId, input),
        deleteStretch: (stretchId, baseChangeSeq) => deleteStretch(sql, stretchId, baseChangeSeq),
        getSettings: () => getSettings(sql),
        listZoneFillRuns: (timeZone) => listZoneFillRuns(sql, timeZone),
        updateSettings: (patch, fill) => updateSettings(sql, patch, fill),
        updateRunMetrics: (runId, update, baseChangeSeq, nowMs) =>
          withAlarm(sql, alarm, updateRunMetrics(sql, runId, update, baseChangeSeq, nowMs)),
        getRecordingHash: (runId) => getRecordingHash(sql, runId),
        getRunDocument: (runId, nowMs) => getRunDocument(sql, runId, nowMs),
        getRunComparison: (runId) => getRunComparison(sql, runId),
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
        closeWhenDue: (nowMs) => closeDueUserStore(store, nowMs),
        purgeData: () => Effect.tap(purgeUserStoreData(store), () => state.storage.deleteAlarm()),
        alarm: () =>
          Effect.gen(function* () {
            if (yield* isStoreClosed(store)) {
              return;
            }
            yield* runAlarm(sql, alarm, {
              read: readObject,
              remove: (key) => runSamples.delete(key),
            });
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.andThen(
                Effect.logError("The alarm of the user store failed", cause),
                Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
                  alarm.set(nowMs + FAILED_ALARM_WAIT_MS),
                ),
              ),
            ),
          ),
      };
    }),
  ),
);

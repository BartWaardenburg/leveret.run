/** The operations of one user store on its SQLite database, its alarm and its run objects. */
import type { PredictionModel } from "@leveret/models/Prediction";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { isStoreClosed } from "./closed.ts";
import { getRunComparison } from "./comparison.ts";
import { getExportSource, getRunDocument, updateRunMetrics } from "./documents.ts";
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
  updateRoute,
  updateSettings,
  updateShoe,
} from "./entities.ts";
import { generatePlan, suggestForDay } from "./generation.ts";
import { getPlan, putPlan } from "./plan.ts";
import { getPrediction } from "./predictions.ts";
import {
  commitRun,
  commitWatchRecording,
  forgetFiles,
  openUpload,
  releaseUpload,
} from "./runFiles.ts";
import { listRunObjects } from "./runObjects.ts";
import {
  applyScheduledRuns,
  getPlanContext,
  getPreparedSource,
  listScheduledRuns,
} from "./scheduledRuns.ts";
import type { UserStoreSql } from "./schema.ts";
import type { UserStoreShape } from "./shape.ts";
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
} from "./store.ts";
import { runAlarm, type StoreAlarm, withAlarm } from "./storeAlarm.ts";
import { createStretch, deleteStretch, listStretches, updateStretch } from "./stretches.ts";
import {
  dropExpiredRuns,
  getDeleteEffect,
  getRunTrash,
  restoreDeletedRun,
  trashRun,
} from "./trash.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "./workouts.ts";
import { listZoneFillRuns } from "./zoneFill.ts";

/** The time until the next alarm after one that failed as a whole. */
const FAILED_ALARM_WAIT_MS = 60_000;

/** The operations of one user store on its SQLite database, its alarm and its run objects. */
export const makeUserStoreOperations = <R, EObject = never>(parts: {
  readonly store: UserStoreSql<R>;
  readonly sql: UserStoreSql<R>;
  readonly alarm: StoreAlarm<R>;
  readonly deleteAlarm: Effect.Effect<void, never, R>;
  readonly readObject: (key: string) => Effect.Effect<Uint8Array | null, EObject, R>;
  readonly removeObject: (key: string) => Effect.Effect<unknown, EObject, R>;
  readonly model?: PredictionModel;
}): UserStoreShape<R> => {
  const { store, sql, alarm, deleteAlarm, readObject, removeObject, model } = parts;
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
    trashRun: (runId, baseChangeSeq) => withAlarm(sql, alarm, trashRun(sql, runId, baseChangeSeq)),
    getDeleteEffect: (runId, nowMs) => getDeleteEffect(sql, runId, nowMs),
    // A list also sets a lost alarm again.
    getRunTrash: () => withAlarm(sql, alarm, getRunTrash(sql)),
    restoreDeletedRun: (runId, baseChangeSeq) =>
      withAlarm(sql, alarm, restoreDeletedRun(sql, runId, baseChangeSeq)),
    dropExpiredRuns: (nowMs) => withAlarm(sql, alarm, dropExpiredRuns(sql, nowMs)),
    getFitnessReport: () => getFitnessReport(sql),
    getPrediction: (nowMs) => getPrediction(sql, nowMs, model),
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
      withAlarm(sql, alarm, updateRunMetrics(sql, runId, update, baseChangeSeq, nowMs, model)),
    getRecordingHash: (runId) => getRecordingHash(sql, runId),
    getRunDocument: (runId, nowMs) => getRunDocument(sql, runId, nowMs, model),
    getRunComparison: (runId) => getRunComparison(sql, runId),
    listRunObjects: () => listRunObjects(sql),
    getExportSource: () => getExportSource(sql, model),
    getPlan: () => getPlan(sql),
    putPlan: (input, nowMs) => putPlan(sql, input, nowMs),
    generatePlan: (applyToken, nowMs) => generatePlan(sql, applyToken, nowMs),
    suggestForDay: (date, nowMs) => suggestForDay(sql, date, nowMs),
    getAccountDeletion: () => getAccountDeletion(sql),
    setAccountDeletion: (scheduledForMs, nowMs) => setAccountDeletion(sql, scheduledForMs, nowMs),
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
    purgeData: () => Effect.tap(purgeUserStoreData(store), () => deleteAlarm),
    alarm: () =>
      Effect.gen(function* () {
        if (yield* isStoreClosed(store)) {
          return;
        }
        yield* runAlarm(sql, alarm, {
          read: readObject,
          remove: removeObject,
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
};

/**
 * The store part of the API backend. Each call names its user store and keeps
 * only the errors that its route answers. Each other failure becomes `InternalError`.
 */
import { PlanRefusedError } from "@leveret/contract/Errors";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { orInternal, orInternalExcept } from "../errors/internalError.ts";
import { DeletedRunIdError, PlanWriteError, StaleZoneFillError } from "../userStore/schema.ts";
import type { UserStoreShape } from "../userStore/shape.ts";
import type { StoreBackend } from "./backend.ts";

const isPlanWriteError = Schema.is(PlanWriteError);

/** The reason why a race has no plan, or a refused plan write. */
const isGenerationError = Schema.is(Schema.Union([PlanRefusedError, PlanWriteError]));

const isSettingsError = Schema.is(Schema.Union([StaleZoneFillError, PlanWriteError]));

const isDeletedRunIdError = Schema.is(DeletedRunIdError);

/**
 * The store part of the API backend. Each call names its user store and keeps
 * only the errors that its route answers. Each other failure becomes `InternalError`.
 */
export const makeStoreBackend = <R>(
  storeOf: (userId: string) => UserStoreShape<R>,
  run: <A, E>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E>,
): StoreBackend => ({
  plan: {
    listWorkouts: (userId, includeDeleted) =>
      storeOf(userId).listWorkouts(includeDeleted).pipe(orInternal("userStore.listWorkouts"), run),
    putWorkout: (userId, workoutId, request, nowMs) =>
      storeOf(userId)
        .putWorkout(workoutId, request, nowMs)
        .pipe(orInternalExcept(isPlanWriteError, "userStore.putWorkout"), run),
    deleteWorkout: (userId, workoutId, baseRevision, nowMs) =>
      storeOf(userId)
        .deleteWorkout(workoutId, baseRevision, nowMs)
        .pipe(orInternalExcept(isPlanWriteError, "userStore.deleteWorkout"), run),
    listScheduledRuns: (userId, range) =>
      storeOf(userId).listScheduledRuns(range).pipe(orInternal("userStore.listScheduledRuns"), run),
    applyScheduledRuns: (userId, operations, nowMs) =>
      storeOf(userId)
        .applyScheduledRuns(operations, nowMs)
        .pipe(orInternalExcept(isPlanWriteError, "userStore.applyScheduledRuns"), run),
    getPlanContext: (userId, nowMs) =>
      storeOf(userId).getPlanContext(nowMs).pipe(orInternal("userStore.getPlanContext"), run),
    getPreparedSource: (userId, nowMs) =>
      storeOf(userId).getPreparedSource(nowMs).pipe(orInternal("userStore.getPreparedSource"), run),
    generatePlan: (userId, applyToken, nowMs) =>
      storeOf(userId)
        .generatePlan(applyToken, nowMs)
        .pipe(orInternalExcept(isGenerationError, "userStore.generatePlan"), run),
    suggestForDay: (userId, date, nowMs) =>
      storeOf(userId).suggestForDay(date, nowMs).pipe(orInternal("userStore.suggestForDay"), run),
  },
  setRunWeather: (userId, runId, runWeather) =>
    storeOf(userId)
      .setRunWeather(runId, runWeather)
      .pipe(orInternal("userStore.setRunWeather"), run),
  openUpload: (userId, files) =>
    storeOf(userId).openUpload(files).pipe(orInternal("userStore.openUpload"), run),
  releaseUpload: (userId, keys) =>
    storeOf(userId).releaseUpload(keys).pipe(orInternal("userStore.releaseUpload"), run),
  forgetFiles: (userId, keys) =>
    storeOf(userId).forgetFiles(keys).pipe(orInternal("userStore.forgetFiles"), run),
  getImportRunId: (userId, baseId) =>
    storeOf(userId).getImportRunId(baseId).pipe(orInternal("userStore.getImportRunId"), run),
  recordRun: (userId, input) =>
    storeOf(userId)
      .recordRun(input)
      .pipe(orInternalExcept(isDeletedRunIdError, "userStore.recordRun"), run),
  recordWatchRecording: (userId, input) =>
    storeOf(userId)
      .recordWatchRecording(input)
      .pipe(orInternal("userStore.recordWatchRecording"), run),
  listRuns: (userId) => storeOf(userId).listRuns().pipe(orInternal("userStore.listRuns"), run),
  getRun: (userId, runId) =>
    storeOf(userId).getRun(runId).pipe(orInternal("userStore.getRun"), run),
  getRecordingHash: (userId, runId) =>
    storeOf(userId).getRecordingHash(runId).pipe(orInternal("userStore.getRecordingHash"), run),
  getRunDocument: (userId, runId, nowMs) =>
    storeOf(userId).getRunDocument(runId, nowMs).pipe(orInternal("userStore.getRunDocument"), run),
  getRunComparison: (userId, runId) =>
    storeOf(userId).getRunComparison(runId).pipe(orInternal("userStore.getRunComparison"), run),
  listRunObjects: (userId) =>
    storeOf(userId).listRunObjects().pipe(orInternal("userStore.listRunObjects"), run),
  getExportSource: (userId) =>
    storeOf(userId).getExportSource().pipe(orInternal("userStore.getExportSource"), run),
  updateRun: (userId, runId, patch) =>
    storeOf(userId)
      .updateRun(runId, patch)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.updateRun"), run),
  trashRun: (userId, runId, baseChangeSeq) =>
    storeOf(userId)
      .trashRun(runId, baseChangeSeq)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.trashRun"), run),
  getDeleteEffect: (userId, runId, nowMs) =>
    storeOf(userId)
      .getDeleteEffect(runId, nowMs)
      .pipe(orInternal("userStore.getDeleteEffect"), run),
  getRunTrash: (userId) =>
    storeOf(userId).getRunTrash().pipe(orInternal("userStore.getRunTrash"), run),
  restoreDeletedRun: (userId, runId, baseChangeSeq) =>
    storeOf(userId)
      .restoreDeletedRun(runId, baseChangeSeq)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.restoreDeletedRun"), run),
  dropExpiredRuns: (userId, nowMs) =>
    storeOf(userId).dropExpiredRuns(nowMs).pipe(orInternal("userStore.dropExpiredRuns"), run),
  getFitnessReport: (userId) =>
    storeOf(userId).getFitnessReport().pipe(orInternal("userStore.getFitnessReport"), run),
  getPrediction: (userId, nowMs) =>
    storeOf(userId).getPrediction(nowMs).pipe(orInternal("userStore.getPrediction"), run),
  getRecords: (userId, nowMs) =>
    storeOf(userId).getRecords(nowMs).pipe(orInternal("userStore.getRecords"), run),
  listShoes: (userId) => storeOf(userId).listShoes().pipe(orInternal("userStore.listShoes"), run),
  createShoe: (userId, id, input) =>
    storeOf(userId)
      .createShoe(id, input)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.createShoe"), run),
  updateShoe: (userId, shoeId, patch) =>
    storeOf(userId).updateShoe(shoeId, patch).pipe(orInternal("userStore.updateShoe"), run),
  listRoutes: (userId) =>
    storeOf(userId).listRoutes().pipe(orInternal("userStore.listRoutes"), run),
  createRoute: (userId, id, input) =>
    storeOf(userId)
      .createRoute(id, input)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.createRoute"), run),
  updateRoute: (userId, routeId, input) =>
    storeOf(userId)
      .updateRoute(routeId, input)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.updateRoute"), run),
  deleteRoute: (userId, routeId) =>
    storeOf(userId).deleteRoute(routeId).pipe(orInternal("userStore.deleteRoute"), run),
  listStretches: (userId) =>
    storeOf(userId).listStretches().pipe(orInternal("userStore.listStretches"), run),
  createStretch: (userId, id, input, measured) =>
    storeOf(userId)
      .createStretch(id, input, measured)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.createStretch"), run),
  updateStretch: (userId, stretchId, input) =>
    storeOf(userId)
      .updateStretch(stretchId, input)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.updateStretch"), run),
  deleteStretch: (userId, stretchId, baseChangeSeq) =>
    storeOf(userId)
      .deleteStretch(stretchId, baseChangeSeq)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.deleteStretch"), run),
  getSettings: (userId) =>
    storeOf(userId).getSettings().pipe(orInternal("userStore.getSettings"), run),
  listZoneFillRuns: (userId, timeZone) =>
    storeOf(userId).listZoneFillRuns(timeZone).pipe(orInternal("userStore.listZoneFillRuns"), run),
  updateSettings: (userId, patch, fill) =>
    storeOf(userId)
      .updateSettings(patch, fill)
      .pipe(orInternalExcept(isSettingsError, "userStore.updateSettings"), run),
  updateRunMetrics: (userId, runId, update, baseChangeSeq, nowMs) =>
    storeOf(userId)
      .updateRunMetrics(runId, update, baseChangeSeq, nowMs)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.updateRunMetrics"), run),
  getPlan: (userId) => storeOf(userId).getPlan().pipe(orInternal("userStore.getPlan"), run),
  putPlan: (userId, input, nowMs) =>
    storeOf(userId)
      .putPlan(input, nowMs)
      .pipe(orInternalExcept(isPlanWriteError, "userStore.putPlan"), run),
  getAccountDeletion: (userId) =>
    storeOf(userId).getAccountDeletion().pipe(orInternal("userStore.getAccountDeletion"), run),
  setAccountDeletion: (userId, scheduledForMs, nowMs) =>
    storeOf(userId)
      .setAccountDeletion(scheduledForMs, nowMs)
      .pipe(orInternal("userStore.setAccountDeletion"), run),
});

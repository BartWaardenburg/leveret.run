/**
 * A `UserStore` on an in-memory `node:sqlite` database, and an API backend
 * on it for route tests. `TOKENS` holds the bearer tokens of the test users.
 */
import {
  commitRun,
  commitWatchRecording,
  forgetFiles,
  openUpload,
  releaseUpload,
} from "../../src/userStore/runFiles.ts";
import { refuseWhenClosed } from "../../src/userStore/closed.ts";
import { listRunObjects } from "../../src/userStore/runObjects.ts";
import { InternalError, PlanRefusedError, Unauthorized } from "@leveret/contract/Errors";
import { PREDICTION_MODEL, type PredictionModel } from "@leveret/models/Prediction";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Scope from "effect/Scope";
import { DatabaseSync } from "node:sqlite";
import { orInternal, orInternalExcept } from "../../src/errors/internalError.ts";
import type { ApiBackend } from "../../src/http/routes.ts";
import { noMapTiles } from "../../src/maps/backend.ts";
import type { PlanBackend } from "../../src/plan/service.ts";
import { makeRouteService } from "../../src/routing/service.ts";
import { getRunComparison } from "../../src/userStore/comparison.ts";
import {
  getExportSource,
  getRunDocument,
  updateRunMetrics,
} from "../../src/userStore/documents.ts";
import {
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
} from "../../src/userStore/entities.ts";
import {
  createStretch,
  deleteStretch,
  listStretches,
  updateStretch,
} from "../../src/userStore/stretches.ts";
import { generatePlan, suggestForDay } from "../../src/userStore/generation.ts";
import { getPlan, putPlan } from "../../src/userStore/plan.ts";
import { getPrediction } from "../../src/userStore/predictions.ts";
import {
  applyScheduledRuns,
  getPlanContext,
  getPreparedSource,
  listScheduledRuns,
} from "../../src/userStore/scheduledRuns.ts";
import {
  DeletedRunIdError,
  PlanWriteError,
  type SqlParam,
  type SqlRow,
  StaleZoneFillError,
  type StoredSettings,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "../../src/userStore/schema.ts";
import {
  getFitnessReport,
  getImportRunId,
  getRecordingHash,
  getRun,
  listRuns,
  setRunWeather,
  updateRun,
} from "../../src/userStore/store.ts";
import {
  dropExpiredRuns,
  getDeleteEffect,
  getRunTrash,
  restoreDeletedRun,
  trashRun,
} from "../../src/userStore/trash.ts";
import { deleteWorkout, listWorkouts, putWorkout } from "../../src/userStore/workouts.ts";
import { listZoneFillRuns } from "../../src/userStore/zoneFill.ts";
import { unusedAccountBackendParts } from "./accounts.ts";

/** SQLite also stores and gives an infinite number, as the Durable Object does. */
const SqlCellSchema = Schema.Union([
  Schema.String,
  Schema.declare(Predicate.isNumber),
  Schema.Null,
  Schema.instanceOf(ArrayBuffer),
]);
const SqlRowSchema = Schema.Record(Schema.String, SqlCellSchema);

const toSqliteValue = (param: SqlParam): string | number | null | Uint8Array =>
  param instanceof ArrayBuffer ? new Uint8Array(param) : param;

export const makeMemorySql = (db: DatabaseSync): UserStoreSql => {
  let depth = 0;
  return {
    exec: (query, params = []) =>
      Effect.gen(function* () {
        const rawRows = yield* Effect.try({
          try: () => {
            const stmt = db.prepare(query);
            const bound = Arr.map(params, toSqliteValue);
            return stmt.columns().length > 0 ? stmt.all(...bound) : (stmt.run(...bound), []);
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.exec",
              message: String(error),
            }),
        });
        const decoded: Array<SqlRow> = [];
        for (const raw of rawRows) {
          const row = yield* Schema.decodeUnknownEffect(SqlRowSchema)(raw).pipe(
            Effect.mapError(
              (error) =>
                new UserStoreError({
                  operation: "sqlite.decode",
                  message: String(error),
                }),
            ),
          );
          decoded.push(row);
        }
        return decoded;
      }),
    transaction: (effect) =>
      Effect.acquireUseRelease(
        Effect.try({
          try: () => {
            const name = `sp_${depth}`;
            depth += 1;
            db.exec(depth === 1 ? "BEGIN" : `SAVEPOINT ${name}`);
            return { depthAtEntry: depth, name };
          },
          catch: (error) =>
            new UserStoreError({
              operation: "sqlite.begin",
              message: String(error),
            }),
        }),
        () => effect,
        ({ depthAtEntry, name }, exit) =>
          Effect.sync(() => {
            depth = depthAtEntry - 1;
            if (exit._tag === "Success") {
              db.exec(depthAtEntry === 1 ? "COMMIT" : `RELEASE SAVEPOINT ${name}`);
            } else {
              db.exec(depthAtEntry === 1 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${name}`);
            }
          }),
      ),
  };
};

/**
 * A store on which another request writes in the middle of a read. After the
 * first statement that matches, `act` runs as soon as no transaction is
 * open, because the Durable Object lets no other request into a transaction.
 */
export const interruptAfter = (
  sql: UserStoreSql,
  pattern: RegExp,
): { readonly sql: UserStoreSql; readonly arm: (act: Effect.Effect<unknown>) => void } => {
  let armed: Effect.Effect<unknown> | null = null;
  let due: Effect.Effect<unknown> | null = null;
  let depth = 0;
  const fire = Effect.suspend(() => {
    if (due === null || depth > 0) {
      return Effect.void;
    }
    const act = due;
    due = null;
    return Effect.asVoid(act);
  });
  return {
    arm: (act) => {
      armed = act;
    },
    sql: {
      exec: (query, params) =>
        Effect.tap(sql.exec(query, params), () => {
          if (armed !== null && pattern.test(query)) {
            due = armed;
            armed = null;
          }
          return fire;
        }),
      transaction: (effect) =>
        Effect.suspend(() => {
          depth += 1;
          return sql.transaction(effect);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              depth -= 1;
            }),
          ),
          Effect.tap(() => fire),
        ),
    },
  };
};

/** An empty in-memory store that closes with the scope. */
export const openMemoryStore: Effect.Effect<UserStoreSql, never, Scope.Scope> = Effect.map(
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      }),
  ),
  makeMemorySql,
);

const mapStoreError = orInternal("userStore");

const orPlanFailure = orInternalExcept(Schema.is(PlanWriteError), "userStore");

const orSettingsFailure = orInternalExcept(
  Schema.is(Schema.Union([StaleZoneFillError, PlanWriteError])),
  "userStore",
);

const orRecordFailure = orInternalExcept(Schema.is(DeletedRunIdError), "userStore");

const orGenerationFailure = orInternalExcept(
  Schema.is(Schema.Union([PlanRefusedError, PlanWriteError])),
  "userStore",
);

/** Sets the time zone and fills the runs without one. Their loads are scaled, not computed. */
export const setTimeZone = (
  sql: UserStoreSql,
  timeZone: string,
): Effect.Effect<
  StoredSettings,
  PlanWriteError | StaleZoneFillError | UserStoreError | UserStoreMigrationError
> =>
  Effect.gen(function* () {
    const { changeSeq } = yield* listZoneFillRuns(sql, timeZone);
    return yield* updateSettings(sql, { timeZone }, { changeSeq, loads: [] });
  });

/** The plan storage on in-memory stores. */
export const makeMemoryPlan = (storeOf: (userId: string) => UserStoreSql): PlanBackend => ({
  listWorkouts: (userId, includeDeleted) =>
    mapStoreError(listWorkouts(storeOf(userId), includeDeleted)),
  putWorkout: (userId, id, request, nowMs) =>
    putWorkout(storeOf(userId), id, request, nowMs).pipe(orPlanFailure),
  deleteWorkout: (userId, id, baseRevision, nowMs) =>
    deleteWorkout(storeOf(userId), id, baseRevision, nowMs).pipe(orPlanFailure),
  listScheduledRuns: (userId, range) => mapStoreError(listScheduledRuns(storeOf(userId), range)),
  applyScheduledRuns: (userId, operations, nowMs) =>
    applyScheduledRuns(storeOf(userId), operations, nowMs).pipe(orPlanFailure),
  getPlanContext: (userId, nowMs) => mapStoreError(getPlanContext(storeOf(userId), nowMs)),
  getPreparedSource: (userId, nowMs) => mapStoreError(getPreparedSource(storeOf(userId), nowMs)),
  generatePlan: (userId, applyToken, nowMs) =>
    generatePlan(storeOf(userId), applyToken, nowMs).pipe(orGenerationFailure),
  suggestForDay: (userId, date, nowMs) =>
    mapStoreError(suggestForDay(storeOf(userId), date, nowMs)),
});

type TestSession = Effect.Success<ReturnType<ApiBackend["auth"]["verifySessionToken"]>>;

const testSession = (userId: string, scope: "full" | "watch"): TestSession => ({
  userId,
  deviceId: "dev-1",
  tokenHash: "hash-1",
  scope,
  expiresAt: 1_900_000_000_000,
  // The passkey check is never too old, on each clock that a test uses.
  passkeyCheckedAt: Number.MAX_SAFE_INTEGER,
});

/** The sessions of the bearer tokens in route tests. */
const TOKENS: Readonly<Record<string, TestSession>> = {
  "full-token": testSession("user-1", "full"),
  "watch-token": testSession("user-1", "watch"),
  "other-token": testSession("user-2", "full"),
};

export const makeSqliteBackend = (
  store: UserStoreSql | ((userId: string) => UserStoreSql),
  deletedKeys?: Array<string>,
  accountParts: Pick<
    ApiBackend,
    "accountsSql" | "mcpTokens" | "weather"
  > = unusedAccountBackendParts,
  objects: Map<string, Uint8Array> = new Map(),
  model: PredictionModel = PREDICTION_MODEL,
): ApiBackend => {
  const openStoreOf = (userId: string): UserStoreSql =>
    typeof store === "function" ? store(userId) : store;
  const storeOf = (userId: string): UserStoreSql => refuseWhenClosed(openStoreOf(userId));
  return {
    ...accountParts,
    plan: makeMemoryPlan(storeOf),
    tiles: noMapTiles,
    routing: makeRouteService({ valhalla: null }),
    setRunWeather: (userId, runId, weather) =>
      mapStoreError(setRunWeather(storeOf(userId), runId, weather)),
    auth: {
      secureCookie: false,
      limitSignIn: () => Effect.void,
      beginRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
      completeRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
      beginLogin: Effect.fail(new InternalError({ message: "not implemented" })),
      completeLogin: () => Effect.fail(new InternalError({ message: "not implemented" })),
      verifySessionToken: (token) =>
        Effect.mapError(
          Effect.fromOption(Rec.get(TOKENS, token)),
          () => new Unauthorized({ message: "Invalid session." }),
        ),
      beginCheck: () => Effect.fail(new InternalError({ message: "not implemented" })),
      completeCheck: () => Effect.fail(new InternalError({ message: "not implemented" })),
      listPasskeys: () => Effect.fail(new InternalError({ message: "not implemented" })),
      beginAddPasskey: () => Effect.fail(new InternalError({ message: "not implemented" })),
      completeAddPasskey: () => Effect.fail(new InternalError({ message: "not implemented" })),
      renamePasskey: () => Effect.fail(new InternalError({ message: "not implemented" })),
      removePasskey: () => Effect.fail(new InternalError({ message: "not implemented" })),
      logoutSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
      createWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
      claimWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
      pollWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
      listSessions: () => Effect.succeed([]),
      revokeSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
      revokeNonCurrentSessionsForDeletion: () => Effect.void,
    },
    putRunObjectCreateOnly: (key, bytes) =>
      Effect.sync(() => {
        objects.set(key, objects.get(key) ?? bytes);
      }),
    getRunObject: (key) => Effect.sync(() => objects.get(key) ?? null),
    deleteRunObject: (key) =>
      Effect.sync(() => {
        objects.delete(key);
        deletedKeys?.push(key);
      }),
    openUpload: (userId, files) => mapStoreError(openUpload(storeOf(userId), files)),
    releaseUpload: (userId, keys) => mapStoreError(releaseUpload(openStoreOf(userId), keys)),
    forgetFiles: (userId, keys) => mapStoreError(forgetFiles(storeOf(userId), keys)),
    getImportRunId: (userId, baseId) => mapStoreError(getImportRunId(storeOf(userId), baseId)),
    recordRun: (userId, input) => commitRun(storeOf(userId), input).pipe(orRecordFailure),
    recordWatchRecording: (userId, input) =>
      mapStoreError(commitWatchRecording(storeOf(userId), input)),
    listRuns: (userId) => mapStoreError(listRuns(storeOf(userId))),
    getRun: (userId, runId) => mapStoreError(getRun(storeOf(userId), runId)),
    updateRun: (userId, runId, patch) =>
      updateRun(storeOf(userId), runId, patch).pipe(orPlanFailure),
    trashRun: (userId, runId, baseChangeSeq) =>
      trashRun(storeOf(userId), runId, baseChangeSeq).pipe(orPlanFailure),
    getDeleteEffect: (userId, runId, nowMs) =>
      mapStoreError(getDeleteEffect(storeOf(userId), runId, nowMs)),
    getRunTrash: (userId) => mapStoreError(getRunTrash(storeOf(userId))),
    restoreDeletedRun: (userId, runId, baseChangeSeq) =>
      restoreDeletedRun(storeOf(userId), runId, baseChangeSeq).pipe(orPlanFailure),
    dropExpiredRuns: (userId, nowMs) => mapStoreError(dropExpiredRuns(storeOf(userId), nowMs)),
    getFitnessReport: (userId) => mapStoreError(getFitnessReport(storeOf(userId))),
    getPrediction: (userId, nowMs) => mapStoreError(getPrediction(storeOf(userId), nowMs, model)),
    getRecords: (userId, nowMs) => mapStoreError(getRecords(storeOf(userId), nowMs)),
    listShoes: (userId) => mapStoreError(listShoes(storeOf(userId))),
    createShoe: (userId, id, input) => createShoe(storeOf(userId), id, input).pipe(orPlanFailure),
    updateShoe: (userId, shoeId, patch) =>
      mapStoreError(updateShoe(storeOf(userId), shoeId, patch)),
    listRoutes: (userId) => mapStoreError(listRoutes(storeOf(userId))),
    createRoute: (userId, id, input) => createRoute(storeOf(userId), id, input).pipe(orPlanFailure),
    updateRoute: (userId, routeId, input) =>
      updateRoute(storeOf(userId), routeId, input).pipe(orPlanFailure),
    deleteRoute: (userId, routeId) => mapStoreError(deleteRoute(storeOf(userId), routeId)),
    listStretches: (userId) => mapStoreError(listStretches(storeOf(userId))),
    createStretch: (userId, id, input, measured) =>
      createStretch(storeOf(userId), id, input, measured).pipe(orPlanFailure),
    updateStretch: (userId, stretchId, input) =>
      updateStretch(storeOf(userId), stretchId, input).pipe(orPlanFailure),
    deleteStretch: (userId, stretchId, baseChangeSeq) =>
      deleteStretch(storeOf(userId), stretchId, baseChangeSeq).pipe(orPlanFailure),
    getSettings: (userId) => mapStoreError(getSettings(storeOf(userId))),
    listZoneFillRuns: (userId, timeZone) =>
      mapStoreError(listZoneFillRuns(storeOf(userId), timeZone)),
    updateSettings: (userId, patch, fill) =>
      updateSettings(storeOf(userId), patch, fill).pipe(orSettingsFailure),
    updateRunMetrics: (userId, runId, update, baseChangeSeq, nowMs) =>
      updateRunMetrics(storeOf(userId), runId, update, baseChangeSeq, nowMs, model).pipe(
        orPlanFailure,
      ),
    getRecordingHash: (userId, runId) => mapStoreError(getRecordingHash(storeOf(userId), runId)),
    getRunDocument: (userId, runId, nowMs) =>
      mapStoreError(getRunDocument(storeOf(userId), runId, nowMs, model)),
    getRunComparison: (userId, runId) => mapStoreError(getRunComparison(storeOf(userId), runId)),
    listRunObjectSizes: (userId) =>
      Effect.sync(
        () =>
          new Map(
            Arr.map(
              Arr.filter([...objects], ([key]) => Str.startsWith(`${userId}/runs/`)(key)),
              ([key, bytes]) => [key, bytes.byteLength],
            ),
          ),
      ),
    listRunObjects: (userId) => mapStoreError(listRunObjects(storeOf(userId))),
    getExportSource: (userId) => mapStoreError(getExportSource(storeOf(userId), model)),
    getPlan: (userId) => mapStoreError(getPlan(storeOf(userId))),
    putPlan: (userId, input, nowMs) => putPlan(storeOf(userId), input, nowMs).pipe(orPlanFailure),
    getAccountDeletion: (userId) => mapStoreError(getAccountDeletion(storeOf(userId))),
    setAccountDeletion: (userId, scheduledForMs, nowMs) =>
      mapStoreError(setAccountDeletion(storeOf(userId), scheduledForMs, nowMs)),
  };
};

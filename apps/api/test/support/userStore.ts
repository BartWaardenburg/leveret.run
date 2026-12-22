/**
 * A `UserStore` on an in-memory `node:sqlite` database, and an API backend
 * on it for route tests. User `user-1` signs in with the bearer token
 * `full-token`.
 */
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DatabaseSync } from "node:sqlite";
import type { ApiBackend } from "../../src/http/routes.ts";
import { noMapTiles } from "../../src/maps/backend.ts";
import { makeRouteService } from "../../src/routing/service.ts";
import {
  createRoute,
  createShoe,
  createStretch,
  deleteRoute,
  getAccountDeletion,
  getPlan,
  getRecords,
  getSettings,
  listRoutes,
  listShoes,
  listStretches,
  putPlan,
  setAccountDeletion,
  updateSettings,
  updateShoe,
} from "../../src/userStore/entities.ts";
import {
  type SqlParam,
  type SqlRow,
  UserStoreError,
  type UserStoreSql,
} from "../../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  recordRun,
  recordWatchRecording,
  setRunWeather,
  updateRun,
} from "../../src/userStore/store.ts";
import { unusedAccountBackendParts } from "./accounts.ts";

const SqlCellSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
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

const mapStoreError = <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, InternalError> =>
  eff.pipe(Effect.mapError((error) => new InternalError({ message: String(error) })));

export const makeSqliteBackend = (
  sql: UserStoreSql,
  deletedKeys?: Array<string>,
  accountParts: Pick<
    ApiBackend,
    "accountsSql" | "mcpTokens" | "weather"
  > = unusedAccountBackendParts,
): ApiBackend => ({
  ...accountParts,
  tiles: noMapTiles,
  routing: makeRouteService({ valhalla: null }),
  setRunWeather: (_userId, runId, weather) => mapStoreError(setRunWeather(sql, runId, weather)),
  auth: {
    secureCookie: false,
    beginRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    completeRegister: () => Effect.fail(new InternalError({ message: "not implemented" })),
    beginLogin: Effect.fail(new InternalError({ message: "not implemented" })),
    completeLogin: () => Effect.fail(new InternalError({ message: "not implemented" })),
    verifySessionToken: (token) =>
      token === "full-token"
        ? Effect.succeed({
            userId: "user-1",
            deviceId: "dev-1",
            tokenHash: "hash-1",
            scope: "full",
            expiresAt: 1_900_000_000_000,
          })
        : Effect.fail(new Unauthorized({ message: "Invalid session." })),
    logoutSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    createWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    claimWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    pollWatchCode: () => Effect.fail(new InternalError({ message: "not implemented" })),
    listSessions: () => Effect.succeed([]),
    revokeSession: () => Effect.fail(new InternalError({ message: "not implemented" })),
    revokeNonCurrentSessionsForDeletion: () => Effect.void,
  },
  putRunObjectCreateOnly: () => Effect.void,
  getRunObject: () => Effect.succeed(null),
  deleteRunObject: (key) =>
    Effect.sync(() => {
      deletedKeys?.push(key);
    }),
  recordRun: (_userId, input) => mapStoreError(recordRun(sql, input)),
  recordWatchRecording: (_userId, input) => mapStoreError(recordWatchRecording(sql, input)),
  listRuns: () => mapStoreError(listRuns(sql)),
  getRun: (_userId, runId) => mapStoreError(getRun(sql, runId)),
  updateRun: (_userId, runId, patch) => mapStoreError(updateRun(sql, runId, patch)),
  deleteRun: (_userId, runId) => mapStoreError(deleteRun(sql, runId)),
  getFitnessReport: () => mapStoreError(getFitnessReport(sql)),
  getRecords: (_userId, year) => mapStoreError(getRecords(sql, year)),
  listShoes: () => mapStoreError(listShoes(sql)),
  createShoe: (_userId, id, input) => mapStoreError(createShoe(sql, id, input)),
  updateShoe: (_userId, shoeId, patch) => mapStoreError(updateShoe(sql, shoeId, patch)),
  listRoutes: () => mapStoreError(listRoutes(sql)),
  createRoute: (_userId, id, input) => mapStoreError(createRoute(sql, id, input)),
  deleteRoute: (_userId, routeId) => mapStoreError(deleteRoute(sql, routeId)),
  listStretches: () => mapStoreError(listStretches(sql)),
  createStretch: (_userId, id, input) => mapStoreError(createStretch(sql, id, input)),
  getSettings: () => mapStoreError(getSettings(sql)),
  updateSettings: (_userId, patch) => mapStoreError(updateSettings(sql, patch)),
  applyRunMetricsUpdate: (_userId, runId, update) =>
    mapStoreError(applyRunMetricsUpdate(sql, runId, update)),
  getPlan: () => mapStoreError(getPlan(sql)),
  putPlan: (_userId, input, nowMs) => mapStoreError(putPlan(sql, input, nowMs)),
  getAccountDeletion: () => mapStoreError(getAccountDeletion(sql)),
  setAccountDeletion: (_userId, scheduledForMs, nowMs) =>
    mapStoreError(setAccountDeletion(sql, scheduledForMs, nowMs)),
});

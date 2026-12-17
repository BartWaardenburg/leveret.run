import {
  AccountDeletionStatus,
  AccountExportDocument,
  AccountSessionsDocument,
  RevokeSessionResponse,
} from "@leveret/contract/Account";
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import { TrainingPlanDocument } from "@leveret/contract/Plan";
import { RunDetailDocument, type RunSampleColumnsDocument } from "@leveret/contract/Runs";
import { encodeSampleColumns } from "@leveret/ingest/ColumnCodec";
import { summarizeRunColumns } from "@leveret/models/Trim";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DatabaseSync } from "node:sqlite";
import { makePasskeyAuthService } from "../src/auth/service.ts";
import { type AccountsParam, type AccountsSql, AccountsStoreError } from "../src/auth/store.ts";
import { type ApiBackend, makeApiRoutes } from "../src/http/routes.ts";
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
} from "../src/userStore/entities.ts";
import {
  type SqlParam,
  type SqlRow,
  UserStoreError,
  type UserStoreSql,
} from "../src/userStore/schema.ts";
import {
  applyRunMetricsUpdate,
  deleteRun,
  getFitnessReport,
  getRun,
  listRuns,
  recordRun,
  recordWatchRecording,
  updateRun,
} from "../src/userStore/store.ts";
import { sha256HexString } from "../src/auth/crypto.ts";

const SqlCellSchema = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Null,
  Schema.instanceOf(ArrayBuffer),
]);
const SqlRowSchema = Schema.Record(Schema.String, SqlCellSchema);

const toSqliteValue = (param: SqlParam): string | number | null | Uint8Array =>
  param instanceof ArrayBuffer ? new Uint8Array(param) : param;

const makeUserStoreMemorySql = (db: DatabaseSync): UserStoreSql => {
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

const makeAccountsMemorySql = (db: DatabaseSync): AccountsSql => {
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE devices (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE passkeys (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, device_label TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), device_id TEXT NOT NULL REFERENCES devices(id), scope TEXT NOT NULL DEFAULT 'full', created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER) STRICT;
    CREATE TABLE webauthn_challenges (id TEXT PRIMARY KEY NOT NULL, challenge TEXT NOT NULL, kind TEXT NOT NULL, user_id TEXT, expires_at INTEGER NOT NULL) STRICT;
    CREATE TABLE security_events (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, created_at INTEGER NOT NULL, detail TEXT NOT NULL) STRICT;
    CREATE TABLE watch_link_codes (code TEXT PRIMARY KEY NOT NULL, poll_secret_hash TEXT NOT NULL, device_label TEXT NOT NULL, status TEXT NOT NULL, user_id TEXT REFERENCES users(id), session_token_hash TEXT, handoff_token TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
    CREATE TABLE rate_limits (bucket_key TEXT PRIMARY KEY NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL) STRICT;
  `);
  const runStmt = (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
    Effect.try({
      try: () => {
        const stmt = db.prepare(sql);
        return stmt.columns().length > 0 ? stmt.all(...params) : (stmt.run(...params), []);
      },
      catch: (error) =>
        new AccountsStoreError({
          operation: "accounts.sqlite",
          message: String(error),
        }),
    });
  return {
    query: (sql, params = []) =>
      Effect.map(runStmt(sql, params), (rows) =>
        Arr.map(rows, (r) => (typeof r === "object" && r !== null ? { ...r } : {})),
      ),
    execute: (sql, params = []) => Effect.asVoid(runStmt(sql, params)),
    batch: (statements) =>
      Effect.forEach(statements, (statement) =>
        Effect.asVoid(runStmt(statement.sql, statement.params ?? [])),
      ).pipe(Effect.asVoid),
  };
};

const mapStoreError = <A, E>(eff: Effect.Effect<A, E>): Effect.Effect<A, InternalError> =>
  eff.pipe(Effect.mapError((error) => new InternalError({ message: String(error) })));

const JsonString = Schema.fromJsonString(Schema.Unknown);
const toJson = (value: unknown): Effect.Effect<string, Schema.SchemaError> =>
  Schema.encodeUnknownEffect(JsonString)(value);

const wave3SampleForSecond = (
  second: number,
  durationSec: number,
): { readonly speed: number; readonly power: number; readonly hr: number } => {
  if (second < 60) {
    return { speed: 2.5, power: 210, hr: 132 };
  }
  if (second > durationSec - 60) {
    return { speed: 2.0, power: 190, hr: 128 };
  }
  return { speed: 4.0, power: 300, hr: 162 };
};

const makeSyntheticColumns = (durationSec: number): RunSampleColumnsDocument => {
  const elapsedSec: Array<number> = [];
  const powerW: Array<number | null> = [];
  const heartRateBpm: Array<number | null> = [];
  const speedMps: Array<number | null> = [];
  const cadenceSpm: Array<number | null> = [];
  const altitudeM: Array<number | null> = [];
  const distanceM: Array<number | null> = [];
  const lat: Array<number | null> = [];
  const lon: Array<number | null> = [];

  let dist = 0;
  for (let i = 0; i <= durationSec; i += 1) {
    const sample = wave3SampleForSecond(i, durationSec);
    if (i > 0) {
      dist += sample.speed;
    }
    elapsedSec.push(i);
    powerW.push(sample.power);
    heartRateBpm.push(sample.hr);
    speedMps.push(sample.speed);
    cadenceSpm.push(180);
    altitudeM.push(10 + i * 0.05);
    distanceM.push(Math.round(dist * 10) / 10);
    lat.push(52.37 + i * 0.00001);
    lon.push(4.89 + i * 0.00001);
  }
  return {
    elapsedSec,
    powerW,
    heartRateBpm,
    speedMps,
    cadenceSpm,
    altitudeM,
    distanceM,
    lat,
    lon,
  };
};

describe("Wave 3 API: Run trim/restore/export, Training Plan persistence, and Account lifecycle", () => {
  it.effect("trims, validates bounds, restores, and exports a recorded run", () =>
    Effect.gen(function* () {
      const userDb = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const sql = makeUserStoreMemorySql(userDb);
      const objects = new Map<string, Uint8Array>();

      const columns = makeSyntheticColumns(360);
      const initialSummary = summarizeRunColumns(columns, { durationSec: 360 });
      const encoded = yield* encodeSampleColumns(columns);
      const originalFitBytes = new Uint8Array([0x0e, 0x10, 0x2e, 0x46, 0x49, 0x54]);
      const sampleKey = "user-1/runs/run-trim-1/samples.bin";
      const originalKey = "user-1/runs/run-trim-1/original.fit";
      objects.set(sampleKey, encoded.bytes);
      objects.set(originalKey, originalFitBytes);

      yield* recordRun(sql, {
        id: "run-trim-1",
        sourceId: "fit:trim:1",
        filename: "morning tempo.fit",
        startedAt: Date.parse("2026-12-10T07:00:00.000Z"),
        durationSec: 330,
        distanceM: initialSummary.distanceM,
        averagePowerW: 280,
        maxPowerW: initialSummary.maxPowerW,
        averageHeartRateBpm: initialSummary.averageHeartRateBpm,
        maxHeartRateBpm: initialSummary.maxHeartRateBpm,
        averageSpeedMps: 3.9,
        averageCadenceSpm: initialSummary.averageCadenceSpm,
        elevationGainM: 6,
        strydCpWatts: 290,
        signature64: {
          paceSecPerKm: Arr.fromIterable(initialSummary.signature64.paceSecPerKm),
          heartRateBpm: Arr.fromIterable(initialSummary.signature64.heartRateBpm),
        },
        bestPowers: initialSummary.bestPowers,
        powerW: columns.powerW,
        sampleObjectKey: sampleKey,
        sampleSha256: encoded.sha256,
        originalObjectKey: originalKey,
        originalSha256: "orig-sha-1",
      });

      const backend: ApiBackend = {
        auth: {
          secureCookie: false,
          beginRegister: () => Effect.fail(new InternalError({ message: "unused" })),
          completeRegister: () => Effect.fail(new InternalError({ message: "unused" })),
          beginLogin: Effect.fail(new InternalError({ message: "unused" })),
          completeLogin: () => Effect.fail(new InternalError({ message: "unused" })),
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
          logoutSession: () => Effect.void,
          createWatchCode: () => Effect.fail(new InternalError({ message: "unused" })),
          claimWatchCode: () => Effect.fail(new InternalError({ message: "unused" })),
          pollWatchCode: () => Effect.fail(new InternalError({ message: "unused" })),
          listSessions: () => Effect.succeed([]),
          revokeSession: () => Effect.fail(new InternalError({ message: "unused" })),
          revokeNonCurrentSessionsForDeletion: () => Effect.void,
        },
        putRunObjectCreateOnly: (key, bytes) =>
          Effect.sync(() => {
            if (!objects.has(key)) {
              objects.set(key, bytes);
            }
          }),
        getRunObject: (key) => Effect.succeed(objects.get(key) ?? null),
        deleteRunObject: (key) =>
          Effect.sync(() => {
            objects.delete(key);
          }),
        recordRun: (_u, input) => mapStoreError(recordRun(sql, input)),
        recordWatchRecording: (_u, input) => mapStoreError(recordWatchRecording(sql, input)),
        listRuns: () => mapStoreError(listRuns(sql)),
        getRun: (_u, runId) => mapStoreError(getRun(sql, runId)),
        updateRun: (_u, runId, patch) => mapStoreError(updateRun(sql, runId, patch)),
        deleteRun: (_u, runId) => mapStoreError(deleteRun(sql, runId)),
        getFitnessReport: () => mapStoreError(getFitnessReport(sql)),
        getRecords: (_u, year) => mapStoreError(getRecords(sql, year)),
        listShoes: () => mapStoreError(listShoes(sql)),
        createShoe: (_u, id, input) => mapStoreError(createShoe(sql, id, input)),
        updateShoe: (_u, shoeId, patch) => mapStoreError(updateShoe(sql, shoeId, patch)),
        listRoutes: () => mapStoreError(listRoutes(sql)),
        createRoute: (_u, id, input) => mapStoreError(createRoute(sql, id, input)),
        deleteRoute: (_u, routeId) => mapStoreError(deleteRoute(sql, routeId)),
        listStretches: () => mapStoreError(listStretches(sql)),
        createStretch: (_u, id, input) => mapStoreError(createStretch(sql, id, input)),
        getSettings: () => mapStoreError(getSettings(sql)),
        updateSettings: (_u, patch) => mapStoreError(updateSettings(sql, patch)),
        applyRunMetricsUpdate: (_u, runId, update) =>
          mapStoreError(applyRunMetricsUpdate(sql, runId, update)),
        getPlan: () => mapStoreError(getPlan(sql)),
        putPlan: (_u, input, nowMs) => mapStoreError(putPlan(sql, input, nowMs)),
        getAccountDeletion: () => mapStoreError(getAccountDeletion(sql)),
        setAccountDeletion: (_u, scheduledForMs, nowMs) =>
          mapStoreError(setAccountDeletion(sql, scheduledForMs, nowMs)),
      };

      const app = HttpRouter.toWebHandler(
        makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const authHeaders = {
        authorization: "Bearer full-token",
        "content-type": "application/json",
      };

      // Initial detail shows trim: null, canRestore: false
      const initialRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/runs/run-trim-1", { headers: authHeaders })),
      );
      expect(initialRes.status).toBe(200);
      const initialDetail = yield* Schema.decodeUnknownEffect(RunDetailDocument)(
        yield* Effect.promise(() => initialRes.json()),
      );
      expect(initialDetail.trim).toBeNull();
      expect(initialDetail.canRestore).toBe(false);
      const initialLoad = initialDetail.run.load ?? 0;
      expect(initialLoad).toBeGreaterThan(0);

      // Restoring an untrimmed run is a no-op and preserves exact imported totals
      const noopRestoreRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/restore", {
            method: "POST",
            headers: authHeaders,
          }),
        ),
      );
      expect(noopRestoreRes.status).toBe(200);
      const noopRestoredDetail = yield* Schema.decodeUnknownEffect(RunDetailDocument)(
        yield* Effect.promise(() => noopRestoreRes.json()),
      );
      expect(noopRestoredDetail.run.durationSec).toBe(330);
      expect(noopRestoredDetail.run.averagePowerW).toBe(280);
      expect(noopRestoredDetail.run.elevationGainM).toBe(6);
      expect(noopRestoredDetail.run.averageSpeedMps).toBe(3.9);

      // Invalid trim range (< 10s kept) -> 400
      const shortBody = yield* toJson({ startSec: 100, endSec: 105 });
      const shortRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/trim", {
            method: "POST",
            headers: authHeaders,
            body: shortBody,
          }),
        ),
      );
      expect(shortRes.status).toBe(400);

      // Out-of-bounds trim range -> 400
      const oobBody = yield* toJson({ startSec: 0, endSec: 500 });
      const oobRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/trim", {
            method: "POST",
            headers: authHeaders,
            body: oobBody,
          }),
        ),
      );
      expect(oobRes.status).toBe(400);

      // Valid trim [60, 300] -> 200 with recomputed metrics and load
      const trimBody = yield* toJson({ startSec: 60, endSec: 300 });
      const trimRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/trim", {
            method: "POST",
            headers: authHeaders,
            body: trimBody,
          }),
        ),
      );
      expect(trimRes.status).toBe(200);
      const trimmedDetail = yield* Schema.decodeUnknownEffect(RunDetailDocument)(
        yield* Effect.promise(() => trimRes.json()),
      );
      expect(trimmedDetail.trim).toEqual({ startSec: 60, endSec: 300 });
      expect(trimmedDetail.canRestore).toBe(true);
      expect(trimmedDetail.run.durationSec).toBe(240);
      expect(trimmedDetail.run.averagePowerW).toBe(300);
      expect(trimmedDetail.run.averageHeartRateBpm).toBe(162);
      expect(trimmedDetail.run.load).toBeDefined();
      expect(trimmedDetail.run.load ?? 0).toBeLessThan(initialLoad);

      // Export returns original untouched FIT bytes with Content-Type and Content-Disposition
      const exportRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/export", { headers: authHeaders }),
        ),
      );
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get("content-type")).toBe("application/vnd.ant.fit");
      expect(exportRes.headers.get("content-disposition")).toBe(
        'attachment; filename="morning_tempo.fit"',
      );
      const exportedBytes = new Uint8Array(yield* Effect.promise(() => exportRes.arrayBuffer()));
      expect(Array.from(exportedBytes)).toEqual(Array.from(originalFitBytes));

      // Restore clears trim and restores original duration and load
      const restoreRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/run-trim-1/restore", {
            method: "POST",
            headers: authHeaders,
          }),
        ),
      );
      expect(restoreRes.status).toBe(200);
      const restoredDetail = yield* Schema.decodeUnknownEffect(RunDetailDocument)(
        yield* Effect.promise(() => restoreRes.json()),
      );
      expect(restoredDetail.trim).toBeNull();
      expect(restoredDetail.canRestore).toBe(false);
      expect(restoredDetail.run.durationSec).toBe(330);
      expect(restoredDetail.run.averagePowerW).toBe(280);
      expect(restoredDetail.run.elevationGainM).toBe(6);
      expect(restoredDetail.run.averageSpeedMps).toBe(3.9);
      expect(restoredDetail.run.load).toBeCloseTo(initialLoad, 1);
    }).pipe(Effect.scoped),
  );

  it.live("persists training plan round-trip and manages account lifecycle", () =>
    Effect.gen(function* () {
      const userDb = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const accountsDb = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (opened) => Effect.sync(() => opened.close()),
      );
      const userSql = makeUserStoreMemorySql(userDb);
      const accountsSql = makeAccountsMemorySql(accountsDb);

      const nowMs = yield* Clock.currentTimeMillis;
      const expiresAt = nowMs + 30 * 24 * 60 * 60 * 1000;
      const webTokenHash = yield* sha256HexString("web-token-1");
      const phoneTokenHash = yield* sha256HexString("phone-token-2");
      const watchTokenHash = yield* sha256HexString("watch-token-3");

      yield* accountsSql.batch([
        { sql: "INSERT INTO users (id, created_at) VALUES (?, ?)", params: ["user-1", nowMs] },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, 'web', ?)",
          params: ["dev-web", "user-1", "MacBook Safari", nowMs - 3000],
        },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, 'web', ?)",
          params: ["dev-phone", "user-1", "iPhone 16 Pro", nowMs - 2000],
        },
        {
          sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, ?, 'watch', ?)",
          params: ["dev-watch", "user-1", "Apple Watch Ultra", nowMs - 1000],
        },
        {
          sql: "INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 'full', ?, ?, NULL)",
          params: [webTokenHash, "user-1", "dev-web", nowMs - 3000, expiresAt],
        },
        {
          sql: "INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 'full', ?, ?, NULL)",
          params: [phoneTokenHash, "user-1", "dev-phone", nowMs - 2000, expiresAt],
        },
        {
          sql: "INSERT INTO sessions (token_hash, user_id, device_id, scope, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 'watch', ?, ?, NULL)",
          params: [watchTokenHash, "user-1", "dev-watch", nowMs - 1000, expiresAt],
        },
      ]);

      const auth = makePasskeyAuthService(accountsSql, {
        rpId: "localhost",
        rpName: "Leveret",
        origins: ["http://localhost"],
        secureCookie: false,
      });

      const backend: ApiBackend = {
        auth,
        putRunObjectCreateOnly: () => Effect.void,
        getRunObject: () => Effect.succeed(null),
        deleteRunObject: () => Effect.void,
        recordRun: (_u, input) => mapStoreError(recordRun(userSql, input)),
        recordWatchRecording: (_u, input) => mapStoreError(recordWatchRecording(userSql, input)),
        listRuns: () => mapStoreError(listRuns(userSql)),
        getRun: (_u, runId) => mapStoreError(getRun(userSql, runId)),
        updateRun: (_u, runId, patch) => mapStoreError(updateRun(userSql, runId, patch)),
        deleteRun: (_u, runId) => mapStoreError(deleteRun(userSql, runId)),
        getFitnessReport: () => mapStoreError(getFitnessReport(userSql)),
        getRecords: (_u, year) => mapStoreError(getRecords(userSql, year)),
        listShoes: () => mapStoreError(listShoes(userSql)),
        createShoe: (_u, id, input) => mapStoreError(createShoe(userSql, id, input)),
        updateShoe: (_u, shoeId, patch) => mapStoreError(updateShoe(userSql, shoeId, patch)),
        listRoutes: () => mapStoreError(listRoutes(userSql)),
        createRoute: (_u, id, input) => mapStoreError(createRoute(userSql, id, input)),
        deleteRoute: (_u, routeId) => mapStoreError(deleteRoute(userSql, routeId)),
        listStretches: () => mapStoreError(listStretches(userSql)),
        createStretch: (_u, id, input) => mapStoreError(createStretch(userSql, id, input)),
        getSettings: () => mapStoreError(getSettings(userSql)),
        updateSettings: (_u, patch) => mapStoreError(updateSettings(userSql, patch)),
        applyRunMetricsUpdate: (_u, runId, update) =>
          mapStoreError(applyRunMetricsUpdate(userSql, runId, update)),
        getPlan: () => mapStoreError(getPlan(userSql)),
        putPlan: (_u, input, ts) => mapStoreError(putPlan(userSql, input, ts)),
        getAccountDeletion: () => mapStoreError(getAccountDeletion(userSql)),
        setAccountDeletion: (_u, scheduledForMs, ts) =>
          mapStoreError(setAccountDeletion(userSql, scheduledForMs, ts)),
      };

      const app = HttpRouter.toWebHandler(
        makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));

      const webHeaders = {
        authorization: "Bearer web-token-1",
        "content-type": "application/json",
      };

      // 1. Plan GET initially returns null
      const emptyPlanRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/plan", { headers: webHeaders })),
      );
      expect(emptyPlanRes.status).toBe(200);
      const emptyPlan = yield* Schema.decodeUnknownEffect(TrainingPlanDocument)(
        yield* Effect.promise(() => emptyPlanRes.json()),
      );
      expect(emptyPlan.plan).toBeNull();

      // 2. Plan PUT persists 12-week schedule & adaptations and round-trips
      const planBody = yield* toJson({
        goalRace: {
          name: "Rotterdam Marathon",
          date: "2027-04-11",
          distanceKm: 42.195,
          targetMinSec: 10200,
          targetMaxSec: 10500,
        },
        blockWeeks: [
          {
            weekNumber: 1,
            startDate: "2027-01-18",
            phase: "base",
            loadBudget: 320,
            longRunKm: 20,
            isDeload: false,
            isBRace: false,
          },
          {
            weekNumber: 12,
            startDate: "2027-04-05",
            phase: "race",
            loadBudget: 180,
            longRunKm: 42.2,
            isDeload: false,
            isBRace: false,
          },
        ],
        adaptations: [
          {
            id: "adapt-1",
            kind: "vacation",
            startDate: "2027-02-01",
            endDate: "2027-02-07",
            capacityPct: 60,
            note: "Alps week",
          },
        ],
      });
      const putPlanRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/plan", {
            method: "PUT",
            headers: webHeaders,
            body: planBody,
          }),
        ),
      );
      expect(putPlanRes.status).toBe(200);
      const savedPlan = yield* Schema.decodeUnknownEffect(TrainingPlanDocument)(
        yield* Effect.promise(() => putPlanRes.json()),
      );
      expect(savedPlan.plan?.goalRace?.name).toBe("Rotterdam Marathon");
      expect(savedPlan.plan?.blockWeeks).toHaveLength(2);
      expect(savedPlan.plan?.adaptations).toHaveLength(1);

      const getPlanRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/plan", { headers: webHeaders })),
      );
      const fetchedPlan = yield* Schema.decodeUnknownEffect(TrainingPlanDocument)(
        yield* Effect.promise(() => getPlanRes.json()),
      );
      expect(fetchedPlan.plan?.goalRace?.name).toBe("Rotterdam Marathon");

      // 3. Account sessions list, refuse current revocation, revoke phone session
      const sessionsRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/account/sessions", { headers: webHeaders })),
      );
      expect(sessionsRes.status).toBe(200);
      const sessionsDoc = yield* Schema.decodeUnknownEffect(AccountSessionsDocument)(
        yield* Effect.promise(() => sessionsRes.json()),
      );
      expect(sessionsDoc.sessions).toHaveLength(3);
      expect(
        Option.getOrUndefined(Arr.findFirst(sessionsDoc.sessions, (s) => s.id === "dev-web"))
          ?.current,
      ).toBe(true);
      expect(
        Option.getOrUndefined(Arr.findFirst(sessionsDoc.sessions, (s) => s.id === "dev-watch"))
          ?.scope,
      ).toBe("watch");

      const revokeSelfRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/account/sessions/dev-web", {
            method: "DELETE",
            headers: webHeaders,
          }),
        ),
      );
      expect(revokeSelfRes.status).toBe(400);

      const revokePhoneRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/account/sessions/dev-phone", {
            method: "DELETE",
            headers: webHeaders,
          }),
        ),
      );
      expect(revokePhoneRes.status).toBe(200);
      const revokedDoc = yield* Schema.decodeUnknownEffect(RevokeSessionResponse)(
        yield* Effect.promise(() => revokePhoneRes.json()),
      );
      expect(revokedDoc.revokedSessionId).toBe("dev-phone");

      // Revoked phone token is now rejected (401)
      const phoneAuthRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/account/sessions", {
            headers: { authorization: "Bearer phone-token-2" },
          }),
        ),
      );
      expect(phoneAuthRes.status).toBe(401);

      // 4. Account export includes plan, settings, shoes, routes, stretches, runs (no secrets)
      const exportRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/account/export", { headers: webHeaders })),
      );
      expect(exportRes.status).toBe(200);
      const exportRawText = yield* Effect.promise(() => exportRes.text());
      expect(exportRawText).not.toContain(webTokenHash);
      expect(exportRawText).not.toContain("web-token-1");
      const exportDoc = yield* Schema.decodeEffect(Schema.fromJsonString(AccountExportDocument))(
        exportRawText,
      );
      expect(exportDoc.plan?.goalRace?.name).toBe("Rotterdam Marathon");
      expect(exportDoc.settings.distanceUnit).toBe("km");

      // 5. Account deletion status, schedule (14d + revokes watch/non-current), and cancel
      const delGetRes = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/account/deletion", { headers: webHeaders })),
      );
      const delGet = yield* Schema.decodeUnknownEffect(AccountDeletionStatus)(
        yield* Effect.promise(() => delGetRes.json()),
      );
      expect(delGet.scheduledFor).toBeNull();
      expect(delGet.counts.sessions).toBe(2); // web + watch

      const delPostRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/account/deletion", {
            method: "POST",
            headers: webHeaders,
          }),
        ),
      );
      expect(delPostRes.status).toBe(200);
      const delPost = yield* Schema.decodeUnknownEffect(AccountDeletionStatus)(
        yield* Effect.promise(() => delPostRes.json()),
      );
      expect(delPost.scheduledFor).not.toBeNull();
      const scheduledMs = Date.parse(delPost.scheduledFor ?? "");
      const deltaDays = (scheduledMs - nowMs) / (24 * 60 * 60 * 1000);
      expect(deltaDays).toBeGreaterThan(13.9);
      expect(deltaDays).toBeLessThan(14.1);
      // Watch session was immediately revoked, leaving only current web session
      expect(delPost.counts.sessions).toBe(1);

      const watchCheckRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/runs/next", {
            headers: { authorization: "Bearer watch-token-3" },
          }),
        ),
      );
      expect(watchCheckRes.status).toBe(401);

      const delCancelRes = yield* Effect.promise(() =>
        app.handler(
          new Request("http://localhost/account/deletion", {
            method: "DELETE",
            headers: webHeaders,
          }),
        ),
      );
      expect(delCancelRes.status).toBe(200);
      const delCancel = yield* Schema.decodeUnknownEffect(AccountDeletionStatus)(
        yield* Effect.promise(() => delCancelRes.json()),
      );
      expect(delCancel.scheduledFor).toBeNull();
    }).pipe(Effect.scoped),
  );
});

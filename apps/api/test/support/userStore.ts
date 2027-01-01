/**
 * A `UserStore` on an in-memory `node:sqlite` database, and an API backend
 * on it for route tests. `TOKENS` holds the bearer tokens of the test users.
 */
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import { PREDICTION_MODEL, type PredictionModel } from "@leveret/models/Prediction";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Str from "effect/String";
import { DatabaseSync } from "node:sqlite";
import type { ApiBackend } from "../../src/http/backend.ts";
import { makeStoreBackend } from "../../src/http/storeBackend.ts";
import { noMapTiles } from "../../src/maps/backend.ts";
import { noRoutePack } from "../../src/maps/routePack/service.ts";
import { makeRouteService } from "../../src/routing/service.ts";
import { refuseWhenClosed } from "../../src/userStore/closed.ts";
import { updateSettings } from "../../src/userStore/entities.ts";
import { makeUserStoreOperations } from "../../src/userStore/operations.ts";
import {
  type PlanWriteError,
  type SqlParam,
  type SqlRow,
  type StaleZoneFillError,
  type StoredSettings,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "../../src/userStore/schema.ts";
import type { StoreAlarm } from "../../src/userStore/storeAlarm.ts";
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
            db.exec(depth === 1 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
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

const memoryAlarm = (): StoreAlarm<never> => {
  let atMs: number | null = null;
  return {
    get: Effect.sync(() => atMs),
    set: (nextMs) =>
      Effect.sync(() => {
        atMs = nextMs;
      }),
  };
};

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
  const alarms = new Map<string, StoreAlarm<never>>();
  const alarmOf = (userId: string): StoreAlarm<never> => {
    const existing = alarms.get(userId);
    if (existing !== undefined) {
      return existing;
    }
    const created = memoryAlarm();
    alarms.set(userId, created);
    return created;
  };
  return {
    ...accountParts,
    ...makeStoreBackend(
      (userId) => {
        const raw = openStoreOf(userId);
        return makeUserStoreOperations({
          store: raw,
          sql: refuseWhenClosed(raw),
          alarm: alarmOf(userId),
          deleteAlarm: Effect.void,
          readObject: (key) => Effect.sync(() => objects.get(key) ?? null),
          removeObject: (key) =>
            Effect.sync(() => {
              objects.delete(key);
              deletedKeys?.push(key);
            }),
          model,
        });
      },
      (effect) => effect,
    ),
    tiles: noMapTiles,
    routePack: noRoutePack,
    routing: makeRouteService({ valhalla: null }),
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
  };
};

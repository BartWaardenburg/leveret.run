import { ConflictError, InternalError } from "@leveret/contract/Errors";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import {
  type AccountPurgeBackend,
  dequeueAccountDeletion,
  enqueueAccountDeletion,
  PURGE_SETTLE_MS,
  runAccountPurge,
} from "../src/account/purge.ts";
import { type AccountsSql, type AccountsStoreError, findActiveSession } from "../src/auth/store.ts";
import { makeMcpTokenService } from "../src/mcp/tokens.ts";
import { makeAccountsSql, openAccountsDb } from "./support/accounts.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const REQUESTED_MS = Date.UTC(2026, 11, 1);
const DUE_MS = REQUESTED_MS + 30 * DAY_MS;
const SETTLED_MS = DUE_MS + PURGE_SETTLE_MS;
const FAR_FUTURE_MS = Date.UTC(2030, 0, 1);

/** Fake R2 and user stores that record what the purge removes. */
interface PurgeWorld {
  readonly backend: AccountPurgeBackend;
  readonly objects: Set<string>;
  readonly deletion: Map<string, number | null>;
  readonly closed: Map<string, number>;
  readonly purgedStores: Array<string>;
  failStorePurges: number;
  /** Runs once after each `getAccountDeletion`, as a request that lands before the claim. */
  afterDeletionRead: (userId: string) => Effect.Effect<void, AccountsStoreError | InternalError>;
  /** Runs after each R2 list, as an upload that lands after the enumeration. */
  afterList: (prefix: string) => void;
}

const makeWorld = (sql: AccountsSql): PurgeWorld => {
  const objects = new Set<string>();
  const deletion = new Map<string, number | null>();
  const closed = new Map<string, number>();
  const purgedStores: Array<string> = [];
  const world: PurgeWorld = {
    objects,
    deletion,
    closed,
    purgedStores,
    failStorePurges: 0,
    afterDeletionRead: () => Effect.void,
    afterList: () => undefined,
    backend: {
      sql,
      getAccountDeletion: (userId) =>
        Effect.gen(function* () {
          const state = {
            scheduledForMs: deletion.get(userId) ?? null,
            counts: { runs: 0, routes: 0, stretches: 0, shoes: 0, workouts: 0, scheduledRuns: 0 },
          };
          yield* world
            .afterDeletionRead(userId)
            .pipe(Effect.mapError((error) => new InternalError({ message: String(error) })));
          return state;
        }),
      closeDueUserStore: (userId, nowMs) =>
        Effect.sync(() => {
          const scheduledForMs = deletion.get(userId) ?? null;
          const isDue = scheduledForMs !== null && scheduledForMs <= nowMs;
          const closedAt = closed.get(userId) ?? (isDue ? nowMs : null);
          if (closedAt !== null) {
            closed.set(userId, closedAt);
          }
          return closedAt;
        }),
      purgeUserStore: (userId) =>
        Effect.suspend(() => {
          if (world.failStorePurges > 0) {
            world.failStorePurges -= 1;
            return Effect.fail(new InternalError({ message: "The user store is unavailable." }));
          }
          purgedStores.push(userId);
          return Effect.succeed({ runs: 2 });
        }),
      listObjectKeys: (prefix) =>
        Effect.sync(() => {
          const keys = Arr.filter(Arr.fromIterable(objects), Str.startsWith(prefix));
          world.afterList(prefix);
          return keys;
        }),
      deleteObjects: (keys) =>
        Effect.sync(() => {
          for (const key of keys) {
            objects.delete(key);
          }
        }),
    },
  };
  return world;
};

const seedUser = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<void, AccountsStoreError | ConflictError | InternalError> =>
  Effect.gen(function* () {
    yield* sql.batch([
      { sql: "INSERT INTO users (id, created_at) VALUES (?, ?)", params: [userId, 1] },
      {
        sql: "INSERT INTO devices (id, user_id, label, kind, created_at) VALUES (?, ?, 'Phone', 'web', 1)",
        params: [`${userId}-device`, userId],
      },
      {
        sql: "INSERT INTO passkeys (id, user_id, public_key, counter, transports, device_label, created_at) VALUES (?, ?, 'pk', 0, '[]', 'Phone', 1)",
        params: [`${userId}-passkey`, userId],
      },
      {
        sql: "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES (?, ?, ?, 1, ?)",
        params: [`${userId}-session`, userId, `${userId}-device`, FAR_FUTURE_MS],
      },
      {
        sql: "INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?, 1, 1)",
        params: [`watch-claim:user:${userId}`],
      },
      {
        sql: "INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?, 1, 1)",
        params: [`passkey-check:user:${userId}`],
      },
    ]);
    const tokens = makeMcpTokenService(sql);
    const created = yield* tokens.create(userId, "Desk", ["read_runs"]);
    yield* tokens.recordCall(
      { tokenId: created.token.id, userId, scopes: ["read_runs"] },
      "list_runs",
      "ok",
    );
  });

const ACCOUNT_TABLES = [
  ["users", "id"],
  ["devices", "user_id"],
  ["passkeys", "user_id"],
  ["sessions", "user_id"],
  ["security_events", "user_id"],
  ["mcp_tokens", "user_id"],
  ["mcp_audit", "user_id"],
] as const;

/** The number of rows per accounts table that belong to `userId`. */
const rowCounts = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<Readonly<Record<string, unknown>>, AccountsStoreError> =>
  Effect.gen(function* () {
    const counts: Record<string, unknown> = {};
    for (const [table, column] of ACCOUNT_TABLES) {
      const [row] = yield* sql.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, [
        userId,
      ]);
      counts[table] = row?.["n"];
    }
    const [limits] = yield* sql.query(
      "SELECT COUNT(*) AS n FROM rate_limits WHERE bucket_key LIKE ?",
      [`%:user:${userId}`],
    );
    counts["rate_limits"] = limits?.["n"];
    return counts;
  });

const EMPTY_COUNTS = {
  users: 0,
  devices: 0,
  passkeys: 0,
  sessions: 0,
  security_events: 0,
  mcp_tokens: 0,
  mcp_audit: 0,
  rate_limits: 0,
};

const EMPTY_REPORT = {
  purged: [],
  claimed: [],
  cancelled: [],
  deferred: [],
  swept: [],
  failed: [],
};

const setup = Effect.gen(function* () {
  const sql = makeAccountsSql(yield* openAccountsDb);
  const world = makeWorld(sql);
  for (const userId of ["user-1", "user-2"]) {
    yield* seedUser(sql, userId);
    world.objects.add(`${userId}/runs/run_a/original.fit`);
    world.objects.add(`${userId}/runs/run_a/samples.bin`);
    world.objects.add(`${userId}/runs/run_b/samples.bin`);
  }
  world.deletion.set("user-1", DUE_MS);
  yield* enqueueAccountDeletion(sql, "user-1", DUE_MS, REQUESTED_MS);
  return { sql, world };
});

/** A file of `user-1` that a slow write adds. */
const LATE_OBJECT = "user-1/runs/run_late/samples.bin";

/** Records purges that ended at `REQUESTED_MS`. */
const addPurges = (sql: AccountsSql, userIds: ReadonlyArray<string>) =>
  sql.batch(
    Arr.map(userIds, (userId) => ({
      sql: "INSERT INTO account_purges VALUES (?, 1, ?, 0)",
      params: [userId, REQUESTED_MS],
    })),
  );

const queue = (sql: AccountsSql) =>
  sql.query("SELECT user_id, scheduled_for, status FROM account_deletion_queue");

const userObjects = (world: PurgeWorld, userId: string): ReadonlyArray<string> =>
  Arr.filter(Arr.fromIterable(world.objects), Str.startsWith(`${userId}/`));

describe("the scheduled account purge", () => {
  it.effect("purges nothing before the grace period ends", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;

      const report = yield* runAccountPurge(world.backend, DUE_MS - 1);

      expect(report).toEqual(EMPTY_REPORT);
      expect(world.objects.size).toBe(6);
      expect(world.purgedStores).toEqual([]);
      expect((yield* rowCounts(sql, "user-1"))["users"]).toBe(1);
      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS, status: "scheduled" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("claims and locks a due account, then deletes its data after the settle time", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      const before = yield* rowCounts(sql, "user-2");

      const claimRun = yield* runAccountPurge(world.backend, DUE_MS);
      expect(claimRun).toEqual({ ...EMPTY_REPORT, claimed: ["user-1"] });
      expect(world.objects.size).toBe(6);
      expect(world.purgedStores).toEqual([]);
      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS, status: "purging" },
      ]);
      expect(
        yield* sql.query("SELECT revoked_at FROM mcp_tokens WHERE user_id = 'user-1'"),
      ).toEqual([{ revoked_at: DUE_MS }]);

      const early = yield* runAccountPurge(world.backend, SETTLED_MS - 1);
      expect(early).toEqual({ ...EMPTY_REPORT, deferred: ["user-1"] });
      expect(world.objects.size).toBe(6);

      const report = yield* runAccountPurge(world.backend, SETTLED_MS);

      expect(report).toEqual({ ...EMPTY_REPORT, purged: ["user-1"] });
      expect(Arr.sort(Arr.fromIterable(world.objects), Str.Order)).toEqual([
        "user-2/runs/run_a/original.fit",
        "user-2/runs/run_a/samples.bin",
        "user-2/runs/run_b/samples.bin",
      ]);
      expect(world.purgedStores).toEqual(["user-1"]);
      expect(yield* rowCounts(sql, "user-1")).toEqual(EMPTY_COUNTS);
      expect(yield* rowCounts(sql, "user-2")).toEqual(before);
      expect(yield* sql.query("SELECT * FROM account_purges")).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS, completed_at: SETTLED_MS, objects_deleted: 3 },
      ]);
      expect(yield* queue(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses every session of a claimed account, also a login after the claim", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      const nowMs = DUE_MS + 1;
      expect(yield* findActiveSession(sql, "user-1-session", nowMs)).not.toBeNull();

      yield* runAccountPurge(world.backend, DUE_MS);
      yield* sql.execute(
        "INSERT INTO sessions (token_hash, user_id, device_id, created_at, expires_at) VALUES ('user-1-late', 'user-1', 'user-1-device', ?, ?)",
        [nowMs, FAR_FUTURE_MS],
      );

      expect(yield* findActiveSession(sql, "user-1-session", nowMs)).toBeNull();
      expect(yield* findActiveSession(sql, "user-1-late", nowMs)).toBeNull();
      expect(yield* findActiveSession(sql, "user-2-session", nowMs)).not.toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("does nothing on a repeat run after a completed purge", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      yield* runAccountPurge(world.backend, SETTLED_MS);

      const repeat = yield* runAccountPurge(world.backend, SETTLED_MS + DAY_MS);

      expect(repeat).toEqual(EMPTY_REPORT);
      expect(world.purgedStores).toEqual(["user-1"]);
      expect(yield* sql.query("SELECT user_id, completed_at FROM account_purges")).toEqual([
        { user_id: "user-1", completed_at: SETTLED_MS },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("removes a cancelled deletion from the queue and keeps the account", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      world.deletion.set("user-1", null);

      const report = yield* runAccountPurge(world.backend, DUE_MS);

      expect(report).toEqual({ ...EMPTY_REPORT, cancelled: ["user-1"] });
      expect(world.objects.size).toBe(6);
      expect((yield* rowCounts(sql, "user-1"))["users"]).toBe(1);
      expect(yield* queue(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("defers an account whose deletion moved to a later time", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      world.deletion.set("user-1", DUE_MS + 5 * DAY_MS);

      const report = yield* runAccountPurge(world.backend, DUE_MS);

      expect(report).toEqual({ ...EMPTY_REPORT, deferred: ["user-1"] });
      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS + 5 * DAY_MS, status: "scheduled" },
      ]);
      expect(world.purgedStores).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the time of a schedule that lands while a run moves the row", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      const latestMs = DUE_MS + 14 * DAY_MS;
      world.deletion.set("user-1", DUE_MS + 5 * DAY_MS);
      world.afterDeletionRead = (userId) =>
        enqueueAccountDeletion(sql, userId, latestMs, DUE_MS).pipe(
          Effect.mapError((error) => new InternalError({ message: error.message })),
        );

      yield* runAccountPurge(world.backend, DUE_MS);

      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: latestMs, status: "scheduled" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the account when a cancel lands between the state read and the claim", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      world.afterDeletionRead = (userId) =>
        Effect.gen(function* () {
          world.deletion.set(userId, null);
          yield* dequeueAccountDeletion(sql, userId, DUE_MS);
        });

      const report = yield* runAccountPurge(world.backend, DUE_MS);
      world.afterDeletionRead = () => Effect.void;
      const later = yield* runAccountPurge(world.backend, SETTLED_MS);

      expect(report).toEqual({ ...EMPTY_REPORT, deferred: ["user-1"] });
      expect(later).toEqual(EMPTY_REPORT);
      expect(world.objects.size).toBe(6);
      expect(world.purgedStores).toEqual([]);
      expect((yield* rowCounts(sql, "user-1"))["users"]).toBe(1);
      expect(yield* findActiveSession(sql, "user-1-session", SETTLED_MS)).not.toBeNull();
      expect(yield* queue(sql)).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the account when a new schedule lands between the state read and the claim",
    () =>
      Effect.gen(function* () {
        const { sql, world } = yield* setup;
        const movedMs = DUE_MS + 14 * DAY_MS;
        world.afterDeletionRead = (userId) =>
          Effect.gen(function* () {
            world.deletion.set(userId, movedMs);
            yield* enqueueAccountDeletion(sql, userId, movedMs, DUE_MS);
          }).pipe(Effect.mapError((error) => new InternalError({ message: error.message })));

        const report = yield* runAccountPurge(world.backend, DUE_MS);

        expect(report).toEqual({ ...EMPTY_REPORT, deferred: ["user-1"] });
        expect(yield* queue(sql)).toEqual([
          { user_id: "user-1", scheduled_for: movedMs, status: "scheduled" },
        ]);
        expect(world.objects.size).toBe(6);
        expect(yield* findActiveSession(sql, "user-1-session", DUE_MS)).not.toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect("purges an account behind more failing accounts than one run handles", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      const broken = Arr.map(Arr.range(1, 30), (index) => `broken-${index}`);
      yield* Effect.forEach(broken, (userId, index) =>
        enqueueAccountDeletion(sql, userId, REQUESTED_MS + index, REQUESTED_MS),
      );
      const backend: AccountPurgeBackend = {
        ...world.backend,
        getAccountDeletion: (userId) =>
          Arr.contains(broken, userId)
            ? Effect.fail(new InternalError({ message: "The user store is unavailable." }))
            : world.backend.getAccountDeletion(userId),
      };

      const reports = yield* Effect.forEach(Arr.range(0, 3), (hour) =>
        runAccountPurge(backend, DUE_MS + hour * HOUR_MS),
      );

      expect(Arr.flatMap(reports, ({ claimed }) => claimed)).toEqual(["user-1"]);
      expect(Arr.flatMap(reports, ({ purged }) => purged)).toEqual(["user-1"]);
      const failures = Arr.map(reports, ({ failed }) => Arr.map(failed, ({ userId }) => userId));
      expect(new Set(Arr.flatten(failures))).toEqual(new Set(broken));
      expect(Math.max(...Arr.map(failures, ({ length }) => length))).toBeLessThanOrEqual(25);
    }).pipe(Effect.scoped),
  );

  it.effect("deletes an object that an upload adds after the first R2 list", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      let uploads = 0;
      world.afterList = (prefix) => {
        if (prefix === "user-1/" && uploads === 0) {
          uploads += 1;
          world.objects.add("user-1/runs/run_late/samples.bin");
        }
      };

      const report = yield* runAccountPurge(world.backend, SETTLED_MS);

      expect(report).toEqual({ ...EMPTY_REPORT, purged: ["user-1"] });
      expect(userObjects(world, "user-1")).toEqual([]);
      expect(yield* sql.query("SELECT objects_deleted FROM account_purges")).toEqual([
        { objects_deleted: 4 },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("deletes an object that lands during the purge of the user store", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      const backend: AccountPurgeBackend = {
        ...world.backend,
        purgeUserStore: (userId) =>
          Effect.tap(world.backend.purgeUserStore(userId), () =>
            Effect.sync(() => world.objects.add(LATE_OBJECT)),
          ),
      };

      yield* runAccountPurge(backend, SETTLED_MS);

      expect(userObjects(world, "user-1")).toEqual([]);
      expect(yield* sql.query("SELECT objects_deleted FROM account_purges")).toEqual([
        { objects_deleted: 4 },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("deletes an object that lands after the purge, for 48 hours", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      yield* runAccountPurge(world.backend, SETTLED_MS);
      for (const hours of [1, 47]) {
        world.objects.add(LATE_OBJECT);
        const report = yield* runAccountPurge(world.backend, SETTLED_MS + hours * HOUR_MS);
        expect(userObjects(world, "user-1"), `${hours} hours`).toEqual([]);
        expect(report).toEqual({ ...EMPTY_REPORT, swept: ["user-1"] });
      }
      expect(userObjects(world, "user-2")).toHaveLength(3);
      expect(yield* sql.query("SELECT objects_deleted FROM account_purges")).toEqual([
        { objects_deleted: 5 },
      ]);

      const lists: Array<string> = [];
      world.afterList = (prefix) => {
        lists.push(prefix);
      };
      yield* runAccountPurge(world.backend, SETTLED_MS + 48 * HOUR_MS);
      expect(lists).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("goes on with the other purged accounts when one list fails", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* addPurges(sql, ["gone-1", "gone-2"]);
      world.objects.add("gone-2/runs/run_late/samples.bin");
      const backend: AccountPurgeBackend = {
        ...world.backend,
        listObjectKeys: (prefix) =>
          prefix === "gone-1/"
            ? Effect.fail(new InternalError({ message: "R2 is not available." }))
            : world.backend.listObjectKeys(prefix),
      };
      expect(yield* runAccountPurge(backend, REQUESTED_MS + HOUR_MS)).toEqual({
        ...EMPTY_REPORT,
        swept: ["gone-2"],
        failed: [{ userId: "gone-1", message: "R2 is not available." }],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("lists a limited number of purged accounts in one run, and each of them in time", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      const gone = Arr.map(Arr.range(1, 250), (index) => `gone-${index}`);
      yield* addPurges(sql, gone);
      const lists: Array<ReadonlyArray<string>> = [];
      for (const hour of Arr.range(1, 12)) {
        const prefixes: Array<string> = [];
        world.afterList = (prefix) => {
          prefixes.push(prefix);
        };
        yield* runAccountPurge(world.backend, REQUESTED_MS + hour * HOUR_MS);
        lists.push(prefixes);
      }
      expect(Math.max(...Arr.map(lists, ({ length }) => length))).toBeLessThanOrEqual(100);
      expect(new Set(Arr.flatten(lists))).toEqual(new Set(Arr.map(gone, (id) => `${id}/`)));
    }).pipe(Effect.scoped),
  );

  it.effect("fails and keeps the claim when R2 keeps listing new objects", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      let uploads = 0;
      world.afterList = (prefix) => {
        if (prefix === "user-1/") {
          uploads += 1;
          world.objects.add(`user-1/runs/run_${uploads}/samples.bin`);
        }
      };

      const report = yield* runAccountPurge(world.backend, SETTLED_MS);

      expect(report.purged).toEqual([]);
      expect(report.failed).toEqual([
        {
          userId: "user-1",
          message: "R2 still lists objects of the account after the last delete round.",
        },
      ]);
      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS, status: "purging" },
      ]);
      expect(yield* sql.query("SELECT user_id FROM account_purges")).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a new schedule once the purge started, and a cancel keeps the claim", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      const started = new ConflictError({
        message: "The account purge already started. The deletion can no longer change.",
      });

      yield* dequeueAccountDeletion(sql, "user-1", DUE_MS);
      expect(
        yield* Effect.result(
          enqueueAccountDeletion(sql, "user-1", DUE_MS + 9 * DAY_MS, DUE_MS + 1),
        ),
      ).toEqual(Result.fail(started));
      expect(yield* queue(sql)).toEqual([
        { user_id: "user-1", scheduled_for: DUE_MS, status: "purging" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("completes a failed purge on the next run", () =>
    Effect.gen(function* () {
      const { sql, world } = yield* setup;
      yield* runAccountPurge(world.backend, DUE_MS);
      world.failStorePurges = 1;

      const first = yield* runAccountPurge(world.backend, SETTLED_MS);
      expect(first.purged).toEqual([]);
      expect(first.failed).toEqual([
        { userId: "user-1", message: "The user store is unavailable." },
      ]);
      expect((yield* rowCounts(sql, "user-1"))["users"]).toBe(1);
      expect(userObjects(world, "user-1")).toEqual([]);

      const second = yield* runAccountPurge(world.backend, SETTLED_MS + 1);
      expect(second.purged).toEqual(["user-1"]);
      expect(yield* rowCounts(sql, "user-1")).toEqual(EMPTY_COUNTS);
      expect(yield* sql.query("SELECT objects_deleted FROM account_purges")).toEqual([
        { objects_deleted: 0 },
      ]);
    }).pipe(Effect.scoped),
  );
});

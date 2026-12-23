/**
 * The scheduled purge of deleted accounts (ADR 0009, ADR 0012). A scheduled
 * deletion adds the account to `account_deletion_queue` in D1. The hourly
 * cron of the API Worker purges each account whose grace period ended in
 * two runs:
 *
 * 1. The first run claims the queue row with one conditional UPDATE. The
 *    claim fails when a cancel or a new schedule changed the row first.
 *    The run then revokes every session, Watch code, and MCP token, and
 *    `findActiveSession` refuses each session of a claimed account. It
 *    also closes the `UserStore` for good, so an upload that passed auth
 *    before the claim can no longer store a run.
 * 2. A later run, at least `PURGE_SETTLE_MS` after the close, deletes the
 *    R2 run objects, the `UserStore` data, and all accounts database rows.
 *    An upload that started before the close no longer writes by then.
 *
 * The delete step lists R2 again until the list is empty, before and after
 * the `UserStore` purge. A row in `account_purges` records each completed
 * purge. Every step is idempotent, so a failed purge completes on the next
 * run.
 *
 * R2 can still finish a write that the upload gave up. So each run lists the
 * accounts purged in the last 48 hours again and deletes what it finds.
 */
import { ConflictError, InternalError } from "@leveret/contract/Errors";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type AccountsSql, type AccountsStatement, passkeyCheckBucket } from "../auth/store.ts";
import { orInternal } from "../errors/internalError.ts";
import type { StoredAccountDeletionState } from "../userStore/schema.ts";

/** The most accounts that one purge run handles. The next run takes the rest. */
const PURGE_BATCH_SIZE = 25;

/** The most keys that one R2 delete call accepts. */
const R2_DELETE_BATCH = 1000;

/**
 * The time between the close of a user store and the delete of its data:
 * 15 minutes. It is longer than `UPLOAD_WRITE_LIMIT`, the time that an upload
 * can write files after the store let it start. The hourly cron completes the
 * purge on the run after the claim.
 */
export const PURGE_SETTLE_MS = 15 * 60 * 1000;

/** The time after a purge in which a run still looks for late objects. */
const SWEEP_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The most purges that the window can hold: one full batch each hour. */
const MAX_PURGES_IN_WINDOW = 48 * PURGE_BATCH_SIZE;

/** The most purged accounts that one run lists again. More accounts share the hours. */
const SWEEP_BATCH_SIZE = 100;

const HOUR_MS = 60 * 60 * 1000;

/** The most list and delete rounds of one R2 prefix before the run gives up. */
const MAX_DRAIN_ROUNDS = 10;

/** The storage of one purge run, injected by `worker.ts` or tests. */
export interface AccountPurgeBackend {
  readonly sql: AccountsSql;
  readonly getAccountDeletion: (
    userId: string,
  ) => Effect.Effect<StoredAccountDeletionState, InternalError>;
  /** Closes the store for good, and gives the time of the first close. */
  readonly closeUserStore: (userId: string, nowMs: number) => Effect.Effect<number, InternalError>;
  readonly purgeUserStore: (
    userId: string,
  ) => Effect.Effect<{ readonly runs: number }, InternalError>;
  readonly listObjectKeys: (prefix: string) => Effect.Effect<ReadonlyArray<string>, InternalError>;
  readonly deleteObjects: (keys: ReadonlyArray<string>) => Effect.Effect<void, InternalError>;
}

interface PurgeFailure {
  readonly userId: string;
  readonly message: string;
}

/**
 * The outcome of one purge run, one list of user ids per result. `claimed`
 * holds the accounts that this run locked. A later run deletes their data.
 * `swept` holds the purged accounts with a late object that this run deleted.
 */
export interface AccountPurgeReport {
  readonly purged: ReadonlyArray<string>;
  readonly claimed: ReadonlyArray<string>;
  readonly cancelled: ReadonlyArray<string>;
  readonly deferred: ReadonlyArray<string>;
  readonly swept: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<PurgeFailure>;
}

const purgeStartedError = (): ConflictError =>
  new ConflictError({
    message: "The account purge already started. The deletion can no longer change.",
  });

/**
 * Adds the account to the purge queue, or moves its purge time. Fails with
 * `ConflictError` when a purge run already claimed the account.
 */
export const enqueueAccountDeletion = (
  sql: AccountsSql,
  userId: string,
  scheduledForMs: number,
  nowMs: number,
): Effect.Effect<void, InternalError | ConflictError> =>
  sql
    .query(
      `INSERT INTO account_deletion_queue (user_id, scheduled_for, requested_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE
       SET scheduled_for = excluded.scheduled_for, requested_at = excluded.requested_at
       WHERE account_deletion_queue.status = 'scheduled'
       RETURNING user_id`,
      [userId, scheduledForMs, nowMs],
    )
    .pipe(
      orInternal("purge.enqueueAccountDeletion"),
      Effect.flatMap((rows) =>
        rows.length === 0 ? Effect.fail(purgeStartedError()) : Effect.void,
      ),
    );

/**
 * Adds a missing queue row for a deletion that the user store holds. An
 * existing row stays as it is. A schedule from before the queue existed, or
 * a failed queue write, gets its row back this way.
 */
export const restoreAccountDeletion = (
  sql: AccountsSql,
  userId: string,
  scheduledForMs: number,
  nowMs: number,
): Effect.Effect<void, InternalError> =>
  sql
    .execute(
      `INSERT INTO account_deletion_queue (user_id, scheduled_for, requested_at)
       VALUES (?, ?, ?)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, scheduledForMs, nowMs],
    )
    .pipe(orInternal("purge.restoreAccountDeletion"));

/** `true` when a purge run claimed the account or completed its purge. */
export const accountPurgeStarted = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<boolean, InternalError> =>
  sql
    .query(
      `SELECT user_id FROM account_deletion_queue WHERE user_id = ? AND status = 'purging'
       UNION ALL
       SELECT user_id FROM account_purges WHERE user_id = ?`,
      [userId, userId],
    )
    .pipe(
      Effect.map((rows) => rows.length > 0),
      orInternal("purge.accountPurgeStarted"),
    );

/**
 * Removes the account from the purge queue. A claimed row stays, and the
 * call fails with `ConflictError`, because the purge already started.
 */
export const dequeueAccountDeletion = (
  sql: AccountsSql,
  userId: string,
): Effect.Effect<void, InternalError | ConflictError> =>
  Effect.gen(function* () {
    yield* sql
      .execute("DELETE FROM account_deletion_queue WHERE user_id = ? AND status = 'scheduled'", [
        userId,
      ])
      .pipe(orInternal("purge.dequeueAccountDeletion"));
    if (yield* accountPurgeStarted(sql, userId)) {
      return yield* purgeStartedError();
    }
  });

const QueueRow = Schema.Struct({
  user_id: Schema.String,
  scheduled_for: Schema.Finite,
  status: Schema.Literals(["scheduled", "purging"]),
});

type QueueRow = typeof QueueRow.Type;

const listDue = (
  sql: AccountsSql,
  nowMs: number,
): Effect.Effect<ReadonlyArray<QueueRow>, InternalError> =>
  sql
    .query(
      `SELECT user_id, scheduled_for, status FROM account_deletion_queue
       WHERE scheduled_for <= ?
       ORDER BY scheduled_for ASC
       LIMIT ?`,
      [nowMs, PURGE_BATCH_SIZE],
    )
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => Schema.decodeUnknownEffect(QueueRow)(row)),
      ),
      orInternal("purge.listDue"),
    );

/**
 * Claims a due `scheduled` row in one conditional UPDATE. Gives `false`
 * when a cancel removed the row or a new schedule moved it after the list.
 */
const claim = (
  sql: AccountsSql,
  userId: string,
  nowMs: number,
): Effect.Effect<boolean, InternalError> =>
  sql
    .query(
      `UPDATE account_deletion_queue SET status = 'purging', claimed_at = ?
       WHERE user_id = ? AND status = 'scheduled' AND scheduled_for <= ?
       RETURNING user_id`,
      [nowMs, userId, nowMs],
    )
    .pipe(
      Effect.map((rows) => rows.length > 0),
      orInternal("purge.claim"),
    );

/** Revokes every credential of the account, so no client can write after the claim. */
const lockAccount = (
  sql: AccountsSql,
  userId: string,
  nowMs: number,
): Effect.Effect<void, InternalError> =>
  sql
    .batch([
      {
        sql: "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
        params: [nowMs, userId],
      },
      { sql: "DELETE FROM watch_link_codes WHERE user_id = ?", params: [userId] },
      {
        sql: "UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
        params: [nowMs, userId],
      },
    ])
    .pipe(Effect.asVoid, orInternal("purge.lockAccount"));

/**
 * Lists and deletes the R2 objects under `prefix` until a list comes back
 * empty. Gives the number of deleted objects.
 */
const drainObjects = (
  backend: AccountPurgeBackend,
  prefix: string,
): Effect.Effect<number, InternalError> =>
  Effect.gen(function* () {
    let deleted = 0;
    for (let round = 0; round < MAX_DRAIN_ROUNDS; round += 1) {
      const keys = yield* backend.listObjectKeys(prefix);
      if (keys.length === 0) {
        return deleted;
      }
      yield* Effect.forEach(Arr.chunksOf(keys, R2_DELETE_BATCH), backend.deleteObjects, {
        discard: true,
      });
      deleted += keys.length;
    }
    return yield* new InternalError({
      message: "R2 still lists objects of the account after the last delete round.",
    });
  });

/** The accounts database rows of one user, children first so foreign keys hold. */
const accountRowDeletes = (userId: string): ReadonlyArray<AccountsStatement> => [
  { sql: "DELETE FROM mcp_audit WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM mcp_tokens WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM watch_link_codes WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM sessions WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM passkeys WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM devices WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM webauthn_challenges WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM security_events WHERE user_id = ?", params: [userId] },
  { sql: "DELETE FROM rate_limits WHERE bucket_key = ?", params: [`watch-claim:user:${userId}`] },
  { sql: "DELETE FROM rate_limits WHERE bucket_key = ?", params: [passkeyCheckBucket(userId)] },
  { sql: "DELETE FROM users WHERE id = ?", params: [userId] },
];

/** Deletes the data of a claimed account. Each step repeats safely after a failure. */
const purgeAccount = (
  backend: AccountPurgeBackend,
  row: QueueRow,
  nowMs: number,
): Effect.Effect<void, InternalError> =>
  Effect.gen(function* () {
    yield* lockAccount(backend.sql, row.user_id, nowMs);
    const prefix = `${row.user_id}/`;
    const before = yield* drainObjects(backend, prefix);
    yield* backend.purgeUserStore(row.user_id);
    const after = yield* drainObjects(backend, prefix);

    yield* backend.sql
      .batch([
        ...accountRowDeletes(row.user_id),
        {
          sql: `INSERT OR IGNORE INTO account_purges
                (user_id, scheduled_for, completed_at, objects_deleted)
                VALUES (?, ?, ?, ?)`,
          params: [row.user_id, row.scheduled_for, nowMs, before + after],
        },
        { sql: "DELETE FROM account_deletion_queue WHERE user_id = ?", params: [row.user_id] },
      ])
      .pipe(orInternal("purge.purgeAccount"));
  });

type Outcome = "purged" | "claimed" | "cancelled" | "deferred";

/** Handles one claimed row: delete its data once the settle time has passed. */
const continueClaimed = (
  backend: AccountPurgeBackend,
  row: QueueRow,
  nowMs: number,
): Effect.Effect<Outcome, InternalError> =>
  Effect.gen(function* () {
    const closedAt = yield* backend.closeUserStore(row.user_id, nowMs);
    if (nowMs - closedAt < PURGE_SETTLE_MS) {
      yield* lockAccount(backend.sql, row.user_id, nowMs);
      return "deferred";
    }
    yield* purgeAccount(backend, row, nowMs);
    return "purged";
  });

/** Handles one due `scheduled` row: drop it, move it, or claim, lock and close the account. */
const handleScheduled = (
  backend: AccountPurgeBackend,
  row: QueueRow,
  nowMs: number,
): Effect.Effect<Outcome, InternalError> =>
  Effect.gen(function* () {
    const state = yield* backend.getAccountDeletion(row.user_id);
    if (state.scheduledForMs === null) {
      yield* backend.sql
        .execute("DELETE FROM account_deletion_queue WHERE user_id = ? AND status = 'scheduled'", [
          row.user_id,
        ])
        .pipe(orInternal("purge.handleScheduled"));
      return "cancelled";
    }
    if (state.scheduledForMs > nowMs) {
      yield* backend.sql
        .execute(
          `UPDATE account_deletion_queue SET scheduled_for = ?
           WHERE user_id = ? AND status = 'scheduled'`,
          [state.scheduledForMs, row.user_id],
        )
        .pipe(orInternal("purge.handleScheduled"));
      return "deferred";
    }
    if (!(yield* claim(backend.sql, row.user_id, nowMs))) {
      return "deferred";
    }
    yield* lockAccount(backend.sql, row.user_id, nowMs);
    yield* backend.closeUserStore(row.user_id, nowMs);
    return "claimed";
  });

const PurgedRow = Schema.Struct({ purge: Schema.Finite, user_id: Schema.String });

/**
 * The purged accounts to list again in the hour of `nowMs`. It reads the
 * latest purges by `rowid`, so the cost does not grow with the older ones.
 * The `rowid` also spreads a large number of purges over the hours.
 */
const listRecentPurges = (
  sql: AccountsSql,
  nowMs: number,
): Effect.Effect<ReadonlyArray<string>, InternalError> =>
  sql
    .query(
      `SELECT purge, user_id FROM (
         SELECT rowid AS purge, user_id, completed_at FROM account_purges
         ORDER BY rowid DESC LIMIT ?
       ) WHERE completed_at > ? AND completed_at < ?`,
      [MAX_PURGES_IN_WINDOW, nowMs - SWEEP_WINDOW_MS, nowMs],
    )
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) => Schema.decodeUnknownEffect(PurgedRow)(row)),
      ),
      Effect.map((rows) => {
        const groups = Math.max(1, Math.ceil(rows.length / SWEEP_BATCH_SIZE));
        const group = Math.floor(nowMs / HOUR_MS) % groups;
        return Arr.map(
          Arr.filter(rows, ({ purge }) => purge % groups === group),
          ({ user_id: userId }) => userId,
        );
      }),
      orInternal("purge.listRecentPurges"),
    );

/** Deletes the objects that landed after the purge of an account. Gives `true` for a late object. */
const sweepAccount = (
  backend: AccountPurgeBackend,
  userId: string,
): Effect.Effect<boolean, InternalError> =>
  Effect.gen(function* () {
    const deleted = yield* drainObjects(backend, `${userId}/`);
    if (deleted > 0) {
      yield* backend.sql
        .execute(
          "UPDATE account_purges SET objects_deleted = objects_deleted + ? WHERE user_id = ?",
          [deleted, userId],
        )
        .pipe(orInternal("purge.sweepAccount"));
    }
    return deleted > 0;
  });

/**
 * Handles each queued account whose `scheduled_for` is at or before `nowMs`.
 * The user store holds the deletion state, so a cancelled deletion leaves
 * the queue and a moved one waits. A due account is claimed and locked, and
 * a later run deletes its data. A failure of one account leaves its queue
 * row for the next run and does not stop the others. The run then deletes the
 * late objects of the accounts that an earlier run purged.
 */
export const runAccountPurge = (
  backend: AccountPurgeBackend,
  nowMs: number,
): Effect.Effect<AccountPurgeReport, InternalError> =>
  Effect.gen(function* () {
    const due = yield* listDue(backend.sql, nowMs);
    const lists: Record<Outcome, Array<string>> = {
      purged: [],
      claimed: [],
      cancelled: [],
      deferred: [],
    };
    const failed: Array<PurgeFailure> = [];
    for (const row of due) {
      const outcome = yield* Effect.result(
        Effect.annotateLogs(
          row.status === "purging"
            ? continueClaimed(backend, row, nowMs)
            : handleScheduled(backend, row, nowMs),
          { userId: row.user_id },
        ),
      );
      if (outcome._tag === "Failure") {
        failed.push({ userId: row.user_id, message: outcome.failure.message });
      } else {
        lists[outcome.success].push(row.user_id);
      }
    }
    const swept: Array<string> = [];
    for (const userId of yield* listRecentPurges(backend.sql, nowMs)) {
      const result = yield* Effect.result(
        Effect.annotateLogs(sweepAccount(backend, userId), { userId }),
      );
      if (result._tag === "Failure") {
        failed.push({ userId, message: result.failure.message });
      } else if (result.success) {
        swept.push(userId);
      }
    }
    return { ...lists, swept, failed };
  });

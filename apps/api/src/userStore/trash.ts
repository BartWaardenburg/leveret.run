/**
 * The trash: the deleted runs that a restore can bring back.
 *
 * A deleted run stays for `RUN_TRASH_DAYS` days. Its tombstone holds its rows
 * and `purge_after`, and its files stay in the object store. A restore writes
 * the rows back. After `purge_after` the purge removes the rows and the
 * files, and the tombstone stays without them, because it stops a late
 * upload.
 */
import {
  RUN_TRASH_DAYS,
  RunDeleteEffect,
  type RunPowerSource,
  type RunTrashItem,
  TrashedRun,
} from "@leveret/contract/Runs";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Num from "effect/Number";
import * as Schema from "effect/Schema";
import { addDays, DAY_MS, StoredMoment } from "../time/localDate.ts";
import { readActiveSource } from "./activeSource.ts";
import { forgetFiles, postponeFiles, removeFiles, takeDueFiles } from "./runFiles.ts";
import { linkRun, restoreRunWorkout } from "./runLink.ts";
import { getPlanContext } from "./scheduledRuns.ts";
import {
  decodeRow,
  type DeleteEntityResult,
  LATEST_SCHEMA_VERSION,
  PlanWriteError,
  type PurgedRuns,
  type SqlRow,
  type StoredList,
  type StoredRun,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  decodeRunWindow,
  deleteRun,
  findDuplicates,
  getRun,
  incrementChangeSeq,
  migrateStore,
  readableList,
  readableRows,
  readTimeZone,
  recomputeModels,
  runDayOf,
  RunIdsJson,
  textOf,
} from "./store.ts";
import { queueRun } from "./stretchQueue.ts";
import { decodeRunRows, rowsOf, writeRunRows } from "./trashRows.ts";
import { fillRestoredZone } from "./zoneFill.ts";

const NullableText = Schema.NullOr(Schema.String);

const TrashRow = Schema.Struct({
  id: Schema.String,
  deleted_at: Schema.Finite,
  purge_after: Schema.Finite,
  change_seq: Schema.Finite,
});

const TrashedRunRow = Schema.Struct({
  filename: Schema.String,
  title: NullableText,
  family: NullableText,
  started_at: StoredMoment,
  local_date: NullableText,
  time_zone: NullableText,
  distance_m: Schema.Finite,
  duration_sec: Schema.Finite,
});

const decodeTrashedRun =
  (settingsZone: string) =>
  (raw: SqlRow): Effect.Effect<TrashedRun, UserStoreError> =>
    Effect.gen(function* () {
      const tombstone = yield* decodeRow(TrashRow, "trash.tombstone", raw);
      const [stored] = rowsOf(yield* decodeRunRows(raw["rows_json"]), "runs");
      const run = yield* decodeRow(TrashedRunRow, "trash.run", stored);
      return yield* decodeRow(Schema.toType(TrashedRun), "trash.item", {
        id: tombstone.id,
        filename: run.filename,
        ...(run.title === null ? {} : { title: run.title }),
        ...(run.family === null ? {} : { family: run.family }),
        startedAt: run.started_at,
        localDate: runDayOf(run, settingsZone),
        timeZone: run.time_zone ?? settingsZone,
        distanceM: run.distance_m,
        durationSec: run.duration_sec,
        changeSeq: tombstone.change_seq,
        deletedAt: tombstone.deleted_at,
        purgeAfter: tombstone.purge_after,
      });
    });

/** The runs that a restore can bring back, the last deleted run first. */
export const listTrashedRuns = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<StoredList<TrashedRun>, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const rows = yield* sql.exec(
        `SELECT id, deleted_at, purge_after, change_seq, rows_json FROM deleted_runs
         WHERE purge_after > ? ORDER BY deleted_at DESC, change_seq DESC`,
        [nowMs],
      );
      return yield* readableList(rows, decodeTrashedRun(yield* readTimeZone(sql)));
    }),
  );

/**
 * The runs of the trash with the days that are left. The list and the days
 * use one reading of the clock of the store. A delete can have a later
 * moment, because a clock can go back.
 */
export const getRunTrash = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredList<RunTrashItem>, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const { items, unreadableIds } = yield* listTrashedRuns(sql, nowMs);
      return {
        items: Arr.map(items, (run) => ({
          ...run,
          daysLeft: Num.clamp(Math.ceil((run.purgeAfter - nowMs) / DAY_MS), {
            minimum: 0,
            maximum: RUN_TRASH_DAYS,
          }),
        })),
        unreadableIds,
      };
    }),
  );

const conflict = (message: string): Effect.Effect<never, PlanWriteError> =>
  Effect.fail(new PlanWriteError({ code: "conflict", message }));

/**
 * Moves a run to the trash from the change number that the runner saw. A
 * restore gives the run a new number, so a late repeat of the delete before
 * it conflicts. An older client sends no number.
 */
export const trashRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  baseChangeSeq: number | null,
): Effect.Effect<
  DeleteEntityResult | null,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const changed = yield* sql.exec("SELECT id FROM runs WHERE id = ? AND change_seq <> ?", [
        runId,
        baseChangeSeq,
      ]);
      return changed.length > 0
        ? yield* conflict("This run changed after you opened it.")
        : yield* deleteRun(sql, runId);
    }),
  );

const RestorableRow = Schema.Struct({
  change_seq: Schema.Finite,
  scheduled_revision: Schema.NullOr(Schema.Finite),
  duplicate_ids_json: RunIdsJson,
});

/** Refuses a restore when the same activity came in again after the delete. */
const assertNoDuplicate = <R>(
  sql: UserStoreSql<R>,
  runRow: SqlRow,
  knownIds: ReadonlyArray<string>,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const duplicates = yield* findDuplicates(sql, yield* decodeRunWindow(runRow));
    if (Arr.some(duplicates, ({ id }) => !Arr.contains(knownIds, id))) {
      return yield* conflict("This run was imported again after the delete.");
    }
  });

const RunDayRow = Schema.Struct({ started_at: StoredMoment, local_date: NullableText });

/**
 * Takes back the delete with the number `baseChangeSeq`. The run gets its own
 * identifier and the models are computed again. A repeat gives the same run.
 * After a later delete the repeat names an old number and conflicts. A run
 * that came in again from the same activity also conflicts. Gives `null` for
 * an unknown run and after the time in the trash. The scheduled run gets its
 * link and its workout of before the delete again when it did not change after
 * the delete.
 */
export const restoreDeletedRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  baseChangeSeq: number,
): Effect.Effect<StoredRun | null, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const active = yield* getRun(sql, runId);
      if (active !== null) {
        return active;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      const [raw] = yield* sql.exec(
        `SELECT change_seq, scheduled_revision, duplicate_ids_json, rows_json
         FROM deleted_runs WHERE id = ? AND purge_after > ?`,
        [runId, nowMs],
      );
      if (raw === undefined) {
        return null;
      }
      const tombstone = yield* decodeRow(RestorableRow, "restoreDeletedRun.tombstone", raw);
      if (tombstone.change_seq !== baseChangeSeq) {
        return yield* conflict("This run was deleted again.");
      }
      const tables = yield* decodeRunRows(raw["rows_json"]);
      const [runRow = {}] = rowsOf(tables, "runs");
      yield* assertNoDuplicate(sql, runRow, tombstone.duplicate_ids_json);
      const activeBefore = yield* readActiveSource(sql);
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("DELETE FROM deleted_runs WHERE id = ?", [runId]);
      yield* writeRunRows(sql, tables, changeSeq);
      yield* fillRestoredZone(sql, runId, changeSeq);
      yield* linkRun(
        sql,
        runId,
        textOf(runRow["scheduled_run_id"]),
        changeSeq,
        tombstone.scheduled_revision,
      );
      for (const scheduledRun of rowsOf(tables, "scheduled_runs")) {
        yield* restoreRunWorkout(sql, runId, scheduledRun);
      }
      const [day] = yield* readableRows([runRow], (row) =>
        decodeRow(RunDayRow, "restoreDeletedRun.day", row),
      );
      yield* recomputeModels(sql, {
        activeBefore,
        // A run whose day does not read, or that had no zone, can touch each day.
        fromDate: day?.local_date ?? null,
        changeSeq,
      });
      yield* queueRun(sql, runId);
      return yield* getRun(sql, runId);
    }),
  );

/**
 * Removes the rows of the runs whose time in the trash is over, and gives
 * their files for the caller to remove. `forgetFiles` ends the removal. The
 * tombstones stay.
 */
export const dropExpiredRuns = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<PurgedRuns, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      // A run from before version 13 has no rows here. Nothing reads the size of a dropped file.
      yield* sql.exec(
        `INSERT INTO run_files (key, bytes, sha256, state, delete_after)
         SELECT original_object_key, 0, original_sha256, 'dropped', ?1
         FROM deleted_runs WHERE purge_after <= ?1
         UNION ALL
         SELECT sample_object_key, 0, '', 'dropped', ?1
         FROM deleted_runs WHERE purge_after <= ?1
         ON CONFLICT (key) DO UPDATE SET state = 'dropped', delete_after = excluded.delete_after`,
        [nowMs],
      );
      const rows = yield* sql.exec(
        `UPDATE deleted_runs SET purge_after = NULL, rows_json = NULL,
           scheduled_revision = NULL, duplicate_ids_json = NULL
         WHERE purge_after <= ? RETURNING id`,
        [nowMs],
      );
      return {
        runIds: Arr.map(rows, ({ id }) => textOf(id)),
        objectKeys: yield* takeDueFiles(sql, nowMs),
      };
    }),
  );

/**
 * Removes the expired runs with their files. Files that the object store
 * does not remove now wait for a later purge.
 */
export const purgeExpiredRuns = <E, R>(
  sql: UserStoreSql<R>,
  removeObject: (key: string) => Effect.Effect<unknown, E, R>,
  nowMs: number,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const { objectKeys } = yield* dropExpiredRuns(sql, nowMs);
    if (objectKeys.length === 0) {
      return;
    }
    const { kept, removed } = yield* removeFiles(objectKeys, removeObject);
    yield* forgetFiles(sql, removed);
    yield* postponeFiles(sql, kept, nowMs);
  });

const NextPurgeRow = Schema.Struct({ at: Schema.NullOr(Schema.Finite) });

/** The moment of the next purge of a deleted run or of a file without a run, or `null` when nothing waits for one. */
export const nextPurgeAt = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw = { at: null }] = yield* sql.exec(
      `SELECT MIN(at) AS at FROM (
         SELECT MIN(purge_after) AS at FROM deleted_runs
         UNION ALL
         SELECT MIN(delete_after) FROM run_files WHERE state <> 'kept'
       )`,
    );
    return (yield* decodeRow(NextPurgeRow, "nextPurgeAt", raw)).at;
  });

const DistanceRow = Schema.Struct({ distance_m: Schema.Finite });
const NumberRow = Schema.Struct({ value: Schema.Finite });

const readNumber = <R>(
  sql: UserStoreSql<R>,
  query: string,
  params: ReadonlyArray<string>,
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw] = yield* sql.exec(query, params);
    return (yield* decodeRow(NumberRow, "deleteEffect.number", raw)).value;
  });

/** The Monday of the week of a day. Day 0 of the epoch is a Thursday. */
const mondayOf = (day: string): string | null => {
  const epochDay = parseIsoDateToEpochDay(day);
  return epochDay === null ? null : addDays(day, -((((epochDay + 3) % 7) + 7) % 7));
};

const weekLoadOf = <R>(
  sql: UserStoreSql<R>,
  monday: string,
): Effect.Effect<number, UserStoreError, R> =>
  readNumber(
    sql,
    "SELECT COALESCE(SUM(load), 0) AS value FROM fitness_daily WHERE date >= ? AND date < ?",
    [monday, addDays(monday, 7)],
  );

/** Carries the answer out of a transaction that has to roll back. */
class DeleteEffectRead extends Schema.TaggedError<DeleteEffectRead>()(
  "@leveret/api/DeleteEffectRead",
  { effect: RunDeleteEffect },
) {}

/** The critical power in use with its power source, or `null` without one. */
const criticalPowerInUse = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<
  { readonly watts: number; readonly powerSource: RunPowerSource } | null,
  UserStoreError | UserStoreMigrationError,
  R
> =>
  Effect.map(getPlanContext(sql, nowMs), ({ cpSource, cpWatts }) =>
    cpWatts === null ? null : { watts: cpWatts, powerSource: cpSource ?? "unknown" },
  );

/**
 * What a delete of the run changes, or `null` for an unknown run. The store
 * runs the delete itself and rolls it back, so the answer is what the delete
 * gives.
 */
export const getDeleteEffect = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  nowMs: number,
): Effect.Effect<RunDeleteEffect | null, UserStoreError | UserStoreMigrationError, R> =>
  sql
    .transaction(
      Effect.gen(function* () {
        yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
        const run = yield* getRun(sql, runId);
        if (run === null) {
          return null;
        }
        const records = yield* readableRows(
          yield* sql.exec(
            `SELECT distance_m FROM best_efforts AS own
             WHERE run_id = ? AND NOT EXISTS (
               SELECT 1 FROM best_efforts AS other
               WHERE other.distance_m = own.distance_m AND other.run_id <> own.run_id
                 AND other.elapsed_seconds <= own.elapsed_seconds
             )
             ORDER BY distance_m`,
            [runId],
          ),
          (raw) => decodeRow(DistanceRow, "deleteEffect.records", raw),
        );
        const stretchAttempts = yield* readNumber(
          sql,
          "SELECT COUNT(*) AS value FROM stretch_attempts WHERE run_id = ?",
          [runId],
        );
        const monday = mondayOf(run.localDate);
        const loadBefore = monday === null ? 0 : yield* weekLoadOf(sql, monday);
        const cpBefore = yield* criticalPowerInUse(sql, nowMs);
        yield* deleteRun(sql, runId);
        const cpAfter = yield* criticalPowerInUse(sql, nowMs);
        return yield* new DeleteEffectRead({
          effect: {
            version: 1,
            runId,
            trashDays: RUN_TRASH_DAYS,
            recordDistancesM: Arr.map(records, (row) => row.distance_m),
            stretchAttempts,
            ...(monday === null
              ? {}
              : { weekLoad: { before: loadBefore, after: yield* weekLoadOf(sql, monday) } }),
            criticalPower: {
              ...(cpBefore === null ? {} : { before: cpBefore }),
              ...(cpAfter === null ? {} : { after: cpAfter }),
            },
            ...(run.scheduledRunId === null ? {} : { scheduledRunId: run.scheduledRunId }),
          },
        });
      }),
    )
    .pipe(Effect.catchTag("@leveret/api/DeleteEffectRead", ({ effect }) => Effect.succeed(effect)));

/**
 * The trash: the deleted runs that a restore can bring back.
 *
 * A deleted run stays for `RUN_TRASH_DAYS` days. Its tombstone holds its rows
 * and `purge_after`, and its files stay in the object store. A restore writes
 * the rows back. After `purge_after` the purge removes the rows and the
 * files, and the tombstone stays without them, because it stops a late
 * upload.
 */
import { RUN_TRASH_DAYS, RunDeleteEffect, TrashedRun } from "@leveret/contract/Runs";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { addDays, StoredMoment } from "../time/localDate.ts";
import { readActiveSource } from "./activeSource.ts";
import { postponeFiles, forgetFiles, takeDueFiles } from "./runFiles.ts";
import { linkRun } from "./runLink.ts";
import { getPlanContext } from "./scheduledRuns.ts";
import {
  decodeRow,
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
  deleteRun,
  getRun,
  incrementChangeSeq,
  migrateStore,
  readableList,
  readableRows,
  readTimeZone,
  recomputeModels,
  runDayOf,
  textOf,
} from "./store.ts";
import { queueRun } from "./stretchQueue.ts";
import { decodeRunRows, rowsOf, writeRunRows } from "./trashRows.ts";

const NullableText = Schema.NullOr(Schema.String);

const TrashRow = Schema.Struct({
  id: Schema.String,
  deleted_at: Schema.Finite,
  purge_after: Schema.Finite,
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
        `SELECT id, deleted_at, purge_after, rows_json FROM deleted_runs
         WHERE purge_after > ? ORDER BY deleted_at DESC, change_seq DESC`,
        [nowMs],
      );
      return yield* readableList(rows, decodeTrashedRun(yield* readTimeZone(sql)));
    }),
  );

const RunDayRow = Schema.Struct({ started_at: StoredMoment, local_date: NullableText });

/**
 * Brings a deleted run back with its own identifier and computes the models
 * again. A repeat gives the same run. Gives `null` for an unknown run and
 * after the time in the trash. The scheduled run gets its link again when no
 * other run has it. A run that came in again from the same source conflicts.
 */
export const restoreDeletedRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  nowMs: number,
): Effect.Effect<StoredRun | null, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const active = yield* getRun(sql, runId);
      if (active !== null) {
        return active;
      }
      const tombstone = Arr.head(
        yield* sql.exec("SELECT rows_json FROM deleted_runs WHERE id = ? AND purge_after > ?", [
          runId,
          nowMs,
        ]),
      );
      if (Option.isNone(tombstone)) {
        return null;
      }
      const tables = yield* decodeRunRows(tombstone.value["rows_json"]);
      const runRows = rowsOf(tables, "runs");
      const sourceId = textOf(runRows[0]?.["source_id"]);
      const twins = yield* sql.exec("SELECT id FROM runs WHERE source_id = ?", [sourceId]);
      if (twins.length > 0) {
        return yield* new PlanWriteError({
          code: "conflict",
          message: "This run was imported again after the delete.",
        });
      }
      const activeBefore = yield* readActiveSource(sql);
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("DELETE FROM deleted_runs WHERE id = ?", [runId]);
      yield* writeRunRows(sql, tables, changeSeq);
      yield* linkRun(sql, runId, textOf(runRows[0]?.["scheduled_run_id"]), changeSeq);
      const [day] = yield* readableRows(runRows, (raw) =>
        decodeRow(RunDayRow, "restoreDeletedRun.day", raw),
      );
      yield* recomputeModels(sql, {
        activeBefore,
        // A run whose day does not read can touch each day.
        fromDate: day === undefined ? null : runDayOf(day, yield* readTimeZone(sql)),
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
        `UPDATE deleted_runs SET purge_after = NULL, rows_json = NULL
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
    const removed = yield* Effect.result(
      Effect.forEach(objectKeys, removeObject, { discard: true }),
    );
    if (removed._tag === "Success") {
      return yield* forgetFiles(sql, objectKeys);
    }
    yield* Effect.logWarning("The files of deleted runs stay for now", { paths: objectKeys });
    yield* postponeFiles(sql, objectKeys, nowMs);
  });

const NextPurgeRow = Schema.Struct({ at: Schema.NullOr(Schema.Finite) });

/** The moment of the next purge, or `null` when nothing waits for one. */
export const nextPurgeAt = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw = { at: null }] = yield* sql.exec(
      `SELECT MIN(at) AS at FROM (
         SELECT MIN(purge_after) AS at FROM deleted_runs
         UNION ALL
         SELECT MIN(delete_after) FROM run_files WHERE state = 'dropped'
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
    "SELECT COALESCE(SUM(load), 0) AS value FROM fitness_daily WHERE date BETWEEN ? AND ?",
    [monday, addDays(monday, 6)],
  );

/** Carries the answer out of a transaction that has to roll back. */
class DeleteEffectRead extends Schema.TaggedError<DeleteEffectRead>()(
  "@leveret/api/DeleteEffectRead",
  { effect: RunDeleteEffect },
) {}

/** The change of the critical power in use. A value that is `null` has no key. */
const cpChange = (before: number | null, after: number | null): RunDeleteEffect["cpWatts"] => ({
  ...(before === null ? {} : { before }),
  ...(after === null ? {} : { after }),
});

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
        const cpBefore = (yield* getPlanContext(sql, nowMs)).cpWatts;
        yield* deleteRun(sql, runId);
        const cpAfter = (yield* getPlanContext(sql, nowMs)).cpWatts;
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
            cpWatts: cpChange(cpBefore, cpAfter),
            ...(run.scheduledRunId === null ? {} : { scheduledRunId: run.scheduledRunId }),
          },
        });
      }),
    )
    .pipe(Effect.catchTag("@leveret/api/DeleteEffectRead", ({ effect }) => Effect.succeed(effect)));

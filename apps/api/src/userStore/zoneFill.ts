/**
 * The time zone of the runs from before migration 10. The first zone of the
 * settings gives each of them its local date. Each stored value is then the
 * value of an ingest in that zone.
 */
import { RunPowerSource } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DEFAULT_TIME_ZONE, localDateOf, StoredMoment } from "../time/localDate.ts";
import { makeCpFits, readActiveSource } from "./activeSource.ts";
import {
  decodeRow,
  StaleZoneFillError,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  migrateStore,
  readableRows,
  readCurvePoints,
  readMetaInteger,
  readTimeZone,
  recomputeModels,
} from "./store.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);

const StartRow = Schema.Struct({ started_at: StoredMoment });

const FillRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  load_base: NullableFinite,
  power_source: RunPowerSource,
  leveret_cp_watts: NullableFinite,
  sample_object_key: Schema.String,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
});

/** A run whose fitted critical power changes with the fill, so its load needs its samples. */
export interface ZoneFillRun {
  readonly runId: string;
  readonly loadBase: number | null;
  /** The fitted critical power after the fill. */
  readonly leveretCpWatts: number | null;
  readonly sampleObjectKey: string;
  readonly trimStartSec: number | null;
  readonly trimEndSec: number | null;
}

/** The load base of a run, computed from its samples. `null` without power. */
export interface ZoneFillLoad {
  readonly runId: string;
  readonly loadBase: number | null;
}

/** The runs whose loads a fill needs, and the `change_seq` of the store at the read. */
export interface ZoneFillPlan {
  readonly changeSeq: number;
  readonly runs: ReadonlyArray<ZoneFillRun>;
}

/** The loads of a fill, computed from the plan at `changeSeq`. */
export interface ZoneFill {
  readonly changeSeq: number;
  readonly loads: ReadonlyArray<ZoneFillLoad>;
}

/** A run that a fill changes. */
interface FilledRun extends ZoneFillRun {
  readonly date: string;
  /** The run gets the zone. Another run in the list keeps its own zone. */
  readonly takesZone: boolean;
  readonly previousCpWatts: number | null;
}

/** The first day that the fill changes: the earliest old or new day of a run without a zone. */
const firstChangedDay = (
  rows: ReadonlyArray<typeof FillRow.Type>,
  timeZone: string,
): string | null =>
  Arr.reduce(
    Arr.filter(rows, (row) => row.local_date === null),
    null,
    (first: string | null, row) =>
      Arr.reduce(
        [localDateOf(row.started_at, DEFAULT_TIME_ZONE), localDateOf(row.started_at, timeZone)],
        first,
        (earliest: string | null, day) => (earliest === null || day < earliest ? day : earliest),
      ),
  );

/**
 * The runs from the first changed day on, with the critical power that an
 * ingest in the zone gives them: the fit of their day with all runs up to it.
 * A run that does not decode keeps no zone, and the list of runs names it.
 */
const planFill = <R>(
  sql: UserStoreSql<R>,
  timeZone: string,
): Effect.Effect<ReadonlyArray<FilledRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* readableRows(
      yield* sql.exec(
        `SELECT r.id, r.started_at, r.local_date, r.load_base, r.power_source, r.sample_object_key, r.trim_start_sec, r.trim_end_sec,
                c.leveret_cp_watts
         FROM runs r
         LEFT JOIN cp_history c ON c.run_id = r.id
         ORDER BY r.rowid ASC`,
      ),
      (raw) => decodeRow(FillRow, "zoneFill.runs", raw),
    );
    const firstDay = firstChangedDay(rows, timeZone);
    if (firstDay === null) {
      return [];
    }
    const pointsByRun = yield* readCurvePoints(sql);
    const dateOf = (row: typeof FillRow.Type): string =>
      row.local_date ?? localDateOf(row.started_at, timeZone);
    const fits = makeCpFits(
      Arr.map(rows, (row) => ({
        runId: row.id,
        date: dateOf(row),
        powerSource: row.power_source,
        points: pointsByRun.get(row.id) ?? [],
      })),
      yield* readActiveSource(sql),
    );
    const filled: Array<FilledRun> = [];
    for (const row of rows) {
      const date = dateOf(row);
      if (date >= firstDay) {
        filled.push({
          runId: row.id,
          date,
          takesZone: row.local_date === null,
          previousCpWatts: row.leveret_cp_watts,
          leveretCpWatts: fits.onActiveScale(date).cpWatts,
          loadBase: row.load_base,
          sampleObjectKey: row.sample_object_key,
          trimStartSec: row.trim_start_sec,
          trimEndSec: row.trim_end_sec,
        });
      }
    }
    return filled;
  });

/** Lists the runs whose load changes when the runs without a zone get `timeZone`. */
export const listZoneFillRuns = <R>(
  sql: UserStoreSql<R>,
  timeZone: string,
): Effect.Effect<ZoneFillPlan, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const runs = yield* planFill(sql, timeZone);
      return {
        changeSeq: yield* readMetaInteger(sql, "change_seq"),
        runs: Arr.filter(runs, (run) => run.previousCpWatts !== run.leveretCpWatts),
      };
    }),
  );

/**
 * The runs that a write of `timeZone` changes. The loads of the caller hold
 * only for the store that the caller read, so another `change_seq` fails.
 */
export const freshFillRuns = <R>(
  sql: UserStoreSql<R>,
  timeZone: string,
  fill: ZoneFill | null,
): Effect.Effect<ReadonlyArray<FilledRun>, StaleZoneFillError | UserStoreError, R> =>
  Effect.gen(function* () {
    const runs = yield* planFill(sql, timeZone);
    if (runs.length > 0 && fill?.changeSeq !== (yield* readMetaInteger(sql, "change_seq"))) {
      return yield* new StaleZoneFillError({ message: "The runs changed during the zone fill." });
    }
    return runs;
  });

const writeZone = <R>(
  sql: UserStoreSql<R>,
  { date, runId }: Pick<FilledRun, "date" | "runId">,
  timeZone: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("UPDATE runs SET time_zone = ?, local_date = ?, change_seq = ? WHERE id = ?", [
      timeZone,
      date,
      changeSeq,
      runId,
    ]);
    yield* sql.exec("UPDATE cp_history SET date = ?, change_seq = ? WHERE run_id = ?", [
      date,
      changeSeq,
      runId,
    ]);
    yield* sql.exec("UPDATE best_efforts SET date = ? WHERE run_id = ?", [date, runId]);
    yield* sql.exec("UPDATE stretch_attempts SET date = ? WHERE run_id = ?", [date, runId]);
  });

/**
 * Gives a run that comes back from the trash the zone of the runner when it
 * has none, as `fillRunZones` gave it to the other runs. The default zone can
 * also mean that the runner has not chosen one, so it changes nothing. Its
 * stored load base stays. The caller computes the models again.
 */
export const fillRestoredZone = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const timeZone = yield* readTimeZone(sql);
    if (timeZone === DEFAULT_TIME_ZONE) {
      return;
    }
    const rows = yield* readableRows(
      yield* sql.exec("SELECT started_at FROM runs WHERE id = ? AND local_date IS NULL", [runId]),
      (raw) => decodeRow(StartRow, "zoneFill.restored", raw),
    );
    for (const { started_at } of rows) {
      const date = localDateOf(started_at, timeZone);
      yield* writeZone(sql, { date, runId }, timeZone, changeSeq);
    }
  });

/**
 * Gives each run of `runs` without a time zone the zone of the runner and its local
 * date, and computes the critical power, the load and the daily series of
 * these days again. A store without such a run stays as it is.
 */
export const fillRunZones = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<FilledRun>,
  timeZone: string,
  changeSeq: number,
  loads: ReadonlyArray<ZoneFillLoad>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const baseByRun = new Map(Arr.map(loads, (entry) => [entry.runId, entry.loadBase] as const));
    const activeBefore = yield* readActiveSource(sql);
    for (const run of runs) {
      // A run whose samples cannot be read keeps its stored base.
      const read = baseByRun.get(run.runId);
      if (run.takesZone) {
        yield* writeZone(sql, run, timeZone, changeSeq);
      }
      if (read !== undefined && (run.takesZone || run.previousCpWatts !== run.leveretCpWatts)) {
        yield* sql.exec("UPDATE runs SET load_base = ? WHERE id = ?", [read, run.runId]);
      }
    }
    if (runs.length > 0) {
      yield* recomputeModels(sql, { activeBefore, fromDate: null, changeSeq });
    }
  });

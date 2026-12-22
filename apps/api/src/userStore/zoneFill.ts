/**
 * The time zone of the runs from before migration 10. The first zone of the
 * settings gives each of them its local date. Each stored value is then the
 * value of an ingest in that zone.
 */
import type { DatedPowerCurve } from "@leveret/models/CriticalPower";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DEFAULT_TIME_ZONE, localDateOf } from "../time/localDate.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale } from "./predictionState.ts";
import {
  StaleZoneFillError,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  decodeRow,
  fitStoredCp,
  migrateStore,
  readMetaInteger,
  recomputeFitnessDaily,
  storedRunLoad,
  type StoredLoad,
} from "./store.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);

const FillRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  local_date: Schema.NullOr(Schema.String),
  load_base: NullableFinite,
  duration_sec: Schema.Finite,
  stryd_cp_watts: NullableFinite,
  average_power_w: NullableFinite,
  leveret_cp_watts: NullableFinite,
  sample_object_key: Schema.String,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
});

const CurvePointRow = Schema.Struct({
  run_id: Schema.String,
  duration_sec: Schema.Finite,
  watts: Schema.Finite,
});

/** A run whose fitted critical power changes with the fill, so its load needs its samples. */
export interface ZoneFillRun extends StoredLoad {
  readonly runId: string;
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
  readonly wPrimeJoules: number | null;
}

const readCurvePoints = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyMap<string, DatedPowerCurve["points"]>, UserStoreError, R> =>
  Effect.gen(function* () {
    const pointsByRun = new Map<string, DatedPowerCurve["points"]>();
    const rows = yield* sql.exec(
      "SELECT run_id, duration_sec, watts FROM run_best_powers ORDER BY duration_sec ASC",
    );
    for (const raw of rows) {
      const row = yield* decodeRow(CurvePointRow, "zoneFill.bestPowers", raw);
      const points = pointsByRun.get(row.run_id) ?? [];
      pointsByRun.set(row.run_id, [
        ...points,
        { durationSeconds: row.duration_sec, watts: row.watts },
      ]);
    }
    return pointsByRun;
  });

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
 */
const planFill = <R>(
  sql: UserStoreSql<R>,
  timeZone: string,
): Effect.Effect<ReadonlyArray<FilledRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* Effect.forEach(
      yield* sql.exec(
        `SELECT r.id, r.started_at, r.local_date, r.load_base, r.duration_sec, r.stryd_cp_watts,
                r.average_power_w, r.sample_object_key, r.trim_start_sec, r.trim_end_sec,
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
    const curves: ReadonlyArray<DatedPowerCurve> = Arr.map(rows, (row) => ({
      date: dateOf(row),
      points: pointsByRun.get(row.id) ?? [],
    }));
    const filled: Array<FilledRun> = [];
    for (const row of rows) {
      const date = dateOf(row);
      if (date >= firstDay) {
        const { cpWatts, wPrimeJoules } = fitStoredCp(curves, date);
        filled.push({
          runId: row.id,
          date,
          takesZone: row.local_date === null,
          previousCpWatts: row.leveret_cp_watts,
          leveretCpWatts: cpWatts,
          wPrimeJoules,
          loadBase: row.load_base,
          durationSec: row.duration_sec,
          strydCpWatts: row.stryd_cp_watts,
          averagePowerW: row.average_power_w,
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
  { date, runId }: FilledRun,
  timeZone: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("UPDATE runs SET time_zone = ?, local_date = ? WHERE id = ?", [
      timeZone,
      date,
      runId,
    ]);
    yield* sql.exec("UPDATE cp_history SET date = ? WHERE run_id = ?", [date, runId]);
    yield* sql.exec("UPDATE best_efforts SET date = ? WHERE run_id = ?", [date, runId]);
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
    for (const run of runs) {
      // A run whose samples cannot be read keeps its stored base.
      const read = baseByRun.get(run.runId);
      const loadBase = read === undefined ? run.loadBase : read;
      if (run.takesZone) {
        yield* writeZone(sql, run, timeZone);
      }
      yield* sql.exec("UPDATE cp_history SET w_prime_joules = ? WHERE run_id = ?", [
        run.wPrimeJoules,
        run.runId,
      ]);
      if (run.takesZone || run.previousCpWatts !== run.leveretCpWatts) {
        yield* sql.exec("UPDATE runs SET load = ?, load_base = ?, change_seq = ? WHERE id = ?", [
          storedRunLoad({ ...run, loadBase }, run.leveretCpWatts),
          loadBase,
          changeSeq,
          run.runId,
        ]);
        yield* sql.exec(
          "UPDATE cp_history SET leveret_cp_watts = ?, change_seq = ? WHERE run_id = ?",
          [run.leveretCpWatts, changeSeq, run.runId],
        );
      }
    }
    if (runs.length > 0) {
      yield* markPredictionsStale(sql, FIRST_PREDICTION_DAY);
      yield* recomputeFitnessDaily(sql, changeSeq);
    }
  });

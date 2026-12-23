/**
 * The stored race predictions: one row for each run and each distance, and
 * one row for each marked race from the data before its day
 * (docs/architecture/decisions/0010-models.md).
 *
 * A write only stores the first day whose predictions are old. The next read
 * computes the rows from that day on, one time and in one transaction. The
 * rows depend only on the stored runs and settings, and not on their order.
 */
import { PredictionRefusal } from "@leveret/contract/Prediction";
import { PowerSource } from "@leveret/contract/Recording";
import { RunPowerSource } from "@leveret/contract/Runs";
import type { GoalRace } from "@leveret/contract/Plan";
import { CpMode } from "@leveret/contract/Settings";
import { IsoDate } from "@leveret/contract/Workouts";
import {
  isPredictedDistance,
  type Prediction,
  PREDICTION_MODEL,
  type PredictionModel,
  requiredCpWatts,
} from "@leveret/models/Prediction";
import {
  backtestReport,
  type CpChoice,
  type HistoryRun,
  type PredictionHistory,
  predictionHistory,
} from "@leveret/models/PredictionHistory";
import { isOnActiveScale, type MeasuredPowerSource } from "@leveret/models/PowerSource";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { effectiveCpWatts } from "../plan/effectiveCp.ts";
import { addDays, localDateOf, StoredMoment } from "../time/localDate.ts";
import { getPlan } from "./plan.ts";
import { readActiveSource } from "./activeSource.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale } from "./predictionState.ts";
import { isRaceRun, RaceChoice } from "./raceMark.ts";
import {
  decodeRow,
  type PredictionSource,
  type SqlParam,
  type SqlRow,
  type StoredList,
  type StoredPrediction,
  type StoredPredictionEffect,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  migrateStore,
  orLogged,
  readableList,
  readableRows,
  readTimeZone,
  runDayOf,
} from "./store.ts";

/** 5 km, 10 km, the half marathon and the marathon, in meters. */
const STANDARD_DISTANCES_M: ReadonlyArray<number> = [5000, 10_000, 21_097.5, 42_195];

/** The distance of the history and of the effect of a run without a goal race. */
const DEFAULT_DISTANCE_M = 21_097.5;

/** The days of the history that a document holds. */
const HISTORY_DAYS = 180;

const NullableFinite = Schema.NullOr(Schema.Finite);

const Positive = Schema.Finite.check(Schema.isGreaterThan(0));

const NullablePositive = Schema.NullOr(Positive);

const RunRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(IsoDate),
  duration_sec: Schema.Finite,
  distance_m: Schema.Finite,
  average_power_w: NullableFinite,
  average_speed_mps: NullableFinite,
  race_choice: Schema.NullOr(RaceChoice),
  power_source: RunPowerSource,
});

const CurvePointRow = Schema.Struct({
  run_id: Schema.String,
  duration_sec: Schema.Finite,
  watts: Schema.Finite,
});

const EffortRow = Schema.Struct({
  run_id: Schema.String,
  distance_m: Schema.Finite,
  elapsed_seconds: Schema.Finite,
});

const CpSettingRow = Schema.Struct({
  date: IsoDate,
  cp_mode: CpMode,
  manual_cp_watts: NullableFinite,
  manual_cp_source: Schema.NullOr(PowerSource),
});

const CpSource = Schema.Literals(["manual", "fitted"]);

const StateRow = Schema.Struct({
  stale_from: Schema.NullOr(Schema.String),
  model_version: Schema.NullOr(Schema.String),
  computed_at: Schema.Finite,
  cp_watts: NullablePositive,
  cp_source: Schema.NullOr(CpSource),
  refusal: Schema.NullOr(PredictionRefusal),
});

/** A row with the limits of the contract, so a document with it always encodes. */
const PredictionRow = Schema.Struct({
  date: IsoDate,
  distance_m: Positive,
  run_id: Schema.NullOr(Schema.NonEmptyString),
  started_at: Schema.Finite,
  seconds: Positive,
  low_seconds: Positive,
  high_seconds: Positive,
  power_watts: Positive,
  range_source: Schema.Literals(["own-races", "published"]),
  riegel_seconds: NullablePositive,
  daniels_seconds: NullablePositive,
});

const RaceRow = Schema.Struct({
  run_id: Schema.NonEmptyString,
  date: IsoDate,
  distance_m: Positive,
  actual_seconds: Positive,
  seconds: Positive,
  low_seconds: Positive,
  high_seconds: Positive,
  riegel_seconds: NullablePositive,
  daniels_seconds: NullablePositive,
});

/**
 * The rows that decode. A prediction goes on from the healthy runs, power
 * points and best efforts. `GET /fitness` names the runs of the first two, and
 * `GET /records` names those of the best efforts. A state that does not decode
 * starts a new computation.
 */
const decodeRows = <S extends Schema.Top>(
  schema: S,
  operation: string,
  rows: ReadonlyArray<SqlRow>,
): Effect.Effect<ReadonlyArray<S["Type"]>, never, S["DecodingServices"]> =>
  readableRows(rows, (row) => decodeRow(schema, operation, row));

/** The rows of a computation. One that does not decode fails, and `repaired` computes them again. */
const decodeComputed = <S extends Schema.Top>(
  schema: S,
  operation: string,
  rows: ReadonlyArray<SqlRow>,
): Effect.Effect<ReadonlyArray<S["Type"]>, UserStoreError, S["DecodingServices"]> =>
  Effect.forEach(rows, (row) => decodeRow(schema, operation, row));

/** Reads the predictions. After a failure it computes each row again from the runs, one time. */
const repaired = <R, A, E>(
  sql: UserStoreSql<R>,
  read: Effect.Effect<A, E | UserStoreError, R>,
): Effect.Effect<A, E | UserStoreError, R> =>
  Effect.catchIf(read, Schema.is(UserStoreError), ({ operation }) =>
    Effect.logError("The stored predictions do not read", { operation }).pipe(
      Effect.andThen(markPredictionsStale(sql, FIRST_PREDICTION_DAY)),
      Effect.andThen(read),
    ),
  );

/** The values of each run identifier, in the order of the rows. */
const groupByRun = <Row extends { readonly run_id: string }, Value>(
  rows: ReadonlyArray<Row>,
  toValue: (row: Row) => Value,
): ReadonlyMap<string, ReadonlyArray<Value>> => {
  const byRun = new Map<string, Array<Value>>();
  for (const row of rows) {
    const values = byRun.get(row.run_id) ?? [];
    values.push(toValue(row));
    byRun.set(row.run_id, values);
  }
  return byRun;
};

/**
 * The runs with their efforts. A run of the source that is not active gives
 * no power curve to the fit. The scale of the critical power in use decides
 * which average powers count, and each run gives its race times.
 */
const loadHistoryRuns = <R>(
  sql: UserStoreSql<R>,
  goalRace: GoalRace | null,
  active: MeasuredPowerSource | null,
): Effect.Effect<ReadonlyArray<HistoryRun>, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    const runs = yield* decodeRows(
      RunRow,
      "predictions.runs",
      yield* sql.exec(
        `SELECT id, started_at, local_date, duration_sec, distance_m, average_power_w,
                average_speed_mps, race_choice, power_source
         FROM runs`,
      ),
    );
    const curves = groupByRun(
      yield* decodeRows(
        CurvePointRow,
        "predictions.bestPowers",
        yield* sql.exec("SELECT run_id, duration_sec, watts FROM run_best_powers"),
      ),
      (row) => ({ durationSeconds: row.duration_sec, watts: row.watts }),
    );
    const efforts = groupByRun(
      yield* decodeRows(
        EffortRow,
        "predictions.bestEfforts",
        yield* sql.exec("SELECT run_id, distance_m, elapsed_seconds FROM best_efforts"),
      ),
      (row) => ({ distanceM: row.distance_m, seconds: row.elapsed_seconds }),
    );
    return Arr.map(runs, (row) => {
      const isActive = isOnActiveScale(row.power_source, active);
      const date = runDayOf(row, settingsZone);
      return {
        id: row.id,
        date,
        startedAtMs: row.started_at,
        durationSec: row.duration_sec,
        distanceM: row.distance_m,
        averagePowerW: row.average_power_w,
        averageSpeedMps: row.average_speed_mps,
        isRace: isRaceRun({ choice: row.race_choice, date, distanceM: row.distance_m }, goalRace),
        powerSource: row.power_source,
        powerCurve: isActive ? (curves.get(row.id) ?? []) : [],
        efforts: efforts.get(row.id) ?? [],
      };
    });
  });

type CpSetting = typeof CpSettingRow.Type;

/** The settings that read, and the days of the other ones. */
const readCpSettings = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredList<CpSetting>, UserStoreError, R> =>
  Effect.flatMap(
    sql.exec(
      "SELECT date, cp_mode, manual_cp_watts, manual_cp_source FROM cp_settings ORDER BY date ASC",
    ),
    (rows) =>
      readableList(rows, (row) => decodeRow(CpSettingRow, "predictions.cpSettings", row), "date"),
  );

/** The critical power in use on a day: the setting of that day, or the fitted one before each setting. */
const chooseCpFrom =
  (settings: ReadonlyArray<CpSetting>, active: MeasuredPowerSource | null) =>
  (date: string, fittedCpWatts: number | null): CpChoice | null => {
    const setting = Option.match(
      Arr.findLast(settings, (entry) => entry.date <= date),
      {
        onNone: () => ({ cpMode: "auto" as const, manualCpWatts: null, source: null }),
        onSome: (entry) => ({
          cpMode: entry.cp_mode,
          manualCpWatts: entry.manual_cp_watts,
          source: entry.manual_cp_source,
        }),
      },
    );
    const watts = effectiveCpWatts(setting, fittedCpWatts);
    if (watts === null) {
      return null;
    }
    return effectiveCpWatts(setting, null) === null
      ? { watts, source: "fitted", powerSource: active }
      : { watts, source: "manual", powerSource: setting.source ?? active };
  };

/**
 * The distance of the goal race in meters, to 0.1 m. A distance outside the
 * model keeps its digits, because the rounded one can be inside the limits.
 */
const goalDistanceM = (goalRace: GoalRace | null): number | null => {
  if (goalRace === null) {
    return null;
  }
  const meters = goalRace.distanceKm * 1000;
  return isPredictedDistance(meters) ? Math.round(meters * 10) / 10 : meters;
};

/** The goal race, or `null` without a plan that reads. */
const readGoalRace = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<GoalRace | null, UserStoreMigrationError, R> =>
  Effect.map(orLogged(getPlan(sql)), (plan) => Option.getOrNull(plan)?.goalRace ?? null);

/** The columns that a point and a race share, in the order of `PREDICTION_COLUMNS`. */
const predictionValues = (
  prediction: Prediction,
  cp: CpChoice,
  modelVersion: string,
): ReadonlyArray<SqlParam> => [
  prediction.seconds,
  prediction.lowSeconds,
  prediction.highSeconds,
  prediction.powerWatts,
  cp.watts,
  cp.source,
  prediction.rangeSource,
  prediction.riegelSeconds,
  prediction.danielsSeconds,
  modelVersion,
];

const PREDICTION_COLUMNS = `seconds, low_seconds, high_seconds, power_watts, cp_watts, cp_source,
  range_source, riegel_seconds, daniels_seconds, model_version`;

const writeHistory = <R>(
  sql: UserStoreSql<R>,
  { points, races }: PredictionHistory,
  modelVersion: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    for (const { cp, date, distanceM, prediction, run } of points) {
      yield* sql.exec(
        `INSERT INTO predictions (date, distance_m, run_id, started_at, ${PREDICTION_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          date,
          distanceM,
          run?.id ?? null,
          run?.startedAtMs ?? 0,
          ...predictionValues(prediction, cp, modelVersion),
        ],
      );
    }
    for (const { actualSeconds, cp, date, distanceM, prediction, runId } of races) {
      yield* sql.exec(
        `INSERT INTO race_predictions (run_id, date, distance_m, actual_seconds, ${PREDICTION_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [runId, date, distanceM, actualSeconds, ...predictionValues(prediction, cp, modelVersion)],
      );
    }
  });

const readRaces = <R>(
  sql: UserStoreSql<R>,
  before: string | null,
): Effect.Effect<ReadonlyArray<typeof RaceRow.Type>, UserStoreError, R> =>
  Effect.flatMap(
    sql.exec(
      `SELECT r.run_id, r.date, r.distance_m, r.actual_seconds, r.seconds, r.low_seconds,
              r.high_seconds, r.riegel_seconds, r.daniels_seconds
       FROM race_predictions r
       JOIN runs ON runs.id = r.run_id
       WHERE ? IS NULL OR r.date < ?
       ORDER BY r.date ASC, runs.started_at ASC, r.run_id ASC`,
      [before, before],
    ),
    (rows) => decodeComputed(RaceRow, "predictions.races", rows),
  );

/** A state from which the next read computes each row again. */
const OLD_STATE: typeof StateRow.Type = {
  stale_from: FIRST_PREDICTION_DAY,
  model_version: null,
  computed_at: 0,
  cp_watts: null,
  cp_source: null,
  refusal: null,
};

/** The state of the rows. One that does not read counts as old, and the computation replaces it. */
const readState = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<typeof StateRow.Type, UserStoreError, R> =>
  Effect.gen(function* () {
    const [state] = yield* decodeRows(
      StateRow,
      "predictions.state",
      yield* sql.exec(
        `SELECT stale_from, model_version, computed_at, cp_watts, cp_source, refusal
         FROM prediction_state WHERE id = 1`,
      ),
    );
    return state ?? OLD_STATE;
  });

/** The first day to compute, or `null` when each row is current. */
const firstStaleDay = (state: typeof StateRow.Type, version: string): string | null =>
  state.model_version === version ? state.stale_from : FIRST_PREDICTION_DAY;

/**
 * Computes the rows from the first old day on. A store with current rows
 * stays as it is. Runs inside the transaction of the read.
 */
const refreshPredictions = <R>(
  sql: UserStoreSql<R>,
  goalRace: GoalRace | null,
  model: PredictionModel,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const from = firstStaleDay(yield* readState(sql), model.version);
    if (from === null) {
      return;
    }
    const goalM = goalDistanceM(goalRace);
    const { items: settings } = yield* readCpSettings(sql);
    const active = yield* readActiveSource(sql);
    const history = predictionHistory(
      {
        runs: yield* loadHistoryRuns(sql, goalRace, active),
        distancesM: Arr.dedupe([...STANDARD_DISTANCES_M, ...(goalM === null ? [] : [goalM])]),
        stateDates: Arr.map(settings, (entry) => entry.date),
        chooseCp: chooseCpFrom(settings, active),
        from,
        priorErrors: Arr.map(yield* readRaces(sql, from), (race) => ({
          date: race.date,
          error: Math.log(race.actual_seconds / race.seconds),
        })),
      },
      model,
    );
    yield* sql.exec("DELETE FROM predictions WHERE date >= ?", [from]);
    yield* sql.exec("DELETE FROM race_predictions WHERE date >= ?", [from]);
    yield* writeHistory(sql, history, model.version);
    const { cp, refusal } = history.current;
    yield* sql.exec(
      `UPDATE prediction_state
       SET stale_from = NULL, model_version = ?, computed_at = ?, cp_watts = ?, cp_source = ?, refusal = ?
       WHERE id = 1`,
      [
        model.version,
        yield* Clock.currentTimeMillis,
        cp?.watts ?? null,
        cp?.source ?? null,
        refusal,
      ],
    );
  });

const toStoredPrediction = (row: typeof PredictionRow.Type): StoredPrediction => ({
  date: row.date,
  distanceM: row.distance_m,
  runId: row.run_id,
  startedAt: row.started_at,
  seconds: row.seconds,
  lowSeconds: row.low_seconds,
  highSeconds: row.high_seconds,
  powerWatts: row.power_watts,
  rangeSource: row.range_source,
  riegelSeconds: row.riegel_seconds,
  danielsSeconds: row.daniels_seconds,
});

/** The rows that a condition with its order selects. */
const selectPredictions = <R>(
  sql: UserStoreSql<R>,
  condition: string,
  params: ReadonlyArray<SqlParam>,
): Effect.Effect<ReadonlyArray<StoredPrediction>, UserStoreError, R> =>
  Effect.flatMap(
    sql.exec(
      `SELECT date, distance_m, run_id, started_at, seconds, low_seconds, high_seconds,
              power_watts, range_source, riegel_seconds, daniels_seconds
       FROM predictions ${condition}`,
      params,
    ),
    (rows) =>
      Effect.map(
        decodeComputed(PredictionRow, "predictions.rows", rows),
        Arr.map(toStoredPrediction),
      ),
  );

const OLDEST_FIRST = "ORDER BY distance_m ASC, date ASC, started_at ASC, run_id ASC";
const NEWEST_FIRST = "ORDER BY date DESC, started_at DESC, run_id DESC";

const latestPrediction = <R>(
  sql: UserStoreSql<R>,
  distanceM: number,
): Effect.Effect<StoredPrediction | null, UserStoreError, R> =>
  Effect.map(
    selectPredictions(sql, `WHERE distance_m = ? ${NEWEST_FIRST} LIMIT 1`, [distanceM]),
    (rows) => rows[0] ?? null,
  );

/** What the goal of the runner needs at the current speed per watt. */
const targetOf = (
  goalRace: GoalRace,
  goal: StoredPrediction,
  cpWatts: number,
  { calibration }: PredictionModel,
): PredictionSource["target"] => {
  const targetSeconds = (goalRace.targetMinSec + goalRace.targetMaxSec) / 2;
  const speedPerWatt = goal.distanceM / (goal.seconds * goal.powerWatts);
  const required = requiredCpWatts(goal.distanceM, targetSeconds, speedPerWatt, calibration);
  return required === null
    ? null
    : {
        targetSeconds,
        requiredCpWatts: required,
        gapWatts: required - cpWatts,
        insideRange: goal.lowSeconds <= targetSeconds && targetSeconds <= goal.highSeconds,
      };
};

const toBacktest = (races: ReadonlyArray<typeof RaceRow.Type>): PredictionSource["backtest"] =>
  backtestReport(
    Arr.map(races, (race) => ({
      date: race.date,
      runId: race.run_id,
      distanceM: race.distance_m,
      actualSeconds: race.actual_seconds,
      predictedSeconds: race.seconds,
      lowSeconds: race.low_seconds,
      highSeconds: race.high_seconds,
      riegelSeconds: race.riegel_seconds,
      danielsSeconds: race.daniels_seconds,
    })),
  );

/** Reads the prediction of the runner. It first computes the rows that are old. */
export const getPrediction = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<PredictionSource, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    repaired(
      sql,
      Effect.gen(function* () {
        const goalRace = yield* readGoalRace(sql);
        yield* refreshPredictions(sql, goalRace, model);
        const state = yield* readState(sql);
        const goalM = goalDistanceM(goalRace);
        const current = (distanceM: number | null) =>
          distanceM === null || state.refusal !== null
            ? Effect.succeed(null)
            : latestPrediction(sql, distanceM);
        const goal = yield* current(goalM);
        const standard = yield* Effect.forEach(STANDARD_DISTANCES_M, current);
        const today = localDateOf(nowMs, yield* readTimeZone(sql));
        const cp =
          state.cp_watts === null || state.cp_source === null
            ? null
            : { watts: state.cp_watts, source: state.cp_source };
        return {
          modelVersion: model.version,
          computedAt: state.computed_at,
          cp,
          refusal: state.refusal,
          goalRace,
          goal,
          target:
            goalRace === null || goal === null || cp === null
              ? null
              : targetOf(goalRace, goal, cp.watts, model),
          standard: Arr.filter(standard, (row) => row !== null),
          history: yield* selectPredictions(
            sql,
            `WHERE distance_m = ? AND date >= ? ${OLDEST_FIRST}`,
            [goalM ?? DEFAULT_DISTANCE_M, addDays(today, -HISTORY_DAYS)],
          ),
          backtest: toBacktest(yield* readRaces(sql, null)),
          unreadableCpDates: (yield* readCpSettings(sql)).unreadableIds,
        };
      }),
    ),
  );

/**
 * The predicted time before and after a run, for the goal distance or for
 * the half marathon. `null` without a prediction before the run.
 */
export const getPredictionEffect = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<StoredPredictionEffect | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    repaired(
      sql,
      Effect.gen(function* () {
        const goalRace = yield* readGoalRace(sql);
        yield* refreshPredictions(sql, goalRace, model);
        const distanceM = goalDistanceM(goalRace) ?? DEFAULT_DISTANCE_M;
        const [after] = yield* selectPredictions(sql, "WHERE distance_m = ? AND run_id = ?", [
          distanceM,
          runId,
        ]);
        if (after === undefined) {
          return null;
        }
        const [before] = yield* selectPredictions(
          sql,
          `WHERE distance_m = ? AND (date, started_at, run_id) < (?, ?, ?) ${NEWEST_FIRST} LIMIT 1`,
          [distanceM, after.date, after.startedAt, runId],
        );
        return before === undefined
          ? null
          : { distanceM, beforeSeconds: before.seconds, afterSeconds: after.seconds };
      }),
    ),
  );

/** Computes the predictions that are old, so the export reads current rows. */
export const updatePredictions = <R>(
  sql: UserStoreSql<R>,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      yield* repaired(sql, refreshPredictions(sql, yield* readGoalRace(sql), model));
    }),
  );

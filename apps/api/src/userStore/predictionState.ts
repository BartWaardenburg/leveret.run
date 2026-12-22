/**
 * The writes that a change of the store does for the predictions: the first
 * day whose predictions are old, the critical power settings by day, and the
 * race mark of a run on the goal day. Each function runs inside the
 * transaction of the write that it belongs to.
 */
import type { CpMode } from "@leveret/contract/Settings";
import * as Effect from "effect/Effect";
import type { UserStoreError, UserStoreSql } from "./schema.ts";

/** A day before each run. All predictions are old from this day on. */
export const FIRST_PREDICTION_DAY = "0001-01-01";

/** Makes the predictions from `date` on old. The next read computes them again, one time. */
export const markPredictionsStale = <R>(
  sql: UserStoreSql<R>,
  date: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      "UPDATE prediction_state SET stale_from = MIN(COALESCE(stale_from, ?), ?) WHERE id = 1",
      [date, date],
    ),
  );

/**
 * Stores the critical power setting from `today` on. Earlier days keep the
 * setting that they had, so a later computation gives the same predictions.
 */
export const recordCpSetting = <R>(
  sql: UserStoreSql<R>,
  today: string,
  setting: { readonly cpMode: CpMode; readonly manualCpWatts: number | null },
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    // A change of the time zone can move today to before the last entry.
    yield* sql.exec("DELETE FROM cp_settings WHERE date >= ?", [today]);
    yield* sql.exec("INSERT INTO cp_settings (date, cp_mode, manual_cp_watts) VALUES (?, ?, ?)", [
      today,
      setting.cpMode,
      setting.manualCpWatts,
    ]);
    yield* markPredictionsStale(sql, today);
  });

/** A run on the goal day within 3 % of the goal distance. */
const IS_GOAL_RACE = `EXISTS (
  SELECT 1 FROM training_plan p
  WHERE p.goal_race IS NOT NULL
    AND json_extract(p.goal_race, '$.date') = runs.local_date
    AND ABS(runs.distance_m - 1000 * json_extract(p.goal_race, '$.distanceKm'))
      <= 30 * json_extract(p.goal_race, '$.distanceKm')
)`;

/** Marks a new run as a race when it is the goal race of the plan. */
export const markNewGoalRace = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(sql.exec(`UPDATE runs SET is_race = 1 WHERE id = ? AND ${IS_GOAL_RACE}`, [runId]));

/** Marks the stored runs that are the goal race of a new goal. */
export const markStoredGoalRaces = <R>(
  sql: UserStoreSql<R>,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(`UPDATE runs SET is_race = 1, change_seq = ? WHERE is_race = 0 AND ${IS_GOAL_RACE}`, [
      changeSeq,
    ]),
  );

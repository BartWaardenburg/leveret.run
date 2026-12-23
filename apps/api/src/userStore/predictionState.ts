/**
 * The writes that a change of the store does for the predictions: the first
 * day whose predictions are old, and the critical power settings by day. Each
 * function runs inside the transaction of the write that it belongs to.
 */
import type { PowerSource } from "@leveret/contract/Recording";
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

/** Stores the power source of the manual critical power that is set from `today` on. */
export const recordManualCpSource = <R>(
  sql: UserStoreSql<R>,
  today: string,
  source: PowerSource | null,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec("UPDATE cp_settings SET manual_cp_source = ? WHERE date = ?", [source, today]),
  );

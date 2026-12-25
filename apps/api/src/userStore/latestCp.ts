/**
 * Reads only the latest non-null fitted critical power from `cp_history` using
 * `idx_cp_history_date` so plan and watch-sync queries avoid scanning the table.
 */
import * as Effect from "effect/Effect";
import { decodeRow, type UserStoreError, type UserStoreSql } from "./schema.ts";
import { latestFittedCpWatts, RawCpHistoryRow, readCpHistory } from "./store.ts";

/** Query for the latest non-null fitted critical power, indexed by `idx_cp_history_date`. */
export const LATEST_CP_QUERY = `SELECT run_id AS id, date, run_id, leveret_cp_watts, stryd_cp_watts, w_prime_joules
  FROM cp_history INDEXED BY idx_cp_history_date
  WHERE leveret_cp_watts IS NOT NULL
  ORDER BY date DESC, change_seq DESC, rowid DESC
  LIMIT 1`;

/**
 * Reads the latest readable `leveret_cp_watts` from `cp_history`. Falls back
 * to scanning `cp_history` when the newest row fails to decode so an
 * unreadable latest row still leaves an earlier fit in use.
 */
export const readLatestFittedCpWatts = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.flatMap(sql.exec(LATEST_CP_QUERY), ([row]) =>
    row === undefined
      ? Effect.succeed(null)
      : decodeRow(RawCpHistoryRow, "readLatestFittedCpWatts", row).pipe(
          Effect.map((decoded) => decoded.leveret_cp_watts),
          Effect.catch(() => Effect.map(readCpHistory(sql), latestFittedCpWatts)),
        ),
  );

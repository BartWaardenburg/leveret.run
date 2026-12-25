/**
 * Reads only the latest non-null fitted critical power from `cp_history` so
 * plan and watch-sync queries avoid scanning the full history table.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeRow, type UserStoreError, type UserStoreSql } from "./schema.ts";
import { latestFittedCpWatts, readCpHistory } from "./store.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);

const LatestCpRow = Schema.Struct({
  date: Schema.String,
  run_id: Schema.String,
  leveret_cp_watts: NullableFinite,
  stryd_cp_watts: NullableFinite,
  w_prime_joules: NullableFinite,
});

/**
 * Reads the latest readable `leveret_cp_watts` from `cp_history`. Falls back
 * to scanning `cp_history` when the newest row fails to decode so an
 * unreadable latest row still leaves an earlier fit in use.
 */
export const readLatestFittedCpWatts = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.flatMap(
    sql.exec(
      `SELECT run_id AS id, date, run_id, leveret_cp_watts, stryd_cp_watts, w_prime_joules
       FROM cp_history
       WHERE leveret_cp_watts IS NOT NULL
       ORDER BY date DESC, change_seq DESC, rowid DESC
       LIMIT 1`,
    ),
    ([row]) =>
      row === undefined
        ? Effect.succeed(null)
        : decodeRow(LatestCpRow, "readLatestFittedCpWatts", row).pipe(
            Effect.map((decoded) => decoded.leveret_cp_watts),
            Effect.catch(() => Effect.map(readCpHistory(sql), latestFittedCpWatts)),
          ),
  );

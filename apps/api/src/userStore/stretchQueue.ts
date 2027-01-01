/**
 * The pairs of a run and a stretch that wait for the search for attempts.
 *
 * A write that can change the attempts puts its pairs here in its own
 * transaction, so a crash loses none. `stretchMatching.ts` does the work.
 * The stored box of a run leaves out the stretches that lie outside its
 * ground, without a read of its samples. A run without a stored box always
 * waits, because its ground is not known.
 *
 * Each function runs inside the transaction of the write that it belongs to.
 */
import type { StretchRange, TrackBox } from "@leveret/models/Stretch";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeRow, type UserStoreError, type UserStoreSql } from "./schema.ts";

/** The first wait after a failed try. Each next try doubles it, up to the longest wait. */
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60 * 60 * 1000;

/** Trimmed ranges and attempts are rounded, so this difference is no difference. */
const ROUNDING_SEC = 0.1;

/** The pairs of one run or one stretch. The source of a stretch always counts, also without a line. */
const candidatesOf = (column: "r.id" | "s.id"): string =>
  `INSERT INTO stretch_matches (run_id, stretch_id, state, tries)
   SELECT r.id, s.id, 'pending', 0
   FROM stretches s CROSS JOIN runs r LEFT JOIN run_boxes b ON b.run_id = r.id
   WHERE ${column} = ? AND (
     s.source_run_id = r.id OR (
       s.line IS NOT NULL AND (
         b.run_id IS NULL OR (
           s.start_lat BETWEEN b.min_lat AND b.max_lat
           AND s.start_lon BETWEEN b.min_lon AND b.max_lon
           AND s.end_lat BETWEEN b.min_lat AND b.max_lat
           AND s.end_lon BETWEEN b.min_lon AND b.max_lon
         )
       )
     )
   )
   ON CONFLICT (run_id, stretch_id) DO UPDATE SET state = 'pending', tries = 0`;

/** Stores the ground of a run, or that the run has no GPS. */
export const saveRunBox = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  box: TrackBox | null,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `INSERT INTO run_boxes (run_id, min_lat, min_lon, max_lat, max_lon)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (run_id) DO UPDATE SET
         min_lat = excluded.min_lat,
         min_lon = excluded.min_lon,
         max_lat = excluded.max_lat,
         max_lon = excluded.max_lon`,
      [runId, box?.minLat ?? null, box?.minLon ?? null, box?.maxLat ?? null, box?.maxLon ?? null],
    ),
  );

/** Puts a new or a changed run against each stretch. */
export const queueRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<void, UserStoreError, R> => Effect.asVoid(sql.exec(candidatesOf("r.id"), [runId]));

/** Puts a new stretch with a line against each run. */
export const queueStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(sql.exec(candidatesOf("s.id"), [stretchId]));

/** Removes the attempts of a run outside its new trim at once, and searches the run again. */
export const queueTrimmedRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  trim: StretchRange | null,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    if (trim !== null) {
      yield* sql.exec(
        `DELETE FROM stretch_attempts
         WHERE run_id = ? AND (start_sec < ? OR start_sec + elapsed_seconds > ?)`,
        [runId, trim.startSec - ROUNDING_SEC, trim.endSec + ROUNDING_SEC],
      );
    }
    yield* queueRun(sql, runId);
  });

/** Removes the attempts, the ground and the waiting pairs of a run. */
export const forgetRunMatches = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("DELETE FROM stretch_attempts WHERE run_id = ?", [runId]);
    yield* sql.exec("DELETE FROM stretch_matches WHERE run_id = ?", [runId]);
    yield* sql.exec("DELETE FROM run_boxes WHERE run_id = ?", [runId]);
  });

const TriesRow = Schema.Struct({ tries: Schema.NullOr(Schema.Finite) });

/** The time until the next search, or `null` when no pair waits. */
export const nextSearchMs = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw = { tries: null }] = yield* sql.exec(
      "SELECT MIN(tries) AS tries FROM stretch_matches WHERE state = 'pending'",
    );
    const { tries } = yield* decodeRow(TriesRow, "nextSearchMs", raw);
    if (tries === null) {
      return null;
    }
    return tries === 0 ? 0 : Math.min(FIRST_RETRY_MS * 2 ** (tries - 1), LONGEST_RETRY_MS);
  });

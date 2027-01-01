/**
 * Upserts for run child rows (`run_best_powers`, `best_efforts`, and `run_step_results`).
 * Each function runs inside the caller's transaction.
 */
import * as Effect from "effect/Effect";
import type {
  BestPowerInput,
  RecordRunInput,
  StoredRunMetricsUpdate,
  UserStoreError,
  UserStoreSql,
} from "./schema.ts";

const upsertBestPowers = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  bestPowers: ReadonlyArray<BestPowerInput>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.forEach(
    bestPowers,
    (bp) =>
      sql.exec(
        `INSERT INTO run_best_powers (run_id, duration_sec, watts) VALUES (?, ?, ?)
         ON CONFLICT (run_id, duration_sec) DO UPDATE SET watts = excluded.watts`,
        [runId, bp.durationSec, bp.watts],
      ),
    { discard: true },
  );

const upsertBestEfforts = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  runDate: string,
  bestEfforts: ReadonlyArray<NonNullable<RecordRunInput["bestEfforts"]>[number]>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.forEach(
    bestEfforts,
    (effort) =>
      sql.exec(
        `INSERT INTO best_efforts (run_id, distance_m, elapsed_seconds, date, avg_power, avg_hr)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id, distance_m) DO UPDATE SET
           elapsed_seconds = excluded.elapsed_seconds, date = excluded.date,
           avg_power = excluded.avg_power, avg_hr = excluded.avg_hr`,
        [runId, effort.distanceM, effort.elapsedSeconds, runDate, effort.avgPower, effort.avgHr],
      ),
    { discard: true },
  );

/** Stores the power curve, best efforts, and step results of a recorded run. */
export const insertRunChildren = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
  runDate: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* upsertBestPowers(sql, input.id, input.bestPowers);
    yield* upsertBestEfforts(sql, input.id, runDate, input.bestEfforts ?? []);

    for (const step of input.stepResults ?? []) {
      yield* sql.exec(
        `INSERT INTO run_step_results (
          run_id, step_index, name, kind, is_lap, started_at_sec, ended_at_sec,
          actual_duration_sec, actual_distance_m, average_power_w,
          average_heart_rate_bpm, average_speed_mps, planned_duration_sec,
          planned_distance_m, planned_min_power_w, planned_max_power_w, in_target_pct
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (run_id, step_index) DO UPDATE SET
          name = excluded.name, kind = excluded.kind, is_lap = excluded.is_lap,
          started_at_sec = excluded.started_at_sec, ended_at_sec = excluded.ended_at_sec,
          actual_duration_sec = excluded.actual_duration_sec,
          actual_distance_m = excluded.actual_distance_m,
          average_power_w = excluded.average_power_w,
          average_heart_rate_bpm = excluded.average_heart_rate_bpm,
          average_speed_mps = excluded.average_speed_mps,
          planned_duration_sec = excluded.planned_duration_sec,
          planned_distance_m = excluded.planned_distance_m,
          planned_min_power_w = excluded.planned_min_power_w,
          planned_max_power_w = excluded.planned_max_power_w,
          in_target_pct = excluded.in_target_pct`,
        [
          input.id,
          step.stepIndex,
          step.name,
          step.kind,
          step.isLap === true ? 1 : 0,
          step.startedAtSec,
          step.endedAtSec,
          step.actualDurationSec,
          step.actualDistanceM,
          step.averagePowerW,
          step.averageHeartRateBpm,
          step.averageSpeedMps,
          step.plannedDurationSec,
          step.plannedDistanceM,
          step.plannedMinPowerW,
          step.plannedMaxPowerW,
          step.inTargetPct,
        ],
      );
    }
  });

/** Replaces the derived power curve and best efforts of a trimmed or restored run. */
export const replaceRunDerivedTables = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  runDate: string,
  update: StoredRunMetricsUpdate,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("DELETE FROM run_best_powers WHERE run_id = ?", [runId]);
    yield* upsertBestPowers(sql, runId, update.bestPowers);
    yield* sql.exec("DELETE FROM best_efforts WHERE run_id = ?", [runId]);
    yield* upsertBestEfforts(sql, runId, runDate, update.bestEfforts);
  });

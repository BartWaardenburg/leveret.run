/**
 * The link between a recorded run and its scheduled run. Each function runs
 * inside the transaction of the write that it belongs to.
 */
import { Workout } from "@leveret/contract/Workout";
import { Revision } from "@leveret/contract/Workouts";
import { extentProblem } from "@leveret/workouts/Limits";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeRow, type SqlRow, type UserStoreError, type UserStoreSql } from "./schema.ts";

/** `sr.<scheduledRunId>.<revision>`, the identifier of a prepared run. */
const PREPARED_RUN_ID = /^sr\.(.+)\.(\d+)$/u;

/** The identifier of a prepared run. The recording header repeats it. */
export const preparedRunIdOf = (scheduledRunId: string, revision: number): string =>
  `sr.${scheduledRunId}.${revision}`;

/** The scheduled run that a prepared run identifier names, or `null` for another form. */
const scheduledRunIdOf = (preparedRunId: string): string | null =>
  PREPARED_RUN_ID.exec(preparedRunId)?.[1] ?? null;

/** Writes the scheduled run that a run completed into the run, or none. */
const nameScheduledRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `UPDATE runs SET scheduled_run_id = (SELECT id FROM scheduled_runs WHERE run_id = ?1)
       WHERE id = ?1`,
      [runId],
    ),
  );

/**
 * Completes a scheduled run with a run. The first run keeps the link, and a
 * run keeps its first scheduled run. A run whose scheduled run is gone, or has
 * another run, then names none. With a `revision`, a scheduled run that
 * changed after it also stays as it is.
 */
export const linkRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  scheduledRunId: string,
  changeSeq: number,
  revision: number | null = null,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET status = 'done', run_id = ?1, revision = revision + 1, updated_at = ?2, change_seq = ?3
       WHERE id = ?4 AND run_id IS NULL AND revision = COALESCE(?5, revision)
         AND NOT EXISTS (SELECT 1 FROM scheduled_runs WHERE run_id = ?1)`,
      [runId, nowMs, changeSeq, scheduledRunId, revision],
    );
    yield* nameScheduledRun(sql, runId);
  });

/**
 * Gives the scheduled run of a run to the run that takes its place. It stays
 * done, with the workout that the runner ran. A run that has a scheduled run
 * takes no other one.
 */
export const moveLink = <R>(
  sql: UserStoreSql<R>,
  fromRunId: string,
  toRunId: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET run_id = ?1, revision = revision + 1, updated_at = ?2, change_seq = ?3
       WHERE run_id = ?4 AND NOT EXISTS (SELECT 1 FROM scheduled_runs WHERE run_id = ?1)`,
      [toRunId, nowMs, changeSeq, fromRunId],
    );
    yield* nameScheduledRun(sql, toRunId);
  });

/**
 * Completes the scheduled run of a new recording. The revision of the
 * identifier does not count: the runner can edit or move the run after the
 * watch started it. The first recording keeps the link. A deleted scheduled
 * run has no row, and its identifier never gets a new one.
 */
export const linkRecording = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  preparedRunId: string | null,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const scheduledRunId = preparedRunId === null ? null : scheduledRunIdOf(preparedRunId);
    if (scheduledRunId !== null) {
      yield* linkRun(sql, runId, scheduledRunId, changeSeq);
    }
  });

const FollowedWorkoutRow = Schema.Struct({
  document: Schema.fromJsonString(Workout),
  revision: Revision,
});

/**
 * The saved workout that the scheduled run of a recording follows when it is
 * planned again, or an empty row. A run of a day before `today`, a template
 * and a deleted workout give an empty row. A workout that does not read or
 * breaks a limit also gives one, because the scheduled run would not read.
 */
const readFollowedWorkout = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  today: string,
): Effect.Effect<SqlRow, UserStoreError, R> =>
  Effect.gen(function* () {
    const [row = {}] = yield* sql.exec(
      `SELECT workouts.document, workouts.revision
       FROM scheduled_runs JOIN workouts ON workouts.id = scheduled_runs.workout_id
       WHERE scheduled_runs.run_id = ? AND scheduled_runs.date >= ?
         AND workouts.deleted_at IS NULL`,
      [runId, today],
    );
    return yield* Effect.match(decodeRow(FollowedWorkoutRow, "releaseRun.workout", row), {
      onFailure: () => ({}),
      onSuccess: ({ document }) => (extentProblem(document) === null ? row : {}),
    });
  });

/**
 * Plans the scheduled run of a deleted recording again. A run of today or
 * later takes the current version of its saved workout, as after each other
 * way back to `planned`.
 */
export const releaseRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  today: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const workout = yield* readFollowedWorkout(sql, runId, today);
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET status = 'planned', run_id = NULL, workout_json = COALESCE(?, workout_json),
           workout_revision = COALESCE(?, workout_revision),
           revision = revision + 1, updated_at = ?, change_seq = ?
       WHERE run_id = ?`,
      [workout["document"] ?? null, workout["revision"] ?? null, nowMs, changeSeq, runId],
    );
  });

/** Gives the scheduled run of a restored recording the workout of before the delete. */
export const restoreRunWorkout = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  scheduledRun: SqlRow,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec("UPDATE scheduled_runs SET workout_json = ?, workout_revision = ? WHERE run_id = ?", [
      scheduledRun["workout_json"] ?? null,
      scheduledRun["workout_revision"] ?? null,
      runId,
    ]),
  );

/**
 * Raises the revision of each planned run of today and later that uses a route
 * with a new line, as an edit of its workout does. The watch then gets the new
 * line. A done run and a run of an earlier day keep their revision.
 */
export const refreshRouteRuns = <R>(
  sql: UserStoreSql<R>,
  routeId: string,
  today: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET revision = revision + 1, updated_at = ?, change_seq = ?
       WHERE route_id = ? AND status = 'planned' AND date >= ?`,
      [nowMs, changeSeq, routeId, today],
    );
  });

/** Takes a deleted route from each scheduled run that used it. */
export const releaseRoute = <R>(
  sql: UserStoreSql<R>,
  routeId: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET route_id = NULL, revision = revision + 1, updated_at = ?, change_seq = ?
       WHERE route_id = ?`,
      [nowMs, changeSeq, routeId],
    );
  });

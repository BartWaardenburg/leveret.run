/**
 * The scheduled runs of one runner (ADR 0011). A run holds a snapshot of its
 * workout and no foreign key, so it outlives the workout and the route.
 * Every write goes through a batch, which the store applies as a whole. A
 * delete leaves its identifier in `deleted_scheduled_runs`, and no other run
 * gets that identifier. The deleted run stays in `removed_scheduled_runs` for
 * some days, so a restore can bring it back.
 */
import {
  type PutScheduledRunRequest,
  ScheduledRun,
  type ScheduledRunOperation,
  ScheduledRunOrigin,
  ScheduledRunStatus,
  StoredScheduledRun,
  WorkoutSource,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import { EntityId } from "@leveret/contract/Workouts";
import type { MeasuredPowerSource } from "@leveret/models/PowerSource";
import { instantiate } from "@leveret/workouts/catalogue/index";
import { extentProblem } from "@leveret/workouts/Limits";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { toScheduledRun } from "../plan/present.ts";
import { manualCpInUse, usableCpWatts } from "../plan/effectiveCp.ts";
import { addDays, isCalendarDate, localDateOf } from "../time/localDate.ts";
import { readActiveSource } from "./activeSource.ts";
import { encodeJsonField, getSettings } from "./entities.ts";
import { readLatestFittedCpWatts } from "./latestCp.ts";
import { readGoalRace } from "./plan.ts";
import {
  decodeRow,
  type ApplyScheduledRunsResult,
  type DateRange,
  type PlanContext,
  type PlannedRouteLine,
  type PlannedSource,
  type PreparedSource,
  PlanWriteError,
  type SqlRow,
  type StoredSettings,
  type StoredList,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  incrementChangeSeq,
  migrateStore,
  readableList,
  readableRow,
  readableRows,
  readTimeZone,
  RunIdsJson,
} from "./store.ts";
import { readWorkout, WorkoutJson } from "./workouts.ts";

/** The number of days after today that the watch gets. */
const PREPARED_DAYS_AHEAD = 6;

/** The time that a restore can bring back a deleted run: 7 days. */
const REMOVED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The columns of a scheduled run. `removed_scheduled_runs` has each of them. */
const RUN_COLUMNS = `id, date, source_json, workout_id, workout_revision, workout_json, route_id,
  status, run_id, origin, locked, plan_slot, revision, created_at, updated_at, change_seq`;

/** The largest distance in metres and duration in seconds of a run that counts for the speed. */
const MAX_SPEED_EXTENT = 1e7;

/** The window of the average speed of the runner. */
const SPEED_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

const SourceJson = Schema.fromJsonString(WorkoutSource);

const RawScheduledRunRow = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
  source_json: SourceJson,
  workout_revision: Schema.NullOr(Schema.Finite),
  workout_json: WorkoutJson,
  route_id: Schema.NullOr(Schema.String),
  status: ScheduledRunStatus,
  run_id: Schema.NullOr(Schema.String),
  origin: ScheduledRunOrigin,
  locked: Schema.Finite,
  revision: Schema.Finite,
  updated_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const DeletedRow = Schema.Struct({ change_seq: Schema.Finite });

const RawRouteLineRow = Schema.Struct({
  id: EntityId,
  name: Schema.NonEmptyString,
  distance_m: Schema.Finite,
  polyline: Schema.String,
  watch_polyline: Schema.String,
});

const RawSpeedRow = Schema.Struct({
  distance_m: Schema.NullOr(Schema.Finite),
  duration_sec: Schema.NullOr(Schema.Finite),
});

/** Refuses a snapshot outside the limits of a write, because no watch can use its values. */
const checkedSnapshot = (
  run: StoredScheduledRun,
): Effect.Effect<StoredScheduledRun, UserStoreError> => {
  const problem = extentProblem(run.workout);
  return problem === null
    ? Effect.succeed(run)
    : Effect.fail(new UserStoreError({ operation: "scheduledRuns.limits", message: problem }));
};

/** Reads a row of `scheduled_runs` and checks it against the contract. */
export const decodeScheduledRun = (
  raw: unknown,
): Effect.Effect<StoredScheduledRun, UserStoreError> =>
  Effect.flatMap(decodeRow(RawScheduledRunRow, "scheduledRuns.row", raw), (row) =>
    decodeRow(Schema.toType(StoredScheduledRun), "scheduledRuns.document", {
      id: row.id,
      date: row.date,
      source: row.source_json,
      workout: row.workout_json,
      ...(row.workout_revision === null ? {} : { workoutRevision: row.workout_revision }),
      ...(row.route_id === null ? {} : { routeId: row.route_id }),
      status: row.status,
      ...(row.run_id === null ? {} : { runId: row.run_id }),
      origin: row.origin,
      locked: row.locked !== 0,
      revision: row.revision,
      updatedAt: row.updated_at,
      changeSeq: row.change_seq,
    }),
  ).pipe(Effect.flatMap(checkedSnapshot));

const readScheduledRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
): Effect.Effect<StoredScheduledRun | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM scheduled_runs WHERE id = ?", [id]));
    return Option.isNone(first) ? null : yield* decodeScheduledRun(first.value);
  });

/** The columns that a delete needs. They hold no JSON, so they decode also in a corrupt row. */
const RawLinkRow = Schema.Struct({
  run_id: Schema.NullOr(Schema.String),
  revision: Schema.Finite,
});

/** A row before a write. A row that does not decode takes only a delete. */
type StoredRow =
  | { readonly state: "none" }
  | { readonly state: "readable"; readonly run: StoredScheduledRun }
  | {
      readonly state: "unreadable";
      readonly runId: string | undefined;
      readonly revision: number;
    };

/** Reads the row of a scheduled run before a write. A failure of the query still fails. */
const readStoredRow = <R>(
  sql: UserStoreSql<R>,
  id: string,
): Effect.Effect<StoredRow, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM scheduled_runs WHERE id = ?", [id]));
    if (Option.isNone(first)) {
      return { state: "none" };
    }
    const run = yield* readableRow(first.value, decodeScheduledRun);
    if (Option.isSome(run)) {
      return { state: "readable", run: run.value };
    }
    const row = yield* decodeRow(RawLinkRow, "scheduledRuns.link", first.value);
    return { state: "unreadable", runId: row.run_id ?? undefined, revision: row.revision };
  });

/** The `change_seq` of the delete of a scheduled run, or `null` for an identifier without a delete. */
const readDeleteSeq = <R>(
  sql: UserStoreSql<R>,
  id: string,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec("SELECT change_seq FROM deleted_scheduled_runs WHERE id = ?", [id]),
    );
    return Option.isNone(first)
      ? null
      : (yield* decodeRow(DeletedRow, "scheduledRuns.deleted", first.value)).change_seq;
  });

const conflict = (id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `Scheduled run ${id} changed since this client read it. Read it again.`,
  });

const deleted = (id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `Scheduled run ${id} was deleted. Create a run with a new identifier.`,
  });

const notRestorable = (id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `The store does not have the deleted version of scheduled run ${id}.`,
  });

const placeTaken = (id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `Another scheduled run took the place of scheduled run ${id}.`,
  });

const invalid = (id: string, message: string): PlanWriteError =>
  new PlanWriteError({ code: "invalid", message: `Scheduled run ${id}: ${message}` });

/** The recorded run after a write. An absent `link` keeps the stored one. */
const nextRunId = (
  request: PutScheduledRunRequest,
  stored: StoredScheduledRun | null,
): string | undefined => {
  if (request.link === undefined) {
    return stored?.runId;
  }
  return request.link.type === "run" ? request.link.runId : undefined;
};

/** Tells if a write keeps the day, the route and the source of a scheduled run. */
const keepsPlan = (request: PutScheduledRunRequest, stored: StoredScheduledRun): boolean =>
  request.date === stored.date &&
  request.routeId === stored.routeId &&
  Equal.equals(request.source, stored.source);

/** Tells if a write changes only the status of a run: a skip, or its end. */
const changesOnlyStatus = (request: PutScheduledRunRequest, stored: StoredScheduledRun): boolean =>
  request.link === undefined && keepsPlan(request, stored);

/**
 * The lock after a write that changes a run. A run of the runner needs no
 * lock, because a generation never changes it. A skipped run needs none for
 * the same reason, so a skip keeps the lock of before for a restore.
 */
const nextLock = (request: PutScheduledRunRequest, stored: StoredScheduledRun | null): boolean =>
  stored?.origin === "plan" &&
  (request.locked ?? (changesOnlyStatus(request, stored) ? stored.locked === true : true));

/** Tells if a write asks for the lock that a run of the plan does not have, or for its end. */
const changesLock = ({ locked }: PutScheduledRunRequest, stored: StoredScheduledRun): boolean =>
  stored.origin === "plan" && locked !== undefined && locked !== stored.locked;

/**
 * Tells if a write asks for what the store already holds. A linked run is
 * `done` for both statuses of a request that names the link. A request that
 * names no link and skips the run asks for a change.
 */
const isSameContent = (request: PutScheduledRunRequest, stored: StoredScheduledRun): boolean => {
  const sameStatus =
    stored.runId === undefined
      ? request.status === stored.status
      : request.link !== undefined || request.status === "planned";
  return (
    sameStatus &&
    nextRunId(request, stored) === stored.runId &&
    keepsPlan(request, stored) &&
    !changesLock(request, stored)
  );
};

/** The snapshot of a scheduled run and the revision of the saved workout in it. */
interface Snapshot {
  readonly workout: Workout;
  readonly workoutRevision?: number;
}

/** The snapshot of a source that the scheduled run did not have before. */
const snapshotOf = <R>(
  sql: UserStoreSql<R>,
  id: string,
  source: WorkoutSource,
): Effect.Effect<Snapshot, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (source.type === "template") {
      const workout = yield* instantiate(source.templateId, source.values).pipe(
        Effect.mapError((error) => invalid(id, error.message)),
      );
      return { workout };
    }
    const saved = yield* readWorkout(sql, source.workoutId);
    if (saved.state === "none" || saved.version.deleted) {
      return yield* invalid(id, `workout ${source.workoutId} does not exist.`);
    }
    return saved.state === "unreadable"
      ? yield* invalid(id, `workout ${source.workoutId} does not read. Save a new workout.`)
      : { workout: saved.version.workout, workoutRevision: saved.version.revision };
  });

/**
 * The snapshot of an unchanged source. A run that follows its workout takes
 * the current workout. A workout that is deleted or does not read leaves the
 * snapshot as it is.
 */
const keptSnapshot = <R>(
  sql: UserStoreSql<R>,
  stored: StoredScheduledRun,
  followsWorkout: boolean,
): Effect.Effect<Snapshot, UserStoreError, R> =>
  Effect.gen(function* () {
    if (stored.source.type === "template" || !followsWorkout) {
      return stored;
    }
    const saved = yield* readWorkout(sql, stored.source.workoutId);
    return saved.state !== "readable" || saved.version.deleted
      ? stored
      : { workout: saved.version.workout, workoutRevision: saved.version.revision };
  });

const assertRoute = <R>(
  sql: UserStoreSql<R>,
  id: string,
  routeId: string | undefined,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (routeId === undefined) {
      return;
    }
    const rows = yield* sql.exec("SELECT id FROM routes WHERE id = ?", [routeId]);
    if (rows.length === 0) {
      return yield* invalid(id, `route ${routeId} does not exist.`);
    }
  });

const assertRunIsFree = <R>(
  sql: UserStoreSql<R>,
  id: string,
  runId: string | undefined,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (runId === undefined) {
      return;
    }
    const runs = yield* sql.exec("SELECT id FROM runs WHERE id = ?", [runId]);
    if (runs.length === 0) {
      return yield* invalid(id, `run ${runId} does not exist.`);
    }
    const linked = yield* sql.exec("SELECT id FROM scheduled_runs WHERE run_id = ? AND id <> ?", [
      runId,
      id,
    ]);
    if (linked.length > 0) {
      return yield* invalid(id, `run ${runId} already completed another scheduled run.`);
    }
  });

/** Checks a write that is not stale: the day, the route, the recorded run and a done run. */
const assertValid = <R>(
  sql: UserStoreSql<R>,
  id: string,
  request: PutScheduledRunRequest,
  stored: StoredScheduledRun | null,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (!isCalendarDate(request.date)) {
      return yield* invalid(id, `${request.date} is not a day of the calendar.`);
    }
    const isDone = stored !== null && stored.runId !== undefined;
    if (isDone && (request.link === undefined || !keepsPlan(request, stored))) {
      return yield* invalid(id, "a done run can change only its recorded run.");
    }
    yield* assertRoute(sql, id, request.routeId);
    yield* assertRunIsFree(sql, id, nextRunId(request, stored));
  });

/** Moves the plan link of the recorded runs with the scheduled run. */
const moveRunLink = <R>(
  sql: UserStoreSql<R>,
  scheduledRunId: string,
  from: string | undefined,
  to: string | undefined,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    if (from === to) {
      return;
    }
    yield* sql.exec("UPDATE runs SET scheduled_run_id = NULL, change_seq = ? WHERE id = ?", [
      changeSeq,
      from ?? null,
    ]);
    yield* sql.exec("UPDATE runs SET scheduled_run_id = ?, change_seq = ? WHERE id = ?", [
      scheduledRunId,
      changeSeq,
      to ?? null,
    ]);
  });

/** The snapshot of a write: the kept one for an unchanged source, and else a new one. */
const nextSnapshot = <R>(
  sql: UserStoreSql<R>,
  id: string,
  request: PutScheduledRunRequest,
  stored: StoredScheduledRun | null,
  isPlanned: boolean,
  nowMs: number,
): Effect.Effect<Snapshot, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (stored === null || !Equal.equals(request.source, stored.source)) {
      return yield* snapshotOf(sql, id, request.source);
    }
    const today = localDateOf(nowMs, yield* readTimeZone(sql));
    return yield* keptSnapshot(sql, stored, isPlanned && request.date >= today);
  });

const writeScheduledRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
  request: PutScheduledRunRequest,
  stored: StoredScheduledRun | null,
  nowMs: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const runId = nextRunId(request, stored);
    const status = runId === undefined ? request.status : "done";
    const snapshot = yield* nextSnapshot(sql, id, request, stored, status === "planned", nowMs);
    const changeSeq = yield* incrementChangeSeq(sql);
    yield* sql.exec(
      `INSERT INTO scheduled_runs (
        id, date, source_json, workout_id, workout_revision, workout_json, route_id,
        status, run_id, locked, revision, created_at, updated_at, change_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        date = excluded.date,
        source_json = excluded.source_json,
        workout_id = excluded.workout_id,
        workout_revision = excluded.workout_revision,
        workout_json = excluded.workout_json,
        route_id = excluded.route_id,
        status = excluded.status,
        run_id = excluded.run_id,
        locked = excluded.locked,
        revision = excluded.revision,
        updated_at = excluded.updated_at,
        change_seq = excluded.change_seq`,
      [
        id,
        request.date,
        yield* encodeJsonField(SourceJson, "putScheduledRun.source", request.source),
        request.source.type === "saved" ? request.source.workoutId : null,
        snapshot.workoutRevision ?? null,
        yield* encodeJsonField(WorkoutJson, "putScheduledRun.workout", snapshot.workout),
        request.routeId ?? null,
        status,
        runId ?? null,
        Number(nextLock(request, stored)),
        (stored?.revision ?? 0) + 1,
        nowMs,
        nowMs,
        changeSeq,
      ],
    );
    yield* moveRunLink(sql, id, stored?.runId, runId, changeSeq);
  });

/**
 * Creates or changes one run. A repeat of a write that landed changes
 * nothing, and a write to a deleted run conflicts.
 */
const putOne = <R>(
  sql: UserStoreSql<R>,
  id: string,
  request: PutScheduledRunRequest,
  nowMs: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if ((yield* readDeleteSeq(sql, id)) !== null) {
      return yield* deleted(id);
    }
    const row = yield* readStoredRow(sql, id);
    if (row.state === "unreadable") {
      return yield* invalid(
        id,
        `the stored run does not read. Delete its revision ${row.revision} and plan it again.`,
      );
    }
    const stored = row.state === "readable" ? row.run : null;
    if (stored !== null && isSameContent(request, stored)) {
      return;
    }
    if (request.baseRevision !== stored?.revision) {
      return yield* conflict(id);
    }
    yield* assertValid(sql, id, request, stored);
    yield* writeScheduledRun(sql, id, request, stored, nowMs);
  });

/** The revision and the recorded run of a stored row, or `null` without a row. */
const deletableOf = (
  row: StoredRow,
): { readonly revision: number; readonly runId: string | undefined } | null => {
  switch (row.state) {
    case "none":
      return null;
    case "readable":
      return { revision: row.run.revision, runId: row.run.runId };
    case "unreadable":
      return { revision: row.revision, runId: row.runId };
  }
};

/** Forgets the deleted runs that a restore can no longer bring back. */
export const forgetRemovedRuns = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec("DELETE FROM removed_scheduled_runs WHERE removed_at <= ?", [nowMs - REMOVED_KEEP_MS]),
  );

/** Keeps a run for a restore, with the names of the other runs of its day. */
const keepRemovedRun = <R>(
  sql: UserStoreSql<R>,
  id: string,
  nowMs: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `INSERT INTO removed_scheduled_runs (${RUN_COLUMNS}, removed_at, day_run_ids)
       SELECT ${RUN_COLUMNS}, ?,
         (SELECT json_group_array(other.id) FROM scheduled_runs AS other
          WHERE other.date = scheduled_runs.date AND other.id <> scheduled_runs.id)
       FROM scheduled_runs WHERE id = ?`,
      [nowMs, id],
    ),
  );

/**
 * Deletes one run. The tombstone closes the identifier, also for a run that
 * the store never had, so a repeat of the delete never removes a later run.
 * A delete from another revision conflicts, also for a row that does not
 * decode, because the client did not see the last change of that run. The
 * store keeps a run that decodes for a restore.
 */
const deleteOne = <R>(
  sql: UserStoreSql<R>,
  id: string,
  baseRevision: number,
  nowMs: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if ((yield* readDeleteSeq(sql, id)) !== null) {
      return;
    }
    const row = yield* readStoredRow(sql, id);
    const stored = deletableOf(row);
    if (stored !== null && stored.revision !== baseRevision) {
      return yield* conflict(id);
    }
    const changeSeq = yield* incrementChangeSeq(sql);
    yield* moveRunLink(sql, id, stored?.runId, undefined, changeSeq);
    if (row.state === "readable") {
      yield* keepRemovedRun(sql, id, nowMs);
    }
    yield* sql.exec("DELETE FROM scheduled_runs WHERE id = ?", [id]);
    yield* sql.exec(
      "INSERT INTO deleted_scheduled_runs (id, deleted_at, change_seq) VALUES (?, ?, ?)",
      [id, nowMs, changeSeq],
    );
  });

/**
 * Refuses a restore when another run took the place of the deleted one: its
 * place in the plan, its recorded run, or its day. A run that was on the day
 * at the moment of the delete takes no place.
 */
const assertPlaceIsFree = <R>(
  sql: UserStoreSql<R>,
  id: string,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const others = yield* sql.exec(
      `SELECT other.id FROM removed_scheduled_runs AS gone JOIN scheduled_runs AS other
         ON other.plan_slot = gone.plan_slot
         OR other.run_id = gone.run_id
         OR (other.date = gone.date
           AND NOT EXISTS (SELECT 1 FROM json_each(gone.day_run_ids) WHERE value = other.id))
       WHERE gone.id = ?`,
      [id],
    );
    if (others.length > 0) {
      return yield* placeTaken(id);
    }
  });

/** The identifier when a row with it exists, else `undefined`. */
const existing = <R>(
  sql: UserStoreSql<R>,
  table: "routes" | "runs",
  id: string | undefined,
): Effect.Effect<string | undefined, UserStoreError, R> =>
  id === undefined
    ? Effect.succeed(id)
    : Effect.map(sql.exec(`SELECT id FROM ${table} WHERE id = ?`, [id]), (rows) =>
        rows.length === 0 ? undefined : id,
      );

/**
 * Writes a deleted run back under its identifier with a new revision. The run
 * leaves out what was deleted after it: a route, or its recorded run, which
 * makes it planned again. A planned run of today or later follows its saved
 * workout, and else it keeps its own copy of the workout.
 */
const writeRestoredRun = <R>(
  sql: UserStoreSql<R>,
  gone: StoredScheduledRun,
  nowMs: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const { date, id } = gone;
    const runId = yield* existing(sql, "runs", gone.runId);
    const status = gone.status === "done" && runId === undefined ? "planned" : gone.status;
    const today = localDateOf(nowMs, yield* readTimeZone(sql));
    const snapshot = yield* keptSnapshot(sql, gone, status === "planned" && date >= today);
    const changeSeq = yield* incrementChangeSeq(sql);
    yield* sql.exec(
      `INSERT INTO scheduled_runs (${RUN_COLUMNS})
       SELECT ${RUN_COLUMNS} FROM removed_scheduled_runs WHERE id = ?`,
      [id],
    );
    yield* sql.exec(
      `UPDATE scheduled_runs
       SET workout_revision = ?, workout_json = ?, route_id = ?, status = ?, run_id = ?,
         revision = revision + 1, updated_at = ?, change_seq = ?
       WHERE id = ?`,
      [
        snapshot.workoutRevision ?? null,
        yield* encodeJsonField(WorkoutJson, "restoreScheduledRun.workout", snapshot.workout),
        (yield* existing(sql, "routes", gone.routeId)) ?? null,
        status,
        runId ?? null,
        nowMs,
        changeSeq,
        id,
      ],
    );
    yield* moveRunLink(sql, id, undefined, runId, changeSeq);
    yield* sql.exec("DELETE FROM removed_scheduled_runs WHERE id = ?", [id]);
    yield* sql.exec("DELETE FROM deleted_scheduled_runs WHERE id = ?", [id]);
  });

/**
 * Brings back the run that a delete of `baseRevision` removed. A repeat finds
 * the run and changes nothing. After a later delete, the repeat names an old
 * revision and conflicts.
 */
const restoreOne = <R>(
  sql: UserStoreSql<R>,
  id: string,
  baseRevision: number,
  nowMs: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if ((yield* readStoredRow(sql, id)).state !== "none") {
      return;
    }
    const gone = Arr.head(
      yield* sql.exec("SELECT * FROM removed_scheduled_runs WHERE id = ? AND revision = ?", [
        id,
        baseRevision,
      ]),
    );
    if (Option.isNone(gone)) {
      return yield* notRestorable(id);
    }
    yield* assertPlaceIsFree(sql, id);
    yield* writeRestoredRun(sql, yield* decodeScheduledRun(gone.value), nowMs);
  });

/** Applies one operation of a batch. */
const applyOne = <R>(
  sql: UserStoreSql<R>,
  operation: ScheduledRunOperation,
  nowMs: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> => {
  switch (operation.type) {
    case "put":
      return putOne(sql, operation.id, operation.run, nowMs);
    case "delete":
      return deleteOne(sql, operation.id, operation.baseRevision, nowMs);
    case "restore":
      return restoreOne(sql, operation.id, operation.baseRevision, nowMs);
  }
};

/** Refuses a batch that names one scheduled run two times: a repeat of it could not be told apart. */
const assertOneOperationPerRun = (
  operations: ReadonlyArray<ScheduledRunOperation>,
): Effect.Effect<void, PlanWriteError> => {
  const seen = new Set<string>();
  for (const { id } of operations) {
    if (seen.has(id)) {
      return Effect.fail(invalid(id, "a batch names each scheduled run one time at most."));
    }
    seen.add(id);
  }
  return Effect.void;
};

/** The runs of an answer, checked against the contract, so the answer always encodes. */
const presentRuns = <R>(
  sql: UserStoreSql<R>,
  runs: ReadonlyArray<StoredScheduledRun>,
  nowMs: number,
): Effect.Effect<ReadonlyArray<ScheduledRun>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    if (runs.length === 0) {
      return [];
    }
    const context = yield* getPlanContext(sql, nowMs);
    return yield* Effect.forEach(runs, (run) =>
      Effect.flatMap(toScheduledRun(run, context), (presented) =>
        decodeRow(Schema.toType(ScheduledRun), "scheduledRuns.answer", presented),
      ),
    );
  });

/**
 * Applies the operations in order, or none of them. The answer holds the
 * final state of each run that an operation named. The transaction builds
 * the answer, so a failure of the answer also takes the writes back.
 */
export const applyScheduledRuns = <R>(
  sql: UserStoreSql<R>,
  operations: ReadonlyArray<ScheduledRunOperation>,
  nowMs: number,
): Effect.Effect<
  ApplyScheduledRunsResult,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      yield* assertOneOperationPerRun(operations);
      yield* forgetRemovedRuns(sql, nowMs);
      for (const operation of operations) {
        yield* applyOne(sql, operation, nowMs);
      }
      const runs: Array<StoredScheduledRun> = [];
      const deletedIds: Array<string> = [];
      const changes: Array<number> = [];
      for (const { id } of operations) {
        const run = yield* readScheduledRun(sql, id);
        if (run === null) {
          deletedIds.push(id);
          changes.push((yield* readDeleteSeq(sql, id)) ?? 0);
        } else {
          runs.push(run);
          changes.push(run.changeSeq);
        }
      }
      return {
        runs: yield* presentRuns(sql, runs, nowMs),
        deletedIds,
        changeSeq: Math.max(0, ...changes),
      };
    }),
  );

/** Lists the scheduled runs of a date range, or all of them, by date and then by identifier. */
export const listScheduledRuns = <R>(
  sql: UserStoreSql<R>,
  range: DateRange | null,
): Effect.Effect<StoredList<StoredScheduledRun>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql);
    const rows =
      range === null
        ? yield* sql.exec("SELECT * FROM scheduled_runs ORDER BY date ASC, id ASC")
        : yield* sql.exec(
            "SELECT * FROM scheduled_runs WHERE date >= ? AND date <= ? ORDER BY date ASC, id ASC",
            [range.from, range.to],
          );
    return yield* readableList(rows, decodeScheduledRun);
  });

const readSpeedMps = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec(
        `SELECT SUM(distance_m) AS distance_m, SUM(duration_sec) AS duration_sec
         FROM runs
         WHERE started_at >= ? AND distance_m > 0 AND distance_m <= ? AND duration_sec <= ?`,
        [nowMs - SPEED_WINDOW_MS, MAX_SPEED_EXTENT, MAX_SPEED_EXTENT],
      ),
    );
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawSpeedRow, "readSpeedMps", first.value);
    return row.distance_m === null || row.duration_sec === null || row.duration_sec <= 0
      ? null
      : row.distance_m / row.duration_sec;
  });

/** The source of the critical power in use: the one of the manual value, else the active one of the fit. */
const readCpSource = <R>(
  sql: UserStoreSql<R>,
  settings: StoredSettings,
): Effect.Effect<MeasuredPowerSource | null, UserStoreError, R> =>
  manualCpInUse(settings) === null
    ? readActiveSource(sql)
    : Effect.succeed(settings.manualCpSource ?? null);

/** Reads what the compile and the totals of a workout need to know of the runner. */
export const getPlanContext = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<PlanContext, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const settings = yield* getSettings(sql);
      const cpWatts = manualCpInUse(settings) ?? usableCpWatts(yield* readLatestFittedCpWatts(sql));
      return {
        timeZone: settings.timeZone,
        today: localDateOf(nowMs, settings.timeZone),
        cpWatts,
        cpSource: cpWatts === null ? null : yield* readCpSource(sql, settings),
        speedMps: yield* readSpeedMps(sql, nowMs),
      };
    }),
  );

const decodeRouteLine = (raw: SqlRow): Effect.Effect<PlannedRouteLine, UserStoreError> =>
  Effect.map(decodeRow(RawRouteLineRow, "scheduledRuns.route", raw), (row) => ({
    id: row.id,
    name: row.name,
    distanceM: row.distance_m,
    polyline: row.polyline,
    watchPolyline: row.watch_polyline,
  }));

const readRouteLines = <R>(
  sql: UserStoreSql<R>,
  routeIds: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<PlannedRouteLine>, UserStoreError, R> =>
  routeIds.length === 0
    ? Effect.succeed([])
    : Effect.gen(function* () {
        const idsJson = yield* encodeJsonField(RunIdsJson, "scheduledRuns.routeIds", routeIds);
        const rows = yield* sql.exec(
          `SELECT r.id, r.name, r.distance_m, r.polyline, r.watch_polyline
           FROM json_each(?) AS ids JOIN routes AS r ON r.id = ids.value
           ORDER BY ids.rowid ASC`,
          [idsJson],
        );
        return yield* readableRows(rows, decodeRouteLine);
      });

/** Reads the planned runs from today to 6 days ahead, and each route that they use one time. */
export const getPreparedSource = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<PreparedSource, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const context = yield* getPlanContext(sql, nowMs);
      const { changeSeq, distanceUnit, powerDisplay } = yield* getSettings(sql);
      const listed = yield* listScheduledRuns(sql, {
        from: context.today,
        to: addDays(context.today, PREPARED_DAYS_AHEAD),
      });
      const runs = Arr.filter(listed.items, (run) => run.status === "planned");
      const routeIds = Arr.dedupe(
        Arr.flatMap(runs, (run) => (run.routeId === undefined ? [] : [run.routeId])),
      );
      return {
        context,
        display: { changeSeq, distanceUnit, powerDisplay },
        goalRace: yield* readGoalRace(sql),
        runs,
        unreadableIds: listed.unreadableIds,
        routes: yield* readRouteLines(sql, routeIds),
      };
    }),
  );

/** Reads the scheduled run that a recorded run completed, or `null`. A row that does not decode counts as none. */
export const getPlannedForRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  nowMs: number,
): Effect.Effect<PlannedSource | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const first = Arr.head(
        yield* sql.exec("SELECT * FROM scheduled_runs WHERE run_id = ?", [runId]),
      );
      if (Option.isNone(first)) return null;
      const run = Option.getOrNull(yield* readableRow(first.value, decodeScheduledRun));
      if (run === null) return null;
      const [route = null] =
        run.routeId === undefined ? [] : yield* readRouteLines(sql, [run.routeId]);
      return { context: yield* getPlanContext(sql, nowMs), run, route };
    }),
  );

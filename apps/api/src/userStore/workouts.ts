/**
 * The saved workouts of one runner (ADR 0011). A write names the revision
 * that it starts from. A repeat of a write that landed changes nothing.
 */
import { Workout } from "@leveret/contract/Workout";
import {
  MAX_SAVED_WORKOUTS,
  MAX_WORKOUT_BYTES,
  MAX_WORKOUT_ELEMENTS,
  MAX_WORKOUT_NAME_LENGTH,
  MAX_WORKOUT_STEPS,
  type PutWorkoutRequest,
  SavedWorkout,
} from "@leveret/contract/Workouts";
import { extentProblem } from "@leveret/workouts/Limits";
import { structureName } from "@leveret/workouts/Name";
import { countSteps } from "@leveret/workouts/Steps";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { compileForRunner, REFERENCE_CP_WATTS } from "../plan/compile.ts";
import { localDateOf } from "../time/localDate.ts";
import { encodeJsonField } from "./entities.ts";
import {
  type DeleteEntityResult,
  PlanWriteError,
  type PutWorkoutResult,
  type StoredList,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  decodeRow,
  incrementChangeSeq,
  migrateStore,
  readableList,
  readableRow,
  readTimeZone,
} from "./store.ts";

/** The JSON text of a workout in a column. */
export const WorkoutJson = Schema.fromJsonString(Workout);

const RawWorkoutRow = Schema.Struct({
  id: Schema.String,
  document: WorkoutJson,
  template_id: Schema.NullOr(Schema.String),
  auto_name: Schema.Finite,
  revision: Schema.Finite,
  updated_at: Schema.Finite,
  deleted_at: Schema.NullOr(Schema.Finite),
  change_seq: Schema.Finite,
});

const IdRow = Schema.Struct({ id: Schema.String });

const decodeWorkout = (raw: unknown): Effect.Effect<SavedWorkout, UserStoreError> =>
  Effect.flatMap(decodeRow(RawWorkoutRow, "workouts.row", raw), (row) =>
    decodeRow(Schema.toType(SavedWorkout), "workouts.document", {
      id: row.id,
      workout: row.document,
      ...(row.template_id === null ? {} : { templateId: row.template_id }),
      autoName: row.auto_name !== 0,
      revision: row.revision,
      updatedAt: row.updated_at,
      deleted: row.deleted_at !== null,
      changeSeq: row.change_seq,
    }),
  );

/** The columns that a delete needs. They hold no JSON, so they decode also in a corrupt row. */
const RawVersionRow = Schema.Struct({
  revision: Schema.Finite,
  deleted_at: Schema.NullOr(Schema.Finite),
  change_seq: Schema.Finite,
});

/** The values of a stored workout that a delete checks. */
interface WorkoutVersion {
  readonly revision: number;
  readonly deleted: boolean;
  readonly changeSeq: number;
}

/** A row before a write. A row that does not decode takes only a delete. */
type StoredWorkoutRow =
  | { readonly state: "none" }
  | { readonly state: "readable"; readonly version: SavedWorkout }
  | { readonly state: "unreadable"; readonly version: WorkoutVersion };

/** Reads one saved workout, also a deleted one. A failure of the query still fails. */
export const readWorkout = <R>(
  sql: UserStoreSql<R>,
  id: string,
): Effect.Effect<StoredWorkoutRow, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM workouts WHERE id = ?", [id]));
    if (Option.isNone(first)) {
      return { state: "none" };
    }
    const workout = yield* readableRow(first.value, decodeWorkout);
    if (Option.isSome(workout)) {
      return { state: "readable", version: workout.value };
    }
    const row = yield* decodeRow(RawVersionRow, "workouts.version", first.value);
    return {
      state: "unreadable",
      version: {
        revision: row.revision,
        deleted: row.deleted_at !== null,
        changeSeq: row.change_seq,
      },
    };
  });

/** Lists the saved workouts, the latest change first. */
export const listWorkouts = <R>(
  sql: UserStoreSql<R>,
  includeDeleted: boolean,
): Effect.Effect<StoredList<SavedWorkout>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql);
    const rows = yield* sql.exec(
      `SELECT * FROM workouts ${includeDeleted ? "" : "WHERE deleted_at IS NULL"}
       ORDER BY updated_at DESC, id ASC`,
    );
    return yield* readableList(rows, decodeWorkout);
  });

const invalid = (message: string): PlanWriteError =>
  new PlanWriteError({ code: "invalid", message });

const conflict = (id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `Workout ${id} changed since this client read it. Read it again.`,
  });

/** The first limit that a workout breaks, or `null`. */
const limitProblem = (id: string, workout: Workout): string | null => {
  if (workout.id !== id) {
    return `The document names workout ${workout.id}, and the request names ${id}.`;
  }
  if (workout.name.length > MAX_WORKOUT_NAME_LENGTH) {
    return `The name of a workout has at most ${MAX_WORKOUT_NAME_LENGTH} characters.`;
  }
  if (workout.elements.length > MAX_WORKOUT_ELEMENTS) {
    return `A workout has at most ${MAX_WORKOUT_ELEMENTS} elements.`;
  }
  return countSteps(workout.elements) > MAX_WORKOUT_STEPS
    ? `A workout has at most ${MAX_WORKOUT_STEPS} steps after the repeats.`
    : extentProblem(workout);
};

/** Checks a workout and returns its JSON text. */
const checkedJson = (
  id: string,
  workout: Workout,
): Effect.Effect<string, PlanWriteError | UserStoreError> =>
  Effect.gen(function* () {
    const problem = limitProblem(id, workout);
    if (problem !== null) {
      return yield* invalid(problem);
    }
    const json = yield* encodeJsonField(WorkoutJson, "putWorkout.document", workout);
    if (new TextEncoder().encode(json).length > MAX_WORKOUT_BYTES) {
      return yield* invalid(`A workout has at most ${MAX_WORKOUT_BYTES} bytes of JSON.`);
    }
    yield* compileForRunner(workout, {
      cpWatts: REFERENCE_CP_WATTS,
      runId: id,
      date: "2026-01-01",
    }).pipe(Effect.mapError((error) => invalid(error.message)));
    return json;
  });

const assertRoomForWorkout = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec("SELECT id FROM workouts WHERE deleted_at IS NULL");
    if (rows.length >= MAX_SAVED_WORKOUTS) {
      return yield* invalid(`An account has at most ${MAX_SAVED_WORKOUTS} saved workouts.`);
    }
  });

/**
 * Gives the new workout to each planned run of today and later that uses it.
 * A done run, a skipped run and a run of an earlier day keep their plan.
 */
const refreshScheduledRuns = <R>(
  sql: UserStoreSql<R>,
  saved: SavedWorkout,
  json: string,
  nowMs: number,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    const today = localDateOf(nowMs, yield* readTimeZone(sql));
    const rows = yield* sql.exec(
      `UPDATE scheduled_runs
       SET workout_json = ?, workout_revision = ?, revision = revision + 1,
           updated_at = ?, change_seq = ?
       WHERE workout_id = ? AND status = 'planned' AND date >= ?
       RETURNING id`,
      [json, saved.revision, nowMs, saved.changeSeq, saved.id, today],
    );
    return yield* Effect.forEach(rows, (raw) =>
      Effect.map(decodeRow(IdRow, "refreshScheduledRuns", raw), (row) => row.id),
    );
  });

/** The content of a workout write after the automatic name and the kept template. */
interface WorkoutContent {
  readonly workout: Workout;
  readonly templateId?: string;
  readonly autoName: boolean;
}

const contentOf = (request: PutWorkoutRequest, stored: SavedWorkout | null): WorkoutContent => {
  const templateId = request.templateId ?? stored?.templateId;
  return {
    workout: request.autoName
      ? { ...request.workout, name: structureName(request.workout) }
      : request.workout,
    ...(templateId === undefined ? {} : { templateId }),
    autoName: request.autoName,
  };
};

const isSameContent = (content: WorkoutContent, stored: SavedWorkout): boolean =>
  !stored.deleted &&
  content.templateId === stored.templateId &&
  content.autoName === stored.autoName &&
  Equal.equals(content.workout, stored.workout);

const writeWorkout = <R>(
  sql: UserStoreSql<R>,
  id: string,
  content: WorkoutContent,
  json: string,
  revision: number,
  nowMs: number,
): Effect.Effect<SavedWorkout, UserStoreError, R> =>
  Effect.gen(function* () {
    const changeSeq = yield* incrementChangeSeq(sql);
    yield* sql.exec(
      `INSERT INTO workouts (
        id, name, family, document, template_id, auto_name,
        revision, created_at, updated_at, deleted_at, change_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        family = excluded.family,
        document = excluded.document,
        template_id = excluded.template_id,
        auto_name = excluded.auto_name,
        revision = excluded.revision,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        change_seq = excluded.change_seq`,
      [
        id,
        content.workout.name,
        content.workout.family,
        json,
        content.templateId ?? null,
        content.autoName ? 1 : 0,
        revision,
        nowMs,
        nowMs,
        changeSeq,
      ],
    );
    return yield* decodeRow(Schema.toType(SavedWorkout), "putWorkout.answer", {
      id,
      ...content,
      revision,
      updatedAt: nowMs,
      deleted: false,
      changeSeq,
    });
  });

/** Refuses a write from another revision, and a new workout above the limit. */
const assertWritable = <R>(
  sql: UserStoreSql<R>,
  id: string,
  baseRevision: number | undefined,
  stored: SavedWorkout | null,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    if (baseRevision !== stored?.revision) {
      return yield* conflict(id);
    }
    if (stored === null || stored.deleted) {
      yield* assertRoomForWorkout(sql);
    }
  });

/** Creates, changes or restores a saved workout. */
export const putWorkout = <R>(
  sql: UserStoreSql<R>,
  id: string,
  request: PutWorkoutRequest,
  nowMs: number,
): Effect.Effect<PutWorkoutResult, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const row = yield* readWorkout(sql, id);
      if (row.state === "unreadable") {
        return yield* invalid(
          row.version.deleted
            ? `Workout ${id} was deleted and does not read. Save a new workout.`
            : `Workout ${id} does not read. Delete its revision ${row.version.revision} and save a new workout.`,
        );
      }
      const stored = row.state === "readable" ? row.version : null;
      const content = contentOf(request, stored);
      const json = yield* checkedJson(id, content.workout);
      if (stored !== null && isSameContent(content, stored)) {
        return { workout: stored, updatedScheduledRunIds: [] };
      }
      yield* assertWritable(sql, id, request.baseRevision, stored);
      const saved = yield* writeWorkout(sql, id, content, json, (stored?.revision ?? 0) + 1, nowMs);
      return {
        workout: saved,
        updatedScheduledRunIds: yield* refreshScheduledRuns(sql, saved, json, nowMs),
      };
    }),
  );

/**
 * Marks a workout as deleted, also one whose document does not decode. A
 * scheduled run keeps its snapshot. A repeat
 * gives the same answer, and a workout that never existed gives `null`. A
 * repeat after a restore names an old revision and conflicts.
 */
export const deleteWorkout = <R>(
  sql: UserStoreSql<R>,
  id: string,
  baseRevision: number,
  nowMs: number,
): Effect.Effect<
  DeleteEntityResult | null,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const row = yield* readWorkout(sql, id);
      if (row.state === "none") {
        return null;
      }
      if (row.version.deleted) {
        return { deletedId: id, changeSeq: row.version.changeSeq };
      }
      if (row.version.revision !== baseRevision) {
        return yield* conflict(id);
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec(
        `UPDATE workouts
         SET deleted_at = ?, updated_at = ?, revision = revision + 1, change_seq = ?
         WHERE id = ?`,
        [nowMs, nowMs, changeSeq, id],
      );
      return { deletedId: id, changeSeq };
    }),
  );

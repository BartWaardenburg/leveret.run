/**
 * Domain schemas, errors, and versioned SQLite migrations for the per-user
 * Durable Object store (docs/architecture/decisions/0015-phone-first.md).
 */
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A single parameter value accepted by SQLite statements. */
export type SqlParam = string | number | null | ArrayBuffer;

/** A single row returned by SQLite statements. */
export type SqlRow = Readonly<Record<string, SqlParam>>;

/** Cloud-agnostic SQLite interface implemented by the Durable Object adapter and unit tests. */
export interface UserStoreSql<R = never> {
  readonly exec: (
    query: string,
    params?: ReadonlyArray<SqlParam>,
  ) => Effect.Effect<ReadonlyArray<SqlRow>, UserStoreError, R>;
  readonly transaction: <A, E>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | UserStoreError, R>;
}

/** Storage failure inside a user store operation. */
export class UserStoreError extends Schema.TaggedError<UserStoreError>()(
  "@leveret/api/UserStoreError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

/** Invalid schema migration target or state inside a user store. */
export class UserStoreMigrationError extends Schema.TaggedError<UserStoreMigrationError>()(
  "@leveret/api/UserStoreMigrationError",
  {
    targetVersion: Schema.Finite,
    message: Schema.String,
  },
) {}

/** Run families from ADR 0015. */
export const RunFamily = Schema.Literals(["easy", "reps", "long", "steady_hard", "test"]);

const WorkoutRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  createdAt: Schema.Finite,
  family: Schema.optional(RunFamily),
  changeSeq: Schema.Finite,
});
export type WorkoutRow = typeof WorkoutRow.Type;

const PlannedRunRow = Schema.Struct({
  id: Schema.String,
  workoutId: Schema.String,
  scheduledAt: Schema.Finite,
  changeSeq: Schema.Finite,
});
export type PlannedRunRow = typeof PlannedRunRow.Type;

export const UserStoreSnapshot = Schema.Struct({
  schemaVersion: Schema.Finite,
  changeSeq: Schema.Finite,
  workouts: Schema.Array(WorkoutRow),
  plannedRuns: Schema.Array(PlannedRunRow),
});
export type UserStoreSnapshot = typeof UserStoreSnapshot.Type;

export const MigrateResult = Schema.Struct({
  previousVersion: Schema.Finite,
  currentVersion: Schema.Finite,
});
export type MigrateResult = typeof MigrateResult.Type;

export const WriteResult = Schema.Struct({
  schemaVersion: Schema.Finite,
  changeSeq: Schema.Finite,
});
export type WriteResult = typeof WriteResult.Type;

export const PutWorkoutInput = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  createdAt: Schema.Finite,
  family: Schema.optional(RunFamily),
  targetVersion: Schema.optional(Schema.Finite),
});
export type PutWorkoutInput = typeof PutWorkoutInput.Type;

export const PutPlannedRunInput = Schema.Struct({
  id: Schema.String,
  workoutId: Schema.String,
  scheduledAt: Schema.Finite,
  targetVersion: Schema.optional(Schema.Finite),
});
export type PutPlannedRunInput = typeof PutPlannedRunInput.Type;

export const MigrateInput = Schema.Struct({
  targetVersion: Schema.optional(Schema.Finite),
});

interface UserStoreMigration {
  readonly version: number;
  readonly statements: ReadonlyArray<string>;
}

export const LATEST_SCHEMA_VERSION = 2;

/**
 * Forward-only SQLite migrations for each per-user store.
 * Version 1 creates `store_meta`, `workouts`, and `planned_runs`.
 * Version 2 adds the `family` column to `workouts` with a safe default for existing rows.
 */
export const USER_STORE_MIGRATIONS: ReadonlyArray<UserStoreMigration> = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS store_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value INTEGER NOT NULL
      ) STRICT`,
      `INSERT OR IGNORE INTO store_meta (key, value) VALUES ('schema_version', 0), ('change_seq', 0)`,
      `CREATE TABLE IF NOT EXISTS workouts (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE IF NOT EXISTS planned_runs (
        id TEXT PRIMARY KEY NOT NULL,
        workout_id TEXT NOT NULL REFERENCES workouts(id),
        scheduled_at INTEGER NOT NULL,
        change_seq INTEGER NOT NULL
      ) STRICT`,
    ],
  },
  {
    version: 2,
    statements: [`ALTER TABLE workouts ADD COLUMN family TEXT NOT NULL DEFAULT 'easy'`],
  },
];

/**
 * Versioned SQLite migrations and monotonic change-sequence operations for a
 * single user store. All SQL runs through `UserStoreSql`, so the same logic
 * executes in the Durable Object and in unit tests.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  LATEST_SCHEMA_VERSION,
  type MigrateResult,
  type PlannedRunRow,
  type PutPlannedRunInput,
  type PutWorkoutInput,
  RunFamily,
  USER_STORE_MIGRATIONS,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
  type WorkoutRow,
  type WriteResult,
} from "./schema.ts";

const MetaValueRow = Schema.Struct({ value: Schema.Finite });

const RawWorkoutV1Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  created_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const RawWorkoutV2Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  created_at: Schema.Finite,
  family: RunFamily,
  change_seq: Schema.Finite,
});

const RawPlannedRunRow = Schema.Struct({
  id: Schema.String,
  workout_id: Schema.String,
  scheduled_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const decodeRow = <S extends Schema.Top>(
  schema: S,
  operation: string,
  row: unknown,
): Effect.Effect<S["Type"], UserStoreError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(
    Effect.mapError(
      (error) =>
        new UserStoreError({
          operation,
          message: String(error),
        }),
    ),
  );

const readMetaInteger = <R>(
  sql: UserStoreSql<R>,
  key: "schema_version" | "change_seq",
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec("SELECT value FROM store_meta WHERE key = ?", [key]);
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return yield* new UserStoreError({
        operation: "readMetaInteger",
        message: `Missing store_meta key: ${key}`,
      });
    }
    const decoded = yield* decodeRow(MetaValueRow, "readMetaInteger", first.value);
    return decoded.value;
  });

const readSchemaVersionIfInitialized = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const tables = yield* sql.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'store_meta'",
    );
    if (tables.length === 0) {
      return 0;
    }
    return yield* readMetaInteger(sql, "schema_version");
  });

const validateTargetVersion = (
  targetVersion: number,
): Effect.Effect<number, UserStoreMigrationError> => {
  if (
    !Number.isInteger(targetVersion) ||
    targetVersion < 1 ||
    targetVersion > LATEST_SCHEMA_VERSION
  ) {
    return Effect.fail(
      new UserStoreMigrationError({
        targetVersion,
        message: `Target schema version must be an integer between 1 and ${LATEST_SCHEMA_VERSION}.`,
      }),
    );
  }
  return Effect.succeed(targetVersion);
};

/**
 * Upgrades the user store up to `targetVersion` inside a single transaction.
 * Existing rows are preserved and stores already at or above `targetVersion`
 * are left untouched.
 */
export const migrateStore = <R>(
  sql: UserStoreSql<R>,
  targetVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(targetVersion);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const previousVersion = yield* readSchemaVersionIfInitialized(sql);
        if (previousVersion >= target) {
          return { previousVersion, currentVersion: previousVersion };
        }
        let currentVersion = previousVersion;
        for (const migration of USER_STORE_MIGRATIONS) {
          if (migration.version > currentVersion && migration.version <= target) {
            for (const statement of migration.statements) {
              yield* sql.exec(statement);
            }
            yield* sql.exec("UPDATE store_meta SET value = ? WHERE key = 'schema_version'", [
              migration.version,
            ]);
            currentVersion = migration.version;
          }
        }
        return { previousVersion, currentVersion };
      }),
    );
  });

const incrementChangeSeq = <R>(sql: UserStoreSql<R>): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      "UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq' RETURNING value",
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return yield* new UserStoreError({
        operation: "incrementChangeSeq",
        message: "Failed to increment change_seq.",
      });
    }
    const decoded = yield* decodeRow(MetaValueRow, "incrementChangeSeq", first.value);
    return decoded.value;
  });

/** Writes a workout row and advances the monotonic `change_seq`. */
export const putWorkout = <R>(
  sql: UserStoreSql<R>,
  input: PutWorkoutInput,
): Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(input.targetVersion ?? LATEST_SCHEMA_VERSION);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const { currentVersion } = yield* migrateStore(sql, target);
        const changeSeq = yield* incrementChangeSeq(sql);
        if (currentVersion < 2) {
          yield* sql.exec(
            "INSERT OR REPLACE INTO workouts (id, title, created_at, change_seq) VALUES (?, ?, ?, ?)",
            [input.id, input.title, input.createdAt, changeSeq],
          );
        } else {
          yield* sql.exec(
            `INSERT INTO workouts (id, title, created_at, family, change_seq)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               created_at = excluded.created_at,
               family = COALESCE(?, workouts.family),
               change_seq = excluded.change_seq`,
            [
              input.id,
              input.title,
              input.createdAt,
              input.family ?? "easy",
              changeSeq,
              input.family ?? null,
            ],
          );
        }
        return { schemaVersion: currentVersion, changeSeq };
      }),
    );
  });

/** Writes a planned run row and advances the monotonic `change_seq`. */
export const putPlannedRun = <R>(
  sql: UserStoreSql<R>,
  input: PutPlannedRunInput,
): Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(input.targetVersion ?? LATEST_SCHEMA_VERSION);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const { currentVersion } = yield* migrateStore(sql, target);
        const changeSeq = yield* incrementChangeSeq(sql);
        yield* sql.exec(
          "INSERT OR REPLACE INTO planned_runs (id, workout_id, scheduled_at, change_seq) VALUES (?, ?, ?, ?)",
          [input.id, input.workoutId, input.scheduledAt, changeSeq],
        );
        return { schemaVersion: currentVersion, changeSeq };
      }),
    );
  });

/**
 * Reads the current schema version, monotonic change counter, workouts, and
 * planned runs. Automatically upgrades the store to `targetVersion` on access.
 */
export const readSnapshot = <R>(
  sql: UserStoreSql<R>,
  targetVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const { currentVersion } = yield* migrateStore(sql, targetVersion);
    const changeSeq = yield* readMetaInteger(sql, "change_seq");

    const workouts: ReadonlyArray<WorkoutRow> =
      currentVersion < 2
        ? yield* Effect.forEach(
            yield* sql.exec(
              "SELECT id, title, created_at, change_seq FROM workouts ORDER BY change_seq ASC",
            ),
            (row) =>
              Effect.map(decodeRow(RawWorkoutV1Row, "readSnapshot.workouts", row), (decoded) => ({
                id: decoded.id,
                title: decoded.title,
                createdAt: decoded.created_at,
                changeSeq: decoded.change_seq,
              })),
          )
        : yield* Effect.forEach(
            yield* sql.exec(
              "SELECT id, title, created_at, family, change_seq FROM workouts ORDER BY change_seq ASC",
            ),
            (row) =>
              Effect.map(decodeRow(RawWorkoutV2Row, "readSnapshot.workouts", row), (decoded) => ({
                id: decoded.id,
                title: decoded.title,
                createdAt: decoded.created_at,
                family: decoded.family,
                changeSeq: decoded.change_seq,
              })),
          );

    const plannedRuns: ReadonlyArray<PlannedRunRow> = yield* Effect.forEach(
      yield* sql.exec(
        "SELECT id, workout_id, scheduled_at, change_seq FROM planned_runs ORDER BY change_seq ASC",
      ),
      (row) =>
        Effect.map(decodeRow(RawPlannedRunRow, "readSnapshot.plannedRuns", row), (decoded) => ({
          id: decoded.id,
          workoutId: decoded.workout_id,
          scheduledAt: decoded.scheduled_at,
          changeSeq: decoded.change_seq,
        })),
    );

    return {
      schemaVersion: currentVersion,
      changeSeq,
      workouts,
      plannedRuns,
    };
  });

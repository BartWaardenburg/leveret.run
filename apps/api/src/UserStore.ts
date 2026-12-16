import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Effect from "effect/Effect";
import {
  type MigrateResult,
  type PutPlannedRunInput,
  type PutWorkoutInput,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  type SqlParam,
  type StoredFitnessReport,
  type StoredRun,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
  type WriteResult,
} from "./userStore/schema.ts";
import {
  getFitnessReport,
  getRun,
  listRuns,
  migrateStore,
  putPlannedRun,
  putWorkout,
  readSnapshot,
  recordRun,
  recordWatchRecording,
} from "./userStore/store.ts";

/** RPC interface exposed by one per-user SQLite Durable Object. */
interface UserStoreShape {
  readonly migrate: (
    targetVersion?: number,
  ) => Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly putWorkout: (
    input: PutWorkoutInput,
  ) => Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly putPlannedRun: (
    input: PutPlannedRunInput,
  ) => Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly snapshot: (
    targetVersion?: number,
  ) => Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly recordRun: (
    input: RecordRunInput,
  ) => Effect.Effect<RecordRunResult, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly recordWatchRecording: (
    input: RecordRunInput,
  ) => Effect.Effect<
    RecordWatchRecordingResult,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly listRuns: () => Effect.Effect<
    ReadonlyArray<StoredRun>,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
  readonly getRun: (
    runId: string,
  ) => Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, RuntimeContext>;
  readonly getFitnessReport: () => Effect.Effect<
    StoredFitnessReport,
    UserStoreError | UserStoreMigrationError,
    RuntimeContext
  >;
}

/**
 * Per-user Durable Object backed by SQLite (default storage mode in Alchemy).
 * Each user owns one object keyed by `user_id`, so writes serialize per user
 * and schema migrations upgrade each store on its next access.
 */
export class UserStore extends Cloudflare.DurableObject<UserStore, UserStoreShape>()("UserStore", {
  errors: [UserStoreError, UserStoreMigrationError],
}) {}

type DurableStorage = Effect.Success<typeof Cloudflare.DurableObjectState>["storage"];

const durableSqlOf = (storage: DurableStorage): UserStoreSql<RuntimeContext> => ({
  exec: (query: string, params?: ReadonlyArray<SqlParam>) =>
    Effect.flatMap(storage.sql.exec<Record<string, SqlParam>>(query, ...(params ?? [])), (cursor) =>
      cursor.toArray(),
    ).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(
          new UserStoreError({
            operation: "sql.exec",
            message: String(defect),
          }),
        ),
      ),
    ),
  transaction: (effect) =>
    storage.transaction(effect).pipe(
      Effect.mapError((error) =>
        error instanceof DurableObjectStorageError
          ? new UserStoreError({
              operation: "storage.transaction",
              message: error.message,
            })
          : error,
      ),
    ),
});

export const UserStoreLive = UserStore.make(
  Effect.succeed(
    Effect.map(Cloudflare.DurableObjectState, (state): UserStoreShape => {
      const sql = durableSqlOf(state.storage);
      return {
        migrate: (targetVersion) => migrateStore(sql, targetVersion),
        putWorkout: (input) => putWorkout(sql, input),
        putPlannedRun: (input) => putPlannedRun(sql, input),
        snapshot: (targetVersion) => readSnapshot(sql, targetVersion),
        recordRun: (input) => recordRun(sql, input),
        recordWatchRecording: (input) => recordWatchRecording(sql, input),
        listRuns: () => listRuns(sql),
        getRun: (runId) => getRun(sql, runId),
        getFitnessReport: () => getFitnessReport(sql),
      };
    }),
  ),
);

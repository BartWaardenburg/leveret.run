/**
 * The files of the runs in the object store, and who owns them.
 *
 * Each upload writes its own keys and records them here first as `pending`.
 * The commit of the run makes them `kept`, in the same transaction. The purge
 * of the run from the trash and a stopped upload make them `dropped`. The
 * alarm of the store and a later upload remove the files that are not `kept`
 * and whose `delete_after` is over.
 *
 * `delete_after` of an upload lies far after the time that an upload can
 * write, so a cleanup never meets a write. A commit after it is refused.
 *
 * Runs from before version 13 have no row here until their purge. Their
 * keys are never used again.
 */
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  decodeRow,
  LATEST_SCHEMA_VERSION,
  type DeletedRunIdError,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import { isStoreClosed } from "./closed.ts";
import { forgetRemovedRuns } from "./scheduledRuns.ts";
import { migrateStore, recordRun, recordWatchRecording } from "./store.ts";

/** A file that an upload is going to write. */
export interface UploadFile {
  readonly key: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** The time until a cleanup removes the files of an upload without a run: 1 hour. */
const UPLOAD_KEEP_MS = 60 * 60 * 1000;

/** The wait after the object store did not remove a file: 1 hour. */
const REMOVE_RETRY_MS = 60 * 60 * 1000;

/** The most files that one cleanup removes. */
const CLEANUP_BATCH = 20;

const KeyRow = Schema.Struct({ key: Schema.String });

const placeholders = (values: ReadonlyArray<unknown>): string =>
  Arr.join(
    Arr.map(values, () => "?"),
    ", ",
  );

/** Marks the next files that nothing uses, for the caller to remove. */
export const takeDueFiles = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      `UPDATE run_files SET state = 'dropped' WHERE key IN (
         SELECT key FROM run_files WHERE state <> 'kept' AND delete_after <= ?
         ORDER BY delete_after ASC LIMIT ?
       ) RETURNING key`,
      [nowMs, CLEANUP_BATCH],
    );
    return yield* Effect.forEach(rows, (row) =>
      Effect.map(decodeRow(KeyRow, "takeDueFiles", row), ({ key }) => key),
    );
  });

/** The files that the object store removed, and the files that it kept. */
interface RemovedFiles {
  readonly removed: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<string>;
}

/** Removes each file from the object store. A file that fails does not stop the others. */
export const removeFiles = <E, R>(
  keys: ReadonlyArray<string>,
  removeObject: (key: string) => Effect.Effect<unknown, E, R>,
): Effect.Effect<RemovedFiles, never, R> =>
  Effect.gen(function* () {
    const [removed, kept] = yield* Effect.partition(keys, (key) =>
      removeObject(key).pipe(
        Effect.as(key),
        Effect.mapError(() => key),
      ),
    );
    if (kept.length > 0) {
      yield* Effect.logWarning("Unused run files stay for now", { paths: kept });
    }
    return { removed, kept };
  });

/** Lets files that the object store did not remove wait for a later cleanup. */
export const postponeFiles = <R>(
  sql: UserStoreSql<R>,
  keys: ReadonlyArray<string>,
  nowMs: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `UPDATE run_files SET delete_after = ?
       WHERE state = 'dropped' AND key IN (${placeholders(keys)})`,
      [nowMs + REMOVE_RETRY_MS, ...keys],
    ),
  );

/**
 * Records the files of an upload before its first write. Gives the files of
 * earlier uploads and deletes that nothing uses, for the caller to remove.
 * An upload also forgets the scheduled runs that a restore can no longer
 * bring back, because a runner who only runs makes no other write.
 */
export const openUpload = <R>(
  sql: UserStoreSql<R>,
  files: ReadonlyArray<UploadFile>,
): Effect.Effect<ReadonlyArray<string>, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const nowMs = yield* Clock.currentTimeMillis;
      yield* forgetRemovedRuns(sql, nowMs);
      const due = yield* takeDueFiles(sql, nowMs);
      for (const { bytes, key, sha256 } of files) {
        yield* sql.exec(
          `INSERT INTO run_files (key, bytes, sha256, state, delete_after)
           VALUES (?, ?, ?, 'pending', ?)`,
          [key, bytes, sha256, nowMs + UPLOAD_KEEP_MS],
        );
      }
      return due;
    }),
  );

/** Forgets files that the caller removed from the object store after `openUpload`. */
export const forgetFiles = <R>(
  sql: UserStoreSql<R>,
  keys: ReadonlyArray<string>,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      yield* sql.exec(
        `DELETE FROM run_files WHERE state = 'dropped' AND key IN (${placeholders(keys)})`,
        keys,
      );
    }),
  );

/**
 * Runs `record` and gives the two files of the input to the run that it
 * created. An upload that is stopped or too old fails, and `record` then
 * leaves nothing. Another outcome gives the files no owner.
 */
const commitUpload = <A, E, R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
  record: Effect.Effect<A, E, R>,
  created: (result: A) => boolean,
): Effect.Effect<A, E | UserStoreError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const result = yield* record;
      if (created(result)) {
        const kept = yield* sql.exec(
          `UPDATE run_files SET state = 'kept', delete_after = NULL
           WHERE key IN (?, ?) AND state = 'pending' AND delete_after > ?
           RETURNING key`,
          [input.originalObjectKey, input.sampleObjectKey, yield* Clock.currentTimeMillis],
        );
        if (kept.length !== 2) {
          return yield* new UserStoreError({
            operation: "commitUpload",
            message: "The upload took too long. Its files are no longer kept.",
          });
        }
      }
      return result;
    }),
  );

/**
 * Stops an upload that gave no run, and gives its files for the caller to
 * remove. An upload whose commit succeeded keeps its files, also when the
 * answer of the commit was lost. A closed store keeps nothing.
 */
export const releaseUpload = <R>(
  sql: UserStoreSql<R>,
  keys: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      if (yield* isStoreClosed(sql)) {
        return keys;
      }
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const kept = yield* Effect.forEach(
        yield* sql.exec(
          `SELECT key FROM run_files WHERE state = 'kept' AND key IN (${placeholders(keys)})`,
          keys,
        ),
        (row) => Effect.map(decodeRow(KeyRow, "releaseUpload", row), ({ key }) => key),
      );
      // The time of the cleanup stays: a write that stopped half way can still land until then.
      yield* sql.exec(
        `UPDATE run_files SET state = 'dropped'
         WHERE state = 'pending' AND key IN (${placeholders(keys)})`,
        keys,
      );
      return Arr.filter(keys, (key) => !Arr.contains(kept, key));
    }),
  );

/** Records an imported run and gives it the files of its upload. */
export const commitRun = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<
  RecordRunResult,
  DeletedRunIdError | UserStoreError | UserStoreMigrationError,
  R
> => commitUpload(sql, input, recordRun(sql, input), ({ deduplicated }) => !deduplicated);

/** Records a watch recording and gives it the files of its upload. */
export const commitWatchRecording = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<RecordWatchRecordingResult, UserStoreError | UserStoreMigrationError, R> =>
  commitUpload(sql, input, recordWatchRecording(sql, input), ({ status }) => status === "created");

/** The two R2 objects of each run: the original recording and the samples. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { UserStoreError, UserStoreMigrationError, UserStoreSql } from "./schema.ts";
import { decodeRow, migrateStore } from "./store.ts";

const RawRunObjectsRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  original_object_key: Schema.String,
  original_sha256: Schema.String,
  sample_object_key: Schema.String,
  sample_sha256: Schema.String,
});

/** The keys and the hashes of the objects of one stored run. */
export interface StoredRunObjects {
  readonly runId: string;
  readonly startedAt: number;
  readonly originalObjectKey: string;
  readonly originalSha256: string;
  readonly sampleObjectKey: string;
  readonly sampleSha256: string;
}

/**
 * Lists the objects of all runs, the oldest run first. The query reads no
 * JSON column, so a run with a corrupt document still gives its objects.
 */
export const listRunObjects = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredRunObjects>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql);
    const rows = yield* sql.exec(
      `SELECT id, started_at, original_object_key, original_sha256, sample_object_key, sample_sha256
       FROM runs ORDER BY started_at ASC, id ASC`,
    );
    return yield* Effect.forEach(rows, (raw) =>
      Effect.map(decodeRow(RawRunObjectsRow, "listRunObjects", raw), (row) => ({
        runId: row.id,
        startedAt: row.started_at,
        originalObjectKey: row.original_object_key,
        originalSha256: row.original_sha256,
        sampleObjectKey: row.sample_object_key,
        sampleSha256: row.sample_sha256,
      })),
    );
  });

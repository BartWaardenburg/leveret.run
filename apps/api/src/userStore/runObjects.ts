/** The two R2 objects of each run: the original recording and the samples. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  decodeRow,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import { migrateStore } from "./store.ts";

const RawRunObjectsRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  original_object_key: Schema.String,
  original_sha256: Schema.String,
  sample_object_key: Schema.String,
  sample_sha256: Schema.String,
  original_bytes: Schema.NullOr(Schema.Finite),
  sample_bytes: Schema.NullOr(Schema.Finite),
});

/**
 * The keys, the hashes and the sizes of the objects of one stored run. The
 * sizes of a run from before version 13 are `null`.
 */
export interface StoredRunObjects {
  readonly runId: string;
  readonly startedAt: number;
  readonly originalObjectKey: string;
  readonly originalSha256: string;
  readonly originalBytes: number | null;
  readonly sampleObjectKey: string;
  readonly sampleSha256: string;
  readonly sampleBytes: number | null;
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
      `SELECT r.id, r.started_at, r.original_object_key, r.original_sha256, r.sample_object_key,
              r.sample_sha256, CASE WHEN o.bytes >= 0 THEN o.bytes END AS original_bytes,
              CASE WHEN s.bytes >= 0 THEN s.bytes END AS sample_bytes
       FROM runs r
       LEFT JOIN run_files o ON o.key = r.original_object_key
       LEFT JOIN run_files s ON s.key = r.sample_object_key
       ORDER BY r.started_at ASC, r.id ASC`,
    );
    return yield* Effect.forEach(rows, (raw) =>
      Effect.map(decodeRow(RawRunObjectsRow, "listRunObjects", raw), (row) => ({
        runId: row.id,
        startedAt: row.started_at,
        originalObjectKey: row.original_object_key,
        originalSha256: row.original_sha256,
        originalBytes: row.original_bytes,
        sampleObjectKey: row.sample_object_key,
        sampleSha256: row.sample_sha256,
        sampleBytes: row.sample_bytes,
      })),
    );
  });

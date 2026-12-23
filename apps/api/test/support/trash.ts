/** The files of the object store next to the runs in the trash. */
import { expect } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import type { UserStoreSql } from "../../src/userStore/schema.ts";
import { textOf } from "../../src/userStore/store.ts";

const keysOf = (sql: UserStoreSql, runs: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.map(
    Effect.orDie(
      sql.exec(
        `SELECT original_object_key AS key FROM ${runs}
         UNION ALL
         SELECT sample_object_key FROM ${runs}`,
      ),
    ),
    Arr.map(({ key }) => textOf(key)),
  );

/**
 * The keys of the files of the active runs. The object store must hold these
 * files and the files of the runs in the trash, and no other file.
 */
export const activeFiles = (
  sql: UserStoreSql,
  objects: ReadonlyMap<string, Uint8Array>,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const active = yield* keysOf(sql, "runs");
    const trashed = yield* keysOf(
      sql,
      "(SELECT * FROM deleted_runs WHERE purge_after IS NOT NULL)",
    );
    expect(Arr.sort(objects.keys(), Str.Order)).toEqual(
      Arr.sort([...active, ...trashed], Str.Order),
    );
    return active;
  });

/** Ends the time in the trash of each deleted run. */
export const endTrashTime = (sql: UserStoreSql): Effect.Effect<unknown> =>
  Effect.orDie(sql.exec("UPDATE deleted_runs SET purge_after = 1 WHERE purge_after IS NOT NULL"));

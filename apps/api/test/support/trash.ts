/** The files of the object store next to the runs in the trash. */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { UserStoreSql } from "../../src/userStore/schema.ts";

/** The keys of the files that no run in the trash owns. */
export const filesOutsideTrash = (
  sql: UserStoreSql,
  objects: ReadonlyMap<string, Uint8Array>,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.map(
    Effect.orDie(
      sql.exec(
        `SELECT original_object_key AS key FROM deleted_runs WHERE purge_after IS NOT NULL
         UNION ALL
         SELECT sample_object_key FROM deleted_runs WHERE purge_after IS NOT NULL`,
      ),
    ),
    (rows) => Arr.filter([...objects.keys()], (name) => !Arr.some(rows, ({ key }) => key === name)),
  );

/** Ends the time in the trash of each deleted run. */
export const endTrashTime = (sql: UserStoreSql): Effect.Effect<unknown> =>
  Effect.orDie(sql.exec("UPDATE deleted_runs SET purge_after = 1 WHERE purge_after IS NOT NULL"));

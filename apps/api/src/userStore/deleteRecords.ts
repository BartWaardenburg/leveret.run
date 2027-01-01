/** Stored delete records in `store_meta`. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeRow, type UserStoreError, type UserStoreSql } from "./schema.ts";

const DeleteRecordRow = Schema.Struct({ value: Schema.Finite });

/** The `store_meta` key that marks a deleted route, so a late repeat of its create does not restore it. */
const deletedRouteKey = (routeId: string): string => `deleted_route:${routeId}`;

/** The `changeSeq` of a delete record in `store_meta`, or `null` when absent. */
const findDeleteRecord = <R>(
  sql: UserStoreSql<R>,
  key: string,
  operation: string,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw] = yield* sql.exec("SELECT value FROM store_meta WHERE key = ?", [key]);
    return raw === undefined ? null : (yield* decodeRow(DeleteRecordRow, operation, raw)).value;
  });

/** The `changeSeq` of the delete of a route, or `null` when no route with this identifier was deleted. */
export const findDeletedRoute = <R>(
  sql: UserStoreSql<R>,
  routeId: string,
): Effect.Effect<number | null, UserStoreError, R> =>
  findDeleteRecord(sql, deletedRouteKey(routeId), "findDeletedRoute");

/** Records a deleted route in `store_meta` with its `changeSeq`. */
export const recordDeletedRoute = <R>(
  sql: UserStoreSql<R>,
  routeId: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `INSERT INTO store_meta (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [deletedRouteKey(routeId), changeSeq],
    ),
  );

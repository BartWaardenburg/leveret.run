/**
 * The end of a user store. The account purge closes the store before it
 * removes files, and nothing opens it again. The time of the close is the
 * only value that stays after the purge. It holds no personal data.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { UserStoreError, type UserStoreSql } from "./schema.ts";

const ClosedRow = Schema.Struct({ value: Schema.Finite });

/** The time of the close, or `null` for an open store. The store must have `store_meta`. */
const readClosedAt = <R>(sql: UserStoreSql<R>): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw] = yield* sql.exec("SELECT value FROM store_meta WHERE key = 'closed_at'");
    if (raw === undefined) {
      return null;
    }
    const row = yield* Schema.decodeUnknownEffect(ClosedRow)(raw).pipe(
      Effect.mapError(
        (error) => new UserStoreError({ operation: "readClosedAt", message: String(error) }),
      ),
    );
    return row.value;
  });

/** Fails for a closed store. Each call reaches this check through the migration. */
export const refuseClosedStore = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.flatMap(readClosedAt(sql), (closedAt) =>
    closedAt === null
      ? Effect.void
      : Effect.fail(new UserStoreError({ operation: "open", message: "The store is closed." })),
  );

/** `true` for a closed store. A store without a table is open. */
export const isStoreClosed = <R>(sql: UserStoreSql<R>): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    const tables = yield* sql.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'store_meta'",
    );
    return Arr.isReadonlyArrayNonEmpty(tables) && (yield* readClosedAt(sql)) !== null;
  });

/**
 * Closes the store for each later call and gives the time of the first close.
 * It needs no migrated store, so it also closes an account without data.
 */
export const closeUserStore = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<number, UserStoreError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* sql.exec(
        "CREATE TABLE IF NOT EXISTS store_meta (key TEXT PRIMARY KEY NOT NULL, value INTEGER NOT NULL) STRICT",
      );
      yield* sql.exec("INSERT OR IGNORE INTO store_meta (key, value) VALUES ('closed_at', ?)", [
        nowMs,
      ]);
      return (yield* readClosedAt(sql)) ?? nowMs;
    }),
  );

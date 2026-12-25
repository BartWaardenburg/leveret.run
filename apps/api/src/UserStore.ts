import * as Cloudflare from "@alchemy.run/cloudflare";
import { PlanRefusedError } from "@leveret/contract/Errors";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { DurableObjectStorageError } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Effect from "effect/Effect";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { refuseWhenClosed } from "./userStore/closed.ts";
import { makeUserStoreOperations } from "./userStore/operations.ts";
import {
  DeletedRunIdError,
  PlanWriteError,
  type SqlParam,
  StaleZoneFillError,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSql,
} from "./userStore/schema.ts";
import type { UserStoreShape } from "./userStore/shape.ts";
import type { StoreAlarm } from "./userStore/storeAlarm.ts";

/**
 * Per-user Durable Object backed by SQLite (default storage mode in Alchemy).
 * Each user owns one object keyed by `user_id`, so writes serialize per user
 * and schema migrations upgrade each store on its next access.
 */
export class UserStore extends Cloudflare.DurableObject<
  UserStore,
  UserStoreShape<RuntimeContext>
>()("UserStore", {
  errors: [
    DeletedRunIdError,
    PlanRefusedError,
    PlanWriteError,
    StaleZoneFillError,
    UserStoreError,
    UserStoreMigrationError,
  ],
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

const alarmOf = (storage: DurableStorage): StoreAlarm<RuntimeContext> => ({
  get: storage.getAlarm(),
  set: (atMs) => storage.setAlarm(atMs),
});

export const UserStoreLive = UserStore.make(
  Effect.map(bindRunSamplesBucket, (runSamples) =>
    Effect.map(Cloudflare.DurableObjectState, (state): UserStoreShape<RuntimeContext> => {
      const store = durableSqlOf(state.storage);
      return makeUserStoreOperations({
        store,
        sql: refuseWhenClosed(store),
        alarm: alarmOf(state.storage),
        deleteAlarm: state.storage.deleteAlarm(),
        readObject: (key) =>
          Effect.flatMap(runSamples.get(key), (object) =>
            object === null ? Effect.succeed(null) : object.bytes(),
          ),
        removeObject: (key) => runSamples.delete(key),
      });
    }),
  ),
);

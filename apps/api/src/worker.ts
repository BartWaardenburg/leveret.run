import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { bindAccountsDatabase } from "./AccountsDatabase.ts";
import { userStoreTestHooksConfig } from "./config/testLane.ts";
import { apiRoutes } from "./http/routes.ts";
import { type UserStoreTestBackend, userStoreTestRoutes } from "./http/testRoutes.ts";
import { UserStoreError } from "./userStore/schema.ts";
import { UserStore, UserStoreLive } from "./UserStore.ts";

/**
 * The API Worker. It serves the `LeveretApi` of `@leveret/contract` and owns
 * the accounts D1 binding and per-user `UserStore` Durable Object namespace.
 * Alchemy loads the Worker from the default export of this module.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const accountsDb = yield* bindAccountsDatabase;
    const userStores = yield* UserStore;
    const enableTestHooks = yield* userStoreTestHooksConfig;

    const testBackendFor = (context: Context.Context<RuntimeContext>): UserStoreTestBackend => ({
      pingAccountsDb: accountsDb
        .prepare("SELECT count(*) AS count FROM users")
        .first<{ readonly count: number }>()
        .pipe(
          Effect.map((row) => ({ userCount: row === null ? 0 : Number(row.count) })),
          Effect.catchDefect((defect) =>
            Effect.fail(
              new UserStoreError({
                operation: "accountsDb.ping",
                message: String(defect),
              }),
            ),
          ),
          Effect.provideContext(context),
        ),
      migrate: (userId, targetVersion) =>
        userStores.getByName(userId).migrate(targetVersion).pipe(Effect.provideContext(context)),
      putWorkout: (userId, input) =>
        userStores.getByName(userId).putWorkout(input).pipe(Effect.provideContext(context)),
      putPlannedRun: (userId, input) =>
        userStores.getByName(userId).putPlannedRun(input).pipe(Effect.provideContext(context)),
      snapshot: (userId, targetVersion) =>
        userStores.getByName(userId).snapshot(targetVersion).pipe(Effect.provideContext(context)),
    });

    return {
      fetch: Effect.flatMap(Effect.context<RuntimeContext>(), (context) => {
        const routes = enableTestHooks
          ? Layer.merge(apiRoutes, userStoreTestRoutes(testBackendFor(context)))
          : apiRoutes;
        return routes.pipe(
          Layer.provide([HttpPlatform.layer, Etag.layer]),
          HttpRouter.toHttpEffect,
          Effect.flatten,
        );
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(UserStoreLive, Cloudflare.D1.QueryDatabaseBinding))),
) {}

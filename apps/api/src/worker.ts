import * as Cloudflare from "@alchemy.run/cloudflare";
import { InternalError } from "@leveret/contract/Errors";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { bindAccountsDatabase } from "./AccountsDatabase.ts";
import { webAuthnConfig } from "./auth/config.ts";
import { makePasskeyAuthService } from "./auth/service.ts";
import {
  type AccountsParam,
  type AccountsSql,
  type AccountsStatement,
  AccountsStoreError,
} from "./auth/store.ts";
import { userStoreTestHooksConfig } from "./config/testLane.ts";
import { type ApiBackend, makeApiRoutes } from "./http/routes.ts";
import { type UserStoreTestBackend, userStoreTestRoutes } from "./http/testRoutes.ts";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { UserStoreError } from "./userStore/schema.ts";
import { UserStore, UserStoreLive } from "./UserStore.ts";

/**
 * The API Worker. It serves the `LeveretApi` of `@leveret/contract` and owns
 * the accounts D1 binding, `RunSamples` R2 bucket, and per-user `UserStore`
 * Durable Object namespace. Alchemy loads the Worker from the default export.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const accountsDb = yield* bindAccountsDatabase;
    const runSamples = yield* bindRunSamplesBucket;
    const userStores = yield* UserStore;
    const enableTestHooks = yield* userStoreTestHooksConfig;
    const authConfig = yield* webAuthnConfig;

    const accountsSqlFor = (context: Context.Context<RuntimeContext>): AccountsSql => ({
      query: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .all<Readonly<Record<string, unknown>>>()
          .pipe(
            Effect.map((result) => result.results),
            Effect.catchDefect((defect) =>
              Effect.fail(
                new AccountsStoreError({
                  operation: "d1.query",
                  message: String(defect),
                }),
              ),
            ),
            Effect.mapError((error) =>
              Schema.is(AccountsStoreError)(error)
                ? error
                : new AccountsStoreError({
                    operation: "d1.query",
                    message: String(error),
                  }),
            ),
            Effect.provideContext(context),
          ),
      execute: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .run()
          .pipe(
            Effect.asVoid,
            Effect.catchDefect((defect) =>
              Effect.fail(
                new AccountsStoreError({
                  operation: "d1.execute",
                  message: String(defect),
                }),
              ),
            ),
            Effect.mapError((error) =>
              Schema.is(AccountsStoreError)(error)
                ? error
                : new AccountsStoreError({
                    operation: "d1.execute",
                    message: String(error),
                  }),
            ),
            Effect.provideContext(context),
          ),
      batch: (statements: ReadonlyArray<AccountsStatement>) =>
        accountsDb
          .batch(
            Arr.map(statements, (statement) =>
              accountsDb.prepare(statement.sql).bind(...(statement.params ?? [])),
            ),
          )
          .pipe(
            Effect.asVoid,
            Effect.catchDefect((defect) =>
              Effect.fail(
                new AccountsStoreError({
                  operation: "d1.batch",
                  message: String(defect),
                }),
              ),
            ),
            Effect.mapError((error) =>
              Schema.is(AccountsStoreError)(error)
                ? error
                : new AccountsStoreError({
                    operation: "d1.batch",
                    message: String(error),
                  }),
            ),
            Effect.provideContext(context),
          ),
    });

    const apiBackendFor = (context: Context.Context<RuntimeContext>): ApiBackend => ({
      auth: makePasskeyAuthService(accountsSqlFor(context), authConfig),
      putRunObjectCreateOnly: (key, bytes, contentType) =>
        runSamples
          .put(key, bytes, {
            onlyIf: { etagDoesNotMatch: "*" },
            httpMetadata: { contentType },
          })
          .pipe(
            Effect.asVoid,
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getRunObject: (key) =>
        runSamples.get(key).pipe(
          Effect.flatMap((object) => (object === null ? Effect.succeed(null) : object.bytes())),
          Effect.mapError((error) => new InternalError({ message: String(error) })),
          Effect.provideContext(context),
        ),
      deleteRunObject: (key) =>
        runSamples.delete(key).pipe(
          Effect.mapError((error) => new InternalError({ message: String(error) })),
          Effect.provideContext(context),
        ),
      recordRun: (userId, input) =>
        userStores
          .getByName(userId)
          .recordRun(input)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      recordWatchRecording: (userId, input) =>
        userStores
          .getByName(userId)
          .recordWatchRecording(input)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listRuns: (userId) =>
        userStores
          .getByName(userId)
          .listRuns()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getRun: (userId, runId) =>
        userStores
          .getByName(userId)
          .getRun(runId)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      updateRun: (userId, runId, patch) =>
        userStores
          .getByName(userId)
          .updateRun(runId, patch)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      deleteRun: (userId, runId) =>
        userStores
          .getByName(userId)
          .deleteRun(runId)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getFitnessReport: (userId) =>
        userStores
          .getByName(userId)
          .getFitnessReport()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getRecords: (userId, year) =>
        userStores
          .getByName(userId)
          .getRecords(year)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listShoes: (userId) =>
        userStores
          .getByName(userId)
          .listShoes()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      createShoe: (userId, id, input) =>
        userStores
          .getByName(userId)
          .createShoe(id, input)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      updateShoe: (userId, shoeId, patch) =>
        userStores
          .getByName(userId)
          .updateShoe(shoeId, patch)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listRoutes: (userId) =>
        userStores
          .getByName(userId)
          .listRoutes()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      createRoute: (userId, id, input) =>
        userStores
          .getByName(userId)
          .createRoute(id, input)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      deleteRoute: (userId, routeId) =>
        userStores
          .getByName(userId)
          .deleteRoute(routeId)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listStretches: (userId) =>
        userStores
          .getByName(userId)
          .listStretches()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      createStretch: (userId, id, input) =>
        userStores
          .getByName(userId)
          .createStretch(id, input)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getSettings: (userId) =>
        userStores
          .getByName(userId)
          .getSettings()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      updateSettings: (userId, patch) =>
        userStores
          .getByName(userId)
          .updateSettings(patch)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      applyRunMetricsUpdate: (userId, runId, update) =>
        userStores
          .getByName(userId)
          .applyRunMetricsUpdate(runId, update)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getPlan: (userId) =>
        userStores
          .getByName(userId)
          .getPlan()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      putPlan: (userId, input, nowMs) =>
        userStores
          .getByName(userId)
          .putPlan(input, nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getAccountDeletion: (userId) =>
        userStores
          .getByName(userId)
          .getAccountDeletion()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      setAccountDeletion: (userId, scheduledForMs, nowMs) =>
        userStores
          .getByName(userId)
          .setAccountDeletion(scheduledForMs, nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
    });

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
        const liveApiRoutes = makeApiRoutes(apiBackendFor(context));
        const routes = enableTestHooks
          ? Layer.merge(liveApiRoutes, userStoreTestRoutes(testBackendFor(context)))
          : liveApiRoutes;
        return routes.pipe(
          Layer.provide([HttpPlatform.layer, Etag.layer]),
          HttpRouter.toHttpEffect,
          Effect.flatten,
        );
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        UserStoreLive,
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.R2.ReadWriteBucketBinding,
      ),
    ),
  ),
) {}

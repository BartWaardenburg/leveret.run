import * as Cloudflare from "@alchemy.run/cloudflare";
import { InternalError, PlanRefusedError } from "@leveret/contract/Errors";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type AccountPurgeBackend, runAccountPurge } from "./account/purge.ts";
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
import { tileRoutes } from "./http/tileRoutes.ts";
import {
  accountPurgeTestRoute,
  type UserStoreTestBackend,
  userStoreTestRoutes,
} from "./http/testRoutes.ts";
import { makeTileBackend, type MapTilesStore } from "./maps/backend.ts";
import { mapTilesConfig } from "./maps/config.ts";
import { bindMapTilesBucket } from "./MapTilesBucket.ts";
import { mcpRoutes } from "./mcp/server.ts";
import { makeMcpTokenService } from "./mcp/tokens.ts";
import type { PlanBackend } from "./plan/service.ts";
import { routingConfig } from "./routing/config.ts";
import { makeRouteService } from "./routing/service.ts";
import { fetchValhallaSend, makeValhallaClient } from "./routing/valhalla.ts";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import {
  DeletedRunIdError,
  PlanWriteError,
  StaleZoneFillError,
  UserStoreError,
} from "./userStore/schema.ts";
import { UserStore, UserStoreLive } from "./UserStore.ts";
import { makeWeatherKit, noWeather, weatherKitConfig } from "./weather/WeatherKit.ts";

/** Keeps a refused plan write for the client. Another failure of the store is internal. */
const planStoreFailure = (error: unknown): PlanWriteError | InternalError =>
  Schema.is(PlanWriteError)(error) ? error : new InternalError({ message: String(error) });

/** Keeps the reason why a race has no plan, and a refused plan write. */
const generationFailure = (error: unknown): PlanRefusedError | PlanWriteError | InternalError =>
  Schema.is(PlanRefusedError)(error) ? error : planStoreFailure(error);

/** The hourly cron of the account purge, at minute 17 to stay off the top of the hour. */
const ACCOUNT_PURGE_CRON = "17 * * * *";

/**
 * The API Worker. It serves the `LeveretApi` of `@leveret/contract` and owns
 * the accounts D1 binding, the `RunSamples` and `MapTiles` R2 buckets, and
 * the per-user `UserStore` Durable Object namespace. Alchemy loads the Worker from the default export.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const accountsDb = yield* bindAccountsDatabase;
    const runSamples = yield* bindRunSamplesBucket;
    const mapTiles = yield* bindMapTilesBucket;
    const tilesConfig = yield* mapTilesConfig;
    const userStores = yield* UserStore;
    const enableTestHooks = yield* userStoreTestHooksConfig;
    const authConfig = yield* webAuthnConfig;
    const weatherConfig = yield* weatherKitConfig;
    const httpClient = yield* HttpClient.HttpClient;
    const weather = Option.match(weatherConfig, {
      onNone: () => noWeather,
      onSome: (config) => makeWeatherKit(config, httpClient, Clock.currentTimeMillis),
    });
    const { valhallaUrl } = yield* routingConfig;
    // One service per isolate, so the leg cache serves every request of the isolate.
    const routing = makeRouteService({
      valhalla:
        valhallaUrl === null
          ? null
          : makeValhallaClient(fetchValhallaSend(valhallaUrl, httpClient)),
    });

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

    const listRunObjectsUnder = (
      prefix: string,
      cursor?: string,
    ): Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly size: number }>,
      InternalError,
      RuntimeContext
    > =>
      runSamples.list(cursor === undefined ? { prefix } : { prefix, cursor }).pipe(
        Effect.mapError((error) => new InternalError({ message: String(error) })),
        Effect.flatMap((page) => {
          const objects = Arr.map(page.objects, ({ key, size }) => ({ key, size }));
          return page.truncated
            ? Effect.map(listRunObjectsUnder(prefix, page.cursor), (rest) => [...objects, ...rest])
            : Effect.succeed(objects);
        }),
      );

    const purgeBackendFor = (context: Context.Context<RuntimeContext>): AccountPurgeBackend => ({
      sql: accountsSqlFor(context),
      getAccountDeletion: (userId) =>
        userStores
          .getByName(userId)
          .getAccountDeletion()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      closeUserStore: (userId, nowMs) =>
        userStores
          .getByName(userId)
          .close(nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      purgeUserStore: (userId) =>
        userStores
          .getByName(userId)
          .purgeData()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listObjectKeys: (prefix) =>
        listRunObjectsUnder(prefix).pipe(
          Effect.map(Arr.map(({ key }) => key)),
          Effect.provideContext(context),
        ),
      deleteObjects: (keys) =>
        runSamples.delete(Arr.fromIterable(keys)).pipe(
          Effect.mapError((error) => new InternalError({ message: String(error) })),
          Effect.provideContext(context),
        ),
    });

    yield* Cloudflare.Workers.cron(ACCOUNT_PURGE_CRON, (controller) =>
      Effect.flatMap(Effect.context<RuntimeContext>(), (context) =>
        runAccountPurge(purgeBackendFor(context), controller.scheduledTime),
      ).pipe(
        Effect.tap((report) => Effect.logInfo("Account purge finished", report)),
        Effect.tapError((error) => Effect.logError("Account purge failed", error)),
      ),
    );

    const mapTilesStoreFor = (context: Context.Context<RuntimeContext>): MapTilesStore => ({
      head: (key) =>
        mapTiles.head(key).pipe(
          Effect.map((object) => (object === null ? null : { etag: object.etag })),
          Effect.mapError((error) => new InternalError({ message: String(error) })),
          Effect.provideContext(context),
        ),
      get: (key, range) =>
        mapTiles.get(key, range === null ? undefined : { range }).pipe(
          Effect.flatMap((object) =>
            object === null
              ? Effect.succeed(null)
              : Effect.map(object.bytes(), (bytes) => ({ bytes, etag: object.etag })),
          ),
          Effect.mapError((error) => new InternalError({ message: String(error) })),
          Effect.provideContext(context),
        ),
    });

    const planBackendFor = (context: Context.Context<RuntimeContext>): PlanBackend => ({
      listWorkouts: (userId, includeDeleted) =>
        userStores
          .getByName(userId)
          .listWorkouts(includeDeleted)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      putWorkout: (userId, workoutId, request, nowMs) =>
        userStores
          .getByName(userId)
          .putWorkout(workoutId, request, nowMs)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      deleteWorkout: (userId, workoutId, baseRevision, nowMs) =>
        userStores
          .getByName(userId)
          .deleteWorkout(workoutId, baseRevision, nowMs)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      listScheduledRuns: (userId, range) =>
        userStores
          .getByName(userId)
          .listScheduledRuns(range)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      applyScheduledRuns: (userId, operations, nowMs) =>
        userStores
          .getByName(userId)
          .applyScheduledRuns(operations, nowMs)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      getPlanContext: (userId, nowMs) =>
        userStores
          .getByName(userId)
          .getPlanContext(nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getPreparedSource: (userId, nowMs) =>
        userStores
          .getByName(userId)
          .getPreparedSource(nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      generatePlan: (userId, applyToken, nowMs) =>
        userStores
          .getByName(userId)
          .generatePlan(applyToken, nowMs)
          .pipe(Effect.mapError(generationFailure), Effect.provideContext(context)),
      suggestForDay: (userId, date, nowMs) =>
        userStores
          .getByName(userId)
          .suggestForDay(date, nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
    });

    const apiBackendFor = (context: Context.Context<RuntimeContext>): ApiBackend => ({
      tiles: makeTileBackend(mapTilesStoreFor(context), tilesConfig),
      routing,
      plan: planBackendFor(context),
      auth: makePasskeyAuthService(accountsSqlFor(context), authConfig, (work) =>
        Cloudflare.waitUntil(work).pipe(Effect.provideContext(context)),
      ),
      accountsSql: accountsSqlFor(context),
      mcpTokens: makeMcpTokenService(accountsSqlFor(context)),
      weather,
      setRunWeather: (userId, runId, runWeather) =>
        userStores
          .getByName(userId)
          .setRunWeather(runId, runWeather)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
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
      openUpload: (userId, files) =>
        userStores
          .getByName(userId)
          .openUpload(files)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      releaseUpload: (userId, keys) =>
        userStores
          .getByName(userId)
          .releaseUpload(keys)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      forgetFiles: (userId, keys) =>
        userStores
          .getByName(userId)
          .forgetFiles(keys)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getImportRunId: (userId, baseId) =>
        userStores
          .getByName(userId)
          .getImportRunId(baseId)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      recordRun: (userId, input) =>
        userStores
          .getByName(userId)
          .recordRun(input)
          .pipe(
            Effect.mapError((error) =>
              Schema.is(DeletedRunIdError)(error)
                ? error
                : new InternalError({ message: String(error) }),
            ),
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
      getRecordingHash: (userId, runId) =>
        userStores
          .getByName(userId)
          .getRecordingHash(runId)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getRunDocument: (userId, runId, nowMs) =>
        userStores
          .getByName(userId)
          .getRunDocument(runId, nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listRunObjectSizes: (userId) =>
        listRunObjectsUnder(`${userId}/runs/`).pipe(
          Effect.map((objects) => new Map(Arr.map(objects, ({ key, size }) => [key, size]))),
          Effect.provideContext(context),
        ),
      listRunObjects: (userId) =>
        userStores
          .getByName(userId)
          .listRunObjects()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getExportSource: (userId) =>
        userStores
          .getByName(userId)
          .getExportSource()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      updateRun: (userId, runId, patch) =>
        userStores
          .getByName(userId)
          .updateRun(runId, patch)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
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
      getPrediction: (userId, nowMs) =>
        userStores
          .getByName(userId)
          .getPrediction(nowMs)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      getRecords: (userId, nowMs) =>
        userStores
          .getByName(userId)
          .getRecords(nowMs)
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
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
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
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      updateRoute: (userId, routeId, input) =>
        userStores
          .getByName(userId)
          .updateRoute(routeId, input)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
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
      createStretch: (userId, id, input, measured) =>
        userStores
          .getByName(userId)
          .createStretch(id, input, measured)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      updateStretch: (userId, stretchId, input) =>
        userStores
          .getByName(userId)
          .updateStretch(stretchId, input)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      deleteStretch: (userId, stretchId, baseChangeSeq) =>
        userStores
          .getByName(userId)
          .deleteStretch(stretchId, baseChangeSeq)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
      getSettings: (userId) =>
        userStores
          .getByName(userId)
          .getSettings()
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      listZoneFillRuns: (userId, timeZone) =>
        userStores
          .getByName(userId)
          .listZoneFillRuns(timeZone)
          .pipe(
            Effect.mapError((error) => new InternalError({ message: String(error) })),
            Effect.provideContext(context),
          ),
      updateSettings: (userId, patch, fill) =>
        userStores
          .getByName(userId)
          .updateSettings(patch, fill)
          .pipe(
            Effect.mapError((error) =>
              Schema.is(StaleZoneFillError)(error) ? error : planStoreFailure(error),
            ),
            Effect.provideContext(context),
          ),
      updateRunMetrics: (userId, runId, update, baseChangeSeq, nowMs) =>
        userStores
          .getByName(userId)
          .updateRunMetrics(runId, update, baseChangeSeq, nowMs)
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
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
          .pipe(Effect.mapError(planStoreFailure), Effect.provideContext(context)),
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
      snapshot: (userId, targetVersion) =>
        userStores.getByName(userId).snapshot(targetVersion).pipe(Effect.provideContext(context)),
    });

    return {
      fetch: Effect.flatMap(Effect.context<RuntimeContext>(), (context) => {
        const backend = apiBackendFor(context);
        const liveApiRoutes = Layer.mergeAll(
          makeApiRoutes(backend),
          mcpRoutes(backend),
          tileRoutes(backend.tiles),
        );
        const routes = enableTestHooks
          ? Layer.mergeAll(
              liveApiRoutes,
              userStoreTestRoutes(testBackendFor(context)),
              accountPurgeTestRoute((nowMs) => runAccountPurge(purgeBackendFor(context), nowMs)),
            )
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
        Layer.provide(UserStoreLive, Cloudflare.R2.ReadWriteBucketBinding),
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.R2.ReadWriteBucketBinding,
        Cloudflare.R2.ReadBucketBinding,
        Cloudflare.Workers.CronEventSourceLive,
        FetchHttpClient.layer,
      ),
    ),
  ),
) {}

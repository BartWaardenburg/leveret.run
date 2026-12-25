import * as Cloudflare from "@alchemy.run/cloudflare";
import type { InternalError } from "@leveret/contract/Errors";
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
import { type AccountPurgeBackend, runAccountPurge } from "./account/purge.ts";
import { bindAccountsDatabase } from "./AccountsDatabase.ts";
import { webAuthnConfig } from "./auth/config.ts";
import { makePasskeyAuthService } from "./auth/service.ts";
import {
  type AccountsParam,
  type AccountsSql,
  type AccountsStatement,
  AccountsStoreError,
  pruneExpiredRows,
} from "./auth/store.ts";
import { userStoreTestHooksConfig } from "./config/testLane.ts";
import { describeError, orInternal } from "./errors/internalError.ts";
import { API_ROUTER_CONFIG } from "./http/router.ts";
import { type ApiBackend, makeApiRoutes } from "./http/routes.ts";
import { makeStoreBackend } from "./http/storeBackend.ts";
import {
  accountPurgeTestRoute,
  type UserStoreTestBackend,
  userStoreTestRoutes,
} from "./http/testRoutes.ts";
import { tileRoutes } from "./http/tileRoutes.ts";
import { makeTileBackend, type MapTilesStore } from "./maps/backend.ts";
import { mapTilesConfig } from "./maps/config.ts";
import { TileArchiveError } from "./maps/TileArchive.ts";
import { bindMapTilesBucket } from "./MapTilesBucket.ts";
import { mcpRoutes } from "./mcp/server.ts";
import { makeMcpTokenService } from "./mcp/tokens.ts";
import { routingConfig } from "./routing/config.ts";
import { makeRouteService } from "./routing/service.ts";
import { fetchValhallaSend, makeValhallaClient } from "./routing/valhalla.ts";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { UserStoreError } from "./userStore/schema.ts";
import { UserStore, UserStoreLive } from "./UserStore.ts";
import { makeWeatherKit, noWeather, weatherKitConfig } from "./weather/WeatherKit.ts";

/** Names the D1 call of a failure or a defect. The caller turns it into an internal error. */
const orStoreError =
  (operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, AccountsStoreError, R> => {
    const storeError = (error: unknown): AccountsStoreError =>
      new AccountsStoreError({ operation, message: describeError(error) });
    return effect.pipe(
      Effect.mapError(storeError),
      Effect.catchDefect((defect) => Effect.fail(storeError(defect))),
    );
  };

const tileReadError = (error: unknown): TileArchiveError =>
  new TileArchiveError({ message: describeError(error) });

/**
 * The hourly cron of the account purge and of the expired sign-in rows, at
 * minute 17 to stay off the top of the hour.
 */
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

    const storeOf = (userId: string) => userStores.getByName(userId);

    const accountsSqlFor = (context: Context.Context<RuntimeContext>): AccountsSql => ({
      query: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .all<Readonly<Record<string, unknown>>>()
          .pipe(
            Effect.map((result) => result.results),
            orStoreError("d1.query"),
            Effect.provideContext(context),
          ),
      execute: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .run()
          .pipe(Effect.asVoid, orStoreError("d1.execute"), Effect.provideContext(context)),
      batch: (statements: ReadonlyArray<AccountsStatement>) =>
        accountsDb
          .batch<Readonly<Record<string, unknown>>>(
            Arr.map(statements, (statement) =>
              accountsDb.prepare(statement.sql).bind(...(statement.params ?? [])),
            ),
          )
          .pipe(
            Effect.map(Arr.map((result) => result.results)),
            orStoreError("d1.batch"),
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
        orInternal("runSamples.list"),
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
        storeOf(userId)
          .getAccountDeletion()
          .pipe(orInternal("userStore.getAccountDeletion"), Effect.provideContext(context)),
      closeDueUserStore: (userId, nowMs) =>
        storeOf(userId)
          .closeWhenDue(nowMs)
          .pipe(orInternal("userStore.closeWhenDue"), Effect.provideContext(context)),
      purgeUserStore: (userId) =>
        storeOf(userId)
          .purgeData()
          .pipe(orInternal("userStore.purgeData"), Effect.provideContext(context)),
      listObjectKeys: (prefix) =>
        listRunObjectsUnder(prefix).pipe(
          Effect.map(Arr.map(({ key }) => key)),
          Effect.provideContext(context),
        ),
      deleteObjects: (keys) =>
        runSamples
          .delete(Arr.fromIterable(keys))
          .pipe(orInternal("runSamples.delete"), Effect.provideContext(context)),
    });

    yield* Cloudflare.Workers.cron(ACCOUNT_PURGE_CRON, (controller) =>
      Effect.flatMap(Effect.context<RuntimeContext>(), (context) =>
        pruneExpiredRows(accountsSqlFor(context), controller.scheduledTime).pipe(
          Effect.catch((error) => Effect.logError("Expired rows stay for now", error)),
          Effect.andThen(runAccountPurge(purgeBackendFor(context), controller.scheduledTime)),
        ),
      ).pipe(
        Effect.tap((report) => Effect.logInfo("Account purge finished", report)),
        Effect.tapError((error) => Effect.logError("Account purge failed", error)),
      ),
    );

    const mapTilesStoreFor = (context: Context.Context<RuntimeContext>): MapTilesStore => ({
      head: (key) =>
        mapTiles.head(key).pipe(
          Effect.map((object) => (object === null ? null : { etag: object.etag })),
          Effect.mapError(tileReadError),
          Effect.provideContext(context),
        ),
      get: (key, range) =>
        mapTiles.get(key, range === null ? undefined : { range }).pipe(
          Effect.flatMap((object) =>
            object === null
              ? Effect.succeed(null)
              : Effect.map(object.bytes(), (bytes) => ({ bytes, etag: object.etag })),
          ),
          Effect.mapError(tileReadError),
          Effect.provideContext(context),
        ),
    });

    const apiBackendFor = (context: Context.Context<RuntimeContext>): ApiBackend => ({
      ...makeStoreBackend(storeOf, Effect.provideContext(context)),
      tiles: makeTileBackend(mapTilesStoreFor(context), tilesConfig),
      routing,
      auth: makePasskeyAuthService(accountsSqlFor(context), authConfig, (work) =>
        Cloudflare.waitUntil(work).pipe(Effect.provideContext(context)),
      ),
      accountsSql: accountsSqlFor(context),
      mcpTokens: makeMcpTokenService(accountsSqlFor(context)),
      weather,
      putRunObjectCreateOnly: (key, bytes, contentType) =>
        runSamples
          .put(key, bytes, {
            onlyIf: { etagDoesNotMatch: "*" },
            httpMetadata: { contentType },
          })
          .pipe(Effect.asVoid, orInternal("runSamples.put"), Effect.provideContext(context)),
      getRunObject: (key) =>
        runSamples.get(key).pipe(
          Effect.flatMap((object) => (object === null ? Effect.succeed(null) : object.bytes())),
          orInternal("runSamples.get"),
          Effect.provideContext(context),
        ),
      deleteRunObject: (key) =>
        runSamples
          .delete(key)
          .pipe(orInternal("runSamples.delete"), Effect.provideContext(context)),
      listRunObjectSizes: (userId) =>
        listRunObjectsUnder(`${userId}/runs/`).pipe(
          Effect.map((objects) => new Map(Arr.map(objects, ({ key, size }) => [key, size]))),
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
        storeOf(userId).migrate(targetVersion).pipe(Effect.provideContext(context)),
      snapshot: (userId, targetVersion) =>
        storeOf(userId).snapshot(targetVersion).pipe(Effect.provideContext(context)),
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
          Effect.provideService(HttpRouter.RouterConfig, API_ROUTER_CONFIG),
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

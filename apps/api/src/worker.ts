import * as Cloudflare from "@alchemy.run/cloudflare";
import type { InternalError } from "@leveret/contract/Errors";
import * as Alchemy from "alchemy";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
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
import { makeRoutePackService } from "./maps/routePack/service.ts";
import { TileArchiveError } from "./maps/TileArchive.ts";
import { bindMapTilesBucket } from "./MapTilesBucket.ts";
import { mcpRoutes } from "./mcp/server.ts";
import { makeMcpTokenService } from "./mcp/tokens.ts";
import { routingConfig } from "./routing/config.ts";
import { makeRouteService } from "./routing/service.ts";
import { fetchValhallaSend, makeValhallaClient, ValhallaUnavailable } from "./routing/valhalla.ts";
import { bindRunSamplesBucket } from "./RunSamplesBucket.ts";
import { UserStoreError } from "./userStore/schema.ts";
import { UserStore, UserStoreLive } from "./UserStore.ts";
import {
  VALHALLA_CONTAINER_TIMEOUT_MS,
  ValhallaRouter,
  ValhallaRouterLive,
} from "./ValhallaRouter.ts";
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

/** Runs a binding effect inside an event's Alchemy `RuntimeContext`. */
type RunInRuntimeContext = <A, E>(
  effect: Effect.Effect<A, E, RuntimeContext>,
) => Effect.Effect<A, E>;

/** Per-request Alchemy runtime context, provided on each HTTP fetch. */
const CurrentRequestContext = Context.Reference<Context.Context<RuntimeContext> | null>(
  "@leveret/api/CurrentRequestContext",
  { defaultValue: () => null },
);

const provideRuntimeContext =
  (context: Context.Context<RuntimeContext>): RunInRuntimeContext =>
  (effect) =>
    Effect.provideContext(effect, context);

/**
 * Attaches the request context to a streamed response body so lazy pulls after
 * `fetch` returns still resolve bindings.
 */
const withStreamRequestContext = (
  response: HttpServerResponse.HttpServerResponse,
  context: Context.Context<RuntimeContext>,
): HttpServerResponse.HttpServerResponse =>
  response.body._tag === "Stream"
    ? HttpServerResponse.setBody(
        response,
        HttpBody.stream(
          Stream.provideService(response.body.stream, CurrentRequestContext, context),
          response.body.contentType,
          response.body.contentLength,
        ),
      )
    : response;

/**
 * Runs a binding effect with the active HTTP request's `RuntimeContext`.
 * Keeps `CurrentRequestContext` in the provided context so `Cloudflare.waitUntil`
 * background work also reads the same request context.
 */
const runInRequestContext: RunInRuntimeContext = (effect) =>
  Effect.flatMap(CurrentRequestContext, (context) =>
    context === null
      ? Effect.die("Missing request context.")
      : Effect.provideContext(effect, Context.add(context, CurrentRequestContext, context)),
  );

/**
 * The API Worker. It serves the `LeveretApi` of `@leveret/contract` and owns
 * the accounts D1 binding, the `RunSamples` and `MapTiles` R2 buckets, and
 * the per-user `UserStore` Durable Object namespace. Alchemy loads the Worker from the default export.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  Effect.map(Alchemy.Stage, (stage) => ({
    main: import.meta.url,
    ...(stage === "prod" ? { domain: "api.leveret.run" } : {}),
  })),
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
    const { valhallaUrl, valhallaImage } = yield* routingConfig;
    const valhallaRouters =
      valhallaUrl === null && valhallaImage !== null
        ? yield* ValhallaRouter.pipe(Effect.provide(ValhallaRouterLive))
        : null;
    // One service per isolate, so the leg cache serves every request of the isolate.
    const routing = makeRouteService({
      valhalla:
        valhallaUrl !== null
          ? makeValhallaClient(fetchValhallaSend(valhallaUrl, httpClient))
          : valhallaRouters !== null
            ? makeValhallaClient(
                (path, body) =>
                  valhallaRouters
                    .getByName("default", { locationHint: "weur" })
                    .send(path, body)
                    .pipe(
                      Effect.catchDefect((defect) =>
                        Effect.fail(
                          new ValhallaUnavailable({
                            message: `Valhalla router ${path} defect: ${String(defect)}`,
                          }),
                        ),
                      ),
                      runInRequestContext,
                    ),
                { timeoutMs: VALHALLA_CONTAINER_TIMEOUT_MS },
              )
            : null,
    });

    const storeOf = (userId: string) => userStores.getByName(userId);

    const accountsSqlFor = (run: RunInRuntimeContext): AccountsSql => ({
      query: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .all<Readonly<Record<string, unknown>>>()
          .pipe(
            Effect.map((result) => result.results),
            orStoreError("d1.query"),
            run,
          ),
      execute: (sql: string, params: ReadonlyArray<AccountsParam> = []) =>
        accountsDb
          .prepare(sql)
          .bind(...params)
          .run()
          .pipe(Effect.asVoid, orStoreError("d1.execute"), run),
      batch: (statements: ReadonlyArray<AccountsStatement>) =>
        accountsDb
          .batch<Readonly<Record<string, unknown>>>(
            Arr.map(statements, (statement) =>
              accountsDb.prepare(statement.sql).bind(...(statement.params ?? [])),
            ),
          )
          .pipe(Effect.map(Arr.map((result) => result.results)), orStoreError("d1.batch"), run),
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

    const purgeBackendFor = (run: RunInRuntimeContext): AccountPurgeBackend => ({
      sql: accountsSqlFor(run),
      getAccountDeletion: (userId) =>
        storeOf(userId).getAccountDeletion().pipe(orInternal("userStore.getAccountDeletion"), run),
      closeDueUserStore: (userId, nowMs) =>
        storeOf(userId).closeWhenDue(nowMs).pipe(orInternal("userStore.closeWhenDue"), run),
      purgeUserStore: (userId) =>
        storeOf(userId).purgeData().pipe(orInternal("userStore.purgeData"), run),
      listObjectKeys: (prefix) =>
        listRunObjectsUnder(prefix).pipe(Effect.map(Arr.map(({ key }) => key)), run),
      deleteObjects: (keys) =>
        runSamples.delete(Arr.fromIterable(keys)).pipe(orInternal("runSamples.delete"), run),
    });

    yield* Cloudflare.Workers.cron(ACCOUNT_PURGE_CRON, (controller) =>
      Effect.flatMap(Effect.context<RuntimeContext>(), (context) => {
        const run = provideRuntimeContext(context);
        return pruneExpiredRows(accountsSqlFor(run), controller.scheduledTime).pipe(
          Effect.catch((error) => Effect.logError("Expired rows stay for now", error)),
          Effect.andThen(runAccountPurge(purgeBackendFor(run), controller.scheduledTime)),
        );
      }).pipe(
        Effect.tap((report) => Effect.logInfo("Account purge finished", report)),
        Effect.tapError((error) => Effect.logError("Account purge failed", error)),
      ),
    );

    const mapTilesStore: MapTilesStore = {
      head: (key) =>
        mapTiles.head(key).pipe(
          Effect.map((object) => (object === null ? null : { etag: object.etag })),
          Effect.mapError(tileReadError),
          runInRequestContext,
        ),
      get: (key, range) =>
        mapTiles.get(key, range === null ? undefined : { range }).pipe(
          Effect.flatMap((object) =>
            object === null
              ? Effect.succeed(null)
              : Effect.map(object.bytes(), (bytes) => ({ bytes, etag: object.etag })),
          ),
          Effect.mapError(tileReadError),
          runInRequestContext,
        ),
    };

    const accountsSql = accountsSqlFor(runInRequestContext);
    const backend: ApiBackend = {
      ...makeStoreBackend(storeOf, runInRequestContext),
      tiles: makeTileBackend(mapTilesStore, tilesConfig),
      routePack: makeRoutePackService(mapTilesStore, tilesConfig),
      routing,
      auth: makePasskeyAuthService(accountsSql, authConfig, (work) =>
        runInRequestContext(Cloudflare.waitUntil(work)),
      ),
      accountsSql,
      mcpTokens: makeMcpTokenService(accountsSql),
      weather,
      putRunObjectCreateOnly: (key, bytes, contentType) =>
        runSamples
          .put(key, bytes, {
            onlyIf: { etagDoesNotMatch: "*" },
            httpMetadata: { contentType },
          })
          .pipe(Effect.asVoid, orInternal("runSamples.put"), runInRequestContext),
      getRunObject: (key) =>
        runSamples.get(key).pipe(
          Effect.flatMap((object) => (object === null ? Effect.succeed(null) : object.bytes())),
          orInternal("runSamples.get"),
          runInRequestContext,
        ),
      deleteRunObject: (key) =>
        runSamples.delete(key).pipe(orInternal("runSamples.delete"), runInRequestContext),
      listRunObjectSizes: (userId) =>
        listRunObjectsUnder(`${userId}/runs/`).pipe(
          Effect.map((objects) => new Map(Arr.map(objects, ({ key, size }) => [key, size]))),
          runInRequestContext,
        ),
    };

    const testBackend: UserStoreTestBackend = {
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
          runInRequestContext,
        ),
      migrate: (userId, targetVersion) =>
        storeOf(userId).migrate(targetVersion).pipe(runInRequestContext),
      snapshot: (userId, targetVersion) =>
        storeOf(userId).snapshot(targetVersion).pipe(runInRequestContext),
    };

    const liveApiRoutes = Layer.mergeAll(
      makeApiRoutes(backend),
      mcpRoutes(backend),
      tileRoutes(backend.tiles),
    );
    const routes = enableTestHooks
      ? Layer.mergeAll(
          liveApiRoutes,
          userStoreTestRoutes(testBackend),
          accountPurgeTestRoute((nowMs) =>
            runAccountPurge(purgeBackendFor(runInRequestContext), nowMs),
          ),
        )
      : liveApiRoutes;

    // Build the HTTP router once per isolate; each fetch provides its own request context.
    const httpHandler = yield* routes.pipe(
      Layer.provide([HttpPlatform.layer, Etag.layer]),
      HttpRouter.toHttpEffect,
      Effect.provideService(HttpRouter.RouterConfig, API_ROUTER_CONFIG),
    );

    return {
      fetch: Effect.flatMap(Effect.context<RuntimeContext>(), (context) =>
        httpHandler.pipe(
          Effect.provideService(CurrentRequestContext, context),
          Effect.map((response) => withStreamRequestContext(response, context)),
        ),
      ),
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

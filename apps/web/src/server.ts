import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Command from "alchemy/Command";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { handleWebRequest } from "./app/webRoutes.ts";

/**
 * The origin of the requests to the API Worker. A service binding ignores
 * the host, but a request needs an absolute URL.
 */
const API_ORIGIN = "http://api.internal";

/**
 * Resolved relative to this module so local dev and isolated stack-lane
 * working directories always build the web package from `apps/web`.
 */
const WEB_ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname);

/**
 * The port of the web Worker under `alchemy dev`. A passkey is bound to an
 * origin with its port, so `WEBAUTHN_ORIGIN` in `.env.schema` names it too.
 * When the port is busy, Alchemy takes the next free one.
 */
const LOCAL_WEB_PORT = 1338;

/**
 * The client bundle. Alchemy runs the build when a hashed input changes:
 * the web sources, the Vite config, a workspace package that the client
 * imports, or the lockfile.
 */
const clientBundle = Command.Build("WebClient", {
  command: "pnpm run build",
  cwd: WEB_ROOT,
  outdir: "dist/client",
  memo: {
    include: [
      "src/**",
      "vite.config.ts",
      "package.json",
      "../../packages/contract/src/**",
      "../../packages/ingest/src/**",
      "../../packages/models/src/**",
      "../../packages/tokens/src/**",
      "../../packages/ui/src/**",
      "../../packages/workouts/src/**",
    ],
    lockfile: true,
  },
});

/**
 * The web Worker. It renders the Effect UI pages on the server, serves the
 * client bundle as a static asset, and calls the API Worker through a
 * service binding. Alchemy loads the Worker from the default export of this
 * module.
 */
export default class Web extends Cloudflare.Worker<Web>()(
  "Web",
  Effect.gen(function* () {
    const client = yield* clientBundle;
    const stage = yield* Alchemy.Stage;
    return {
      main: import.meta.url,
      assets: { directory: client.outdir, hash: client.hash.output },
      dev: { port: LOCAL_WEB_PORT },
      ...(stage === "prod" ? { domain: "leveret.run" } : {}),
    };
  }),
  Effect.gen(function* () {
    const appleTeamId = yield* Config.String("APPLE_TEAM_ID").pipe(Config.withDefault(""));
    const fetchFrom = yield* Cloudflare.Workers.Fetch;
    // At runtime, `Worker.ref("Api")` resolves the service binding without bundling `Api`.
    const api = yield* globalThis.__ALCHEMY_RUNTIME__
      ? Cloudflare.Worker.ref("Api")
      : Effect.flatMap(
          Effect.promise(() => import("@leveret/api")),
          (mod) => mod.default,
        );
    const send = yield* fetchFrom(api);
    /** The API client of one request. The binding reads the environment of that request. */
    const apiClient = (context: Context.Context<RuntimeContext>): HttpClient.HttpClient =>
      HttpClient.make((request) =>
        send(request).pipe(
          Effect.mapError((reason) => new HttpClientError.HttpClientError({ reason })),
          Effect.provideContext(context),
        ),
      ).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl(API_ORIGIN)));
    return {
      fetch: Effect.flatMap(Effect.context<RuntimeContext>(), (context) =>
        handleWebRequest(apiClient(context), appleTeamId),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.FetchBinding)),
) {}

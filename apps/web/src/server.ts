import * as Cloudflare from "@alchemy.run/cloudflare";
import Api from "@leveret/api";
import * as Command from "alchemy/Command";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { webRoutes } from "./app/webRoutes.ts";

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
 * The client bundle. Alchemy runs the build when a hashed input changes:
 * the web sources, the Vite config, the contract, or the lockfile.
 */
const clientBundle = Command.Build("WebClient", {
  command: "pnpm run build",
  cwd: WEB_ROOT,
  outdir: "dist/client",
  memo: {
    include: ["src/**", "vite.config.ts", "package.json", "../../packages/contract/src/**"],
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
  Effect.map(clientBundle, (client) => ({
    main: import.meta.url,
    assets: { directory: client.outdir, hash: client.hash.output },
  })),
  Effect.gen(function* () {
    const fetchFrom = yield* Cloudflare.Workers.Fetch;
    // At runtime, `Worker.ref(Api)` resolves the service binding without executing `Api`'s init.
    const api = yield* globalThis.__ALCHEMY_RUNTIME__ ? Cloudflare.Worker.ref(Api) : Api;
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
        webRoutes.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, apiClient(context))),
          HttpRouter.toHttpEffect,
          Effect.flatten,
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.FetchBinding)),
) {}

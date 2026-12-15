import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { apiProxy } from "./apiProxy.ts";
import { pages } from "./pages.ts";

/**
 * The routes of the web Worker: the API proxy under `/api` and the pages on
 * every other path. The router prefers the more specific `/api/*` route.
 */
export const webRoutes: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  Layer.mergeAll(apiProxy, pages);

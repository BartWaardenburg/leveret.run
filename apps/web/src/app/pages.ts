import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpRouter from "effect/http/HttpRouter";
import type * as Layer from "effect/Layer";
import { HtmlServer } from "effect/ui/html";
import { layerHttp } from "effect/ui/html/HtmlServerHttp";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

/**
 * The URL of the client bundle. `vite.config.ts` writes the bundle under
 * this name, and the web Worker serves it as a static asset.
 */
export const CLIENT_SCRIPT = "/client.js";

/**
 * The HTML document around a rendered page. The `state` script carries the
 * Models and query results that the client adopts when it hydrates.
 */
const pageDocument = (page: HtmlServer.Rendered<unknown>): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="${CLIENT_SCRIPT}"></script>
  </body>
</html>`;

/**
 * The pages of the web application, rendered on the server. One render may
 * take 300 ms. A query that misses it renders its loading state.
 */
export const pages: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  layerHttp(App, { routes: AppRoute, budget: "300 millis", document: pageDocument });

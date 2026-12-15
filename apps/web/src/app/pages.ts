import { cssText } from "@leveret/tokens/render";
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

/** The stylesheet of the Reed Rhythm fonts: Source Serif 4 and Figtree. */
const FONTS_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600&display=swap";

/**
 * The Reed Rhythm tokens as CSS custom properties, and the base rules of
 * the page: the paper ground, the ink text, Figtree, and tabular figures.
 */
const PAGE_STYLE = `${cssText()}
html, body { margin: 0; background: var(--color-paper); color: var(--color-ink); }
body { font-family: var(--font-sans); font-size: var(--text-md); line-height: 1.45; font-variant-numeric: var(--font-numeric); }
a { color: var(--color-deep-olive); }
button:disabled { opacity: 0.6; cursor: default; }
:focus-visible { outline: 2px solid var(--color-deep-heather); outline-offset: 2px; }`;

/**
 * The HTML document around a rendered page. The `state` script carries the
 * Models and query results that the client adopts when it hydrates.
 */
const pageDocument = (page: HtmlServer.Rendered<unknown>): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${FONTS_STYLESHEET}"><style>${PAGE_STYLE}</style>${page.head}</head>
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

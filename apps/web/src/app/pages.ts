import { cssText } from "@leveret/tokens/render";
import { reedRhythmStyle } from "@leveret/ui/styles";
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
  "https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600&family=Source+Serif+4:opsz,wght@8..60,600;8..60,700&display=swap";

/**
 * The favicon: `design/logo-final/favicon.svg`. It switches to light strokes
 * when the browser chrome is dark.
 */
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><style>svg{--a:#37422A;--b:#6E7A4C}@media(prefers-color-scheme:dark){svg{--a:#F7EFE2;--b:#B9B8A0}}</style><path d="M23.55 25.4A7.55 7.55 0 0 0 8.45 25.4" stroke="var(--a)" stroke-width="5.24"/><path d="M29.08 25.4A13.08 13.08 0 0 0 24.41 15.38" stroke="var(--b)" stroke-width="4.61"/><path d="M24.41 15.38L16.7 8.91" stroke="var(--b)" stroke-width="4.61" stroke-linecap="round"/></svg>';

/** The favicon as a data URL, so the page needs no extra request for it. */
const FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

/** The Reed Rhythm tokens as CSS custom properties, and the base stylesheet. */
const PAGE_STYLE = `${cssText()}${reedRhythmStyle}`;

/**
 * The HTML document around a rendered page. The `state` script carries the
 * Models and query results that the client adopts when it hydrates.
 */
const pageDocument = (page: HtmlServer.Rendered<unknown>): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#F7EFE2"><link rel="icon" type="image/svg+xml" href="${FAVICON_HREF}"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${FONTS_STYLESHEET}"><style>${PAGE_STYLE}</style>${page.head}</head>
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

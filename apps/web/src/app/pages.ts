import { cssText } from "@leveret/tokens/render";
import { reedRhythmStyle } from "@leveret/ui/styles";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { HtmlServer } from "effect/ui/html";
import { layerHttp } from "effect/ui/html/HtmlServerHttp";
import { alertStyle } from "./alertView.ts";
import { App } from "./App.ts";
import { mapCanvasStyle } from "./map/mapCss.ts";
import { fitnessStyle } from "./pages/fitness/styles.ts";
import { cpUpdateStyle } from "./pages/plan/cpUpdateStyle.ts";
import { homeStyle } from "./pages/home/homeStyle.ts";
import { goalStyle } from "./pages/plan/goalStyle.ts";
import { planStyle } from "./pages/plan/planStyle.ts";
import { raceStyle } from "./pages/plan/raceStyle.ts";
import { todayStyle } from "./pages/plan/todayStyle.ts";
import { weekStyle } from "./pages/plan/weekStyle.ts";
import { builderStyle } from "./pages/prepare/builderStyle.ts";
import { reviewStyle } from "./pages/review/reviewStyle.ts";
import { AppRoute } from "./routes.ts";
import { setupStyle } from "./setupStyle.ts";

/**
 * The URL of the client bundle. `vite.config.ts` writes the bundle under
 * this name, and the web Worker serves it as a static asset.
 */
export const CLIENT_SCRIPT = "/client.js";

/** The stylesheet of the Reed Rhythm fonts: Source Serif 4 and Figtree. */
const FONTS_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700;800&family=Source+Serif+4:opsz,wght@8..60,600&display=swap";

/**
 * The favicon: `design/logo-final/favicon.svg`. It switches to light
 * tracks when the browser chrome is dark.
 */
const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><style>svg{--a:#37422A;--b:#56633F;--c:#6E7A4C}@media(prefers-color-scheme:dark){svg{--a:#FCF7EE;--b:#DCE8B8;--c:#B6D47A}}</style><path d="M9 16A4 4 0 0 0 1 16L4 16A1 1 0 0 1 6 16Z" fill="var(--a)"/><path d="M12.5 16A7.5 7.5 0 0 0 8.05 9.15L1.41 6.19A1 1 0 0 0 0.59 8.02L7.24 10.98A5.5 5.5 0 0 1 10.5 16Z" fill="var(--b)"/><path d="M16 16A11 11 0 0 0 13.43 8.93L6.23 0.36A1 1 0 0 0 4.7 1.64L11.89 10.21A9 9 0 0 1 14 16Z" fill="var(--c)"/></svg>';

/** The favicon as a data URL, so the page needs no extra request for it. */
const FAVICON_HREF = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`;

/** The Reed Rhythm tokens as CSS custom properties, the base stylesheet, and the page styles. */
const PAGE_STYLE = `${cssText()}${reedRhythmStyle}${fitnessStyle}${cpUpdateStyle}${weekStyle}${planStyle}${todayStyle}${goalStyle}${raceStyle}${reviewStyle}${setupStyle}${alertStyle}${mapCanvasStyle}${builderStyle}${homeStyle}`;

/**
 * The HTML document around a rendered page. The `state` script carries the
 * Models and query results that the client adopts when it hydrates.
 */
const pageDocument = (page: HtmlServer.Rendered<unknown>): string => `<!doctype html>
<html ${page.htmlAttributes}>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#FAFAF8"><link rel="icon" type="image/svg+xml" href="${FAVICON_HREF}"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${FONTS_STYLESHEET}"><style>${PAGE_STYLE}</style>${page.head}</head>
  <body ${page.bodyAttributes}>
    <div id="app">${page.html}</div>
    <script type="application/json" id="state">${HtmlServer.serializeState(page.state)}</script>
    <script type="module" src="${CLIENT_SCRIPT}"></script>
  </body>
</html>`;

/**
 * The time that one server render may take. A query that misses it renders
 * its loading state. A test gives a longer time, so a busy machine does not
 * change the page that the test reads.
 */
export const RenderBudget = Context.Reference<Duration.Input>("@leveret/web/RenderBudget", {
  defaultValue: () => "300 millis",
});

/**
 * The pages of the web application, rendered on the server. One render may
 * take `RenderBudget`. A query that misses it renders its loading state. The
 * Atom registry holds state of one user, so `handleWebRequest` builds this
 * Layer again for each request.
 */
export const pages: Layer.Layer<never, never, HttpRouter.HttpRouter | HttpClient.HttpClient> =
  Layer.unwrap(
    Effect.map(RenderBudget, (budget) =>
      layerHttp(App, { routes: AppRoute, budget, document: pageDocument }).pipe(
        Layer.provide(AtomRegistry.layer),
      ),
    ),
  );

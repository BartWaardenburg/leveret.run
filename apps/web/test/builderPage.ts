/** The route builder in the App, with one saved route, a library that keeps it, and a router. */
import { layer } from "@effect/vitest";
import type { SavedRoute } from "@leveret/contract/Routes";
import type { RouteCoordinate } from "@leveret/contract/Routing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { type Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, tilesAnswer } from "./apiFake.ts";
import { type LibraryServer, libraryServer } from "./libraryFake.ts";
import { A, C, drawnRoute, routedAnswer, type RouterFake, routerFake } from "./routeFake.ts";

export const button = (name: string): Locator.Locator => HtmlLocator.role("button", { name });
export const alert = HtmlLocator.role("alert");
export const status = HtmlLocator.role("status");
export const routeName = HtmlLocator.label("Route name");

/** The route as another device left it, with another line. */
export const theirs: SavedRoute = {
  ...drawnRoute,
  name: "Theirs",
  controlPoints: [A, C],
  polyline: routedAnswer([A, C]).polyline,
  watchPolyline: routedAnswer([A, C]).watchPolyline,
  changeSeq: 9,
};

/** The runner comes back to the page after a while, so it reads its lists again. */
export const comeBack = Effect.gen(function* () {
  yield* TestClock.adjust("2 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
  yield* TestHost.settle;
});

/** Lets the 250 ms wait of the builder pass, and the answers arrive. */
export const passWait = Effect.andThen(TestClock.adjust("300 millis"), TestHost.settle);

const open = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* TestHost.settle;
  return play;
});

type Play = Effect.Success<typeof open>;

export interface Page {
  readonly play: Play;
  readonly server: LibraryServer;
  readonly router: RouterFake;
  readonly api: ApiFake;
}

export const EDIT = AppRoute.RouteEditor.href({ params: { routeId: drawnRoute.id } });
export const NEW = AppRoute.RouteBuilder.href();

/** A test on the builder at `url`, with map tiles, a router, and the saved routes. */
export const builderTest = <E>(
  name: string,
  url: string,
  test: (page: Page) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  routes: ReadonlyArray<SavedRoute> = [drawnRoute],
): void => {
  const server = libraryServer();
  server.routes = routes;
  const router = routerFake();
  const api = apiRoutes({
    ...server.answers,
    "/map/manifest": tilesAnswer,
    "GET /routes/router": { status: 200, body: { version: 1, configured: true, state: "ready" } },
    "POST /routes/snap": router.answer,
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        yield* test({ play: yield* open, server, router, api });
      }),
    );
  });
};

/** Saves the route, and waits until the library names it. */
export const saveAs = ({ play }: Page, name: string): ReturnType<Play["click"]> =>
  Effect.gen(function* () {
    yield* play.click(button("Save route"));
    yield* play.expect(status).toHaveText(`Route saved: ${name}`);
  });

/** A click on the live map. */
export const clickMap = (play: Play, { lat, lon }: RouteCoordinate): ReturnType<Play["mounted"]> =>
  play.mounted(LeveretMapMount, { type: "clicked", lon, lat });

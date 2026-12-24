/** The route builder while the answer for an earlier draft is on its way or still on the map. */
import { describe, expect, layer } from "@effect/vitest";
import type { RouteCoordinate } from "@leveret/contract/Routing";
import { SnapRouteRequest } from "@leveret/contract/Routing";
import { decodePolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { MapData } from "../src/app/map/mapData.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, sent, tilesAnswer } from "./apiFake.ts";
import { type LibraryServer, libraryServer } from "./libraryFake.ts";
import { A, B, C, drawnRoute, routedAnswer, type RouterFake, routerFake } from "./routeFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const alert = HtmlLocator.role("alert");
const status = HtmlLocator.role("status");
const routeName = HtmlLocator.label("Route name");
const MAP = HtmlLocator.role("application", { name: "Route map" });

/** Lets the 250 ms wait of the builder pass, and the answers arrive. */
const passWait = Effect.andThen(TestClock.adjust("300 millis"), TestHost.settle);

const open = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* TestHost.settle;
  return play;
});

type Play = Effect.Success<typeof open>;

interface Page {
  readonly play: Play;
  readonly server: LibraryServer;
  readonly router: RouterFake;
  readonly api: ApiFake;
}

const EDIT = AppRoute.RouteEditor.href({ params: { routeId: drawnRoute.id } });
const NEW = AppRoute.RouteBuilder.href();

/** A test on the builder at `url`, with map tiles, one saved route, and a router. */
const builderTest = <E>(
  name: string,
  url: string,
  test: (page: Page) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = libraryServer();
  server.routes = [drawnRoute];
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

/** A click on the live map. */
const clickMap = (play: Play, { lat, lon }: RouteCoordinate) =>
  play.mounted(LeveretMapMount, { type: "clicked", lon, lat });

/** A place on the straight way from one point to another. */
const between = (from: RouteCoordinate, to: RouteCoordinate, share: number): RouteCoordinate => ({
  lat: Math.round((from.lat + (to.lat - from.lat) * share) * 1e6) / 1e6,
  lon: Math.round((from.lon + (to.lon - from.lon) * share) * 1e6) / 1e6,
});

/** The waypoints of the last request to the router. */
const lastWaypoints = (api: ApiFake) =>
  Effect.gen(function* () {
    const requests = Arr.filter(sent(api, "POST"), ({ url }) => Str.endsWith("/routes/snap")(url));
    const body = Option.match(Arr.last(requests), {
      onNone: () => "",
      onSome: (last) => last.body,
    });
    const { waypoints } = yield* Schema.decodeEffect(Schema.fromJsonString(SnapRouteRequest))(body);
    return waypoints;
  });

const MapArgs = Schema.Struct({
  data: MapData,
  panSeq: Schema.Int,
  panX: Schema.Finite,
  panY: Schema.Finite,
});

/** What the live map got from the page. */
const mapArgs = Effect.gen(function* () {
  const { host } = yield* TestHost.TestHost;
  const maps = Arr.filter(host.mounts(), ({ mount }) => mount.name === "LeveretMap");
  return yield* Effect.forEach(maps, ({ mount }) =>
    Schema.decodeUnknownEffect(MapArgs)(mount.args),
  );
});

/** The lines of one role on the live map. */
const linesOf = (wanted: "line" | "selected") =>
  Effect.gen(function* () {
    const lines = Arr.flatMap(yield* mapArgs, ({ data }) => data.lines);
    return Arr.map(
      Arr.filter(lines, ({ role }) => role === wanted),
      ({ coordinates }) => coordinates,
    );
  });

/** The lines of the selected section on the live map. */
const selectedSections = linesOf("selected");

/** The line of the route on the live map, or an empty list without one. */
const routeLine = linesOf("line");

/** The line of a polyline, as `routeLine` gives it. */
const lineOf = ({ polyline }: { readonly polyline: string }) => [
  Arr.map(decodePolyline(polyline), ({ lat, lon }) => [lon, lat]),
];

/** Another device changes the route, a save conflicts, and the runner loads the changed route. */
const loadTheirs = ({ play, server }: Page) =>
  Effect.gen(function* () {
    server.routes = [{ ...drawnRoute, name: "Theirs", changeSeq: 9 }];
    yield* play.type(routeName, "Mine");
    yield* play.click(button("Save route"));
    yield* play.expect(alert).toHaveText("Changed elsewhere");
    yield* play.click(button("Load saved route"));
    yield* play.expect(routeName).toHaveValue("Theirs");
  });

describe("the line on the map", () => {
  builderTest("takes a click into a leg that the last answer added", EDIT, ({ play, api }) =>
    Effect.gen(function* () {
      const end = { lat: 52.37, lon: 4.868 };
      yield* clickMap(play, end);
      yield* passWait;
      yield* clickMap(play, { lat: 52.368, lon: 4.868 });
      yield* passWait;
      expect(yield* lastWaypoints(api)).toStrictEqual([A, B, C, { lat: 52.368, lon: 4.868 }, end]);
    }),
  );

  // The way there and the way back are on one road, so the rounding of the
  // positions decides which of the two a click hits.
  builderTest("takes a click on the road of an Out & back route", NEW, ({ play, api }) =>
    Effect.gen(function* () {
      const places = Arr.map([0.12, 0.23, 0.34, 0.45, 0.56, 0.67, 0.78, 0.89], (share) =>
        between(A, B, share),
      );
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* play.click(button("Out & back"));
      yield* passWait;
      for (const place of places) {
        yield* clickMap(play, place);
        yield* passWait;
      }
      expect(yield* lastWaypoints(api)).toStrictEqual([A, ...places, B, ...Arr.reverse(places), A]);
    }),
  );
});

describe("the line of an earlier draft on the map", () => {
  builderTest("takes a click into the leg that it hits", EDIT, ({ play, router, api }) =>
    Effect.gen(function* () {
      router.delays = [5000];
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* play.expect(status).toHaveText("Updating route");
      // The point halfway B and the line point after it is on the leg from B to C.
      yield* clickMap(play, between(B, { lat: 52.364, lon: 4.8705 }, 0.5));
      yield* passWait;
      const added = { lat: 52.363, lon: 4.87025 };
      expect(yield* lastWaypoints(api)).toStrictEqual([C, added, B, A]);
    }),
  );

  builderTest("gives each waypoint the distance of its own legs", NEW, ({ play, router }) =>
    Effect.gen(function* () {
      yield* clickMap(play, { lat: 52.358, lon: 4.868 });
      yield* clickMap(play, { lat: 52.36, lon: 4.868 });
      yield* clickMap(play, { lat: 52.366, lon: 4.868 });
      yield* passWait;
      yield* play.expect(HtmlLocator.role("listitem", { name: "Waypoint 2, 0.33 km" })).toExist();
      router.delays = [5000];
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* play.expect(status).toHaveText("Updating route");
      yield* play.expect(HtmlLocator.role("listitem", { name: "Waypoint 2, 1.00 km" })).toExist();
      yield* play.expect(HtmlLocator.role("listitem", { name: "Waypoint 3, 1.33 km" })).toExist();
    }),
  );
});

describe("the end of the line of an earlier draft", () => {
  builderTest("comes with an undo to the saved route", EDIT, ({ play }) =>
    Effect.gen(function* () {
      yield* play.click(button("Reverse"));
      yield* passWait;
      expect(yield* routeLine).toStrictEqual(lineOf(routedAnswer([C, B, A])));
      yield* play.click(button("Undo"));
      expect(yield* routeLine).toStrictEqual(lineOf(drawnRoute));
    }),
  );

  builderTest("comes with a draft of one waypoint", NEW, ({ play }) =>
    Effect.gen(function* () {
      yield* clickMap(play, A);
      yield* clickMap(play, B);
      yield* passWait;
      expect(yield* routeLine).toStrictEqual(lineOf(routedAnswer([A, B])));
      yield* play.click(button("Remove waypoint 2"));
      expect(yield* routeLine).toStrictEqual([]);
    }),
  );

  builderTest("comes with a request that fails", EDIT, ({ play, router }) =>
    Effect.gen(function* () {
      router.fails = true;
      yield* play.click(button("Reverse"));
      expect(yield* routeLine).toStrictEqual(lineOf(drawnRoute));
      yield* passWait;
      yield* play.expect(button("Retry")).toExist();
      expect(yield* routeLine).toStrictEqual([]);
    }),
  );

  builderTest("comes with Back, which ends the request", EDIT, ({ play, router }) =>
    Effect.gen(function* () {
      router.delays = [5000];
      yield* play.click(button("Reverse"));
      yield* passWait;
      const pages = yield* Router.Router;
      yield* pages.navigate(AppRoute.Fitness.href());
      yield* play.click(button("Leave"));
      yield* pages.back;
      yield* TestHost.settle;
      yield* play.expect(button("Select waypoint 1")).toExist();
      yield* play.expect(button("Retry")).toExist();
      expect(yield* routeLine).toStrictEqual([]);
    }),
  );

  // The runner reverses the route during the save, and the answer for that draft comes first.
  builderTest("does not come with a save of an earlier line", EDIT, ({ play, server, api }) =>
    Effect.gen(function* () {
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.writeDelay = 1000;
      yield* play.click(button("Save route"));
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* TestClock.adjust("1 second");
      yield* play.click(button("Stay"));
      expect(yield* routeLine).toStrictEqual(lineOf(routedAnswer([B, A])));
      yield* play.click(button("Undo"));
      expect(yield* routeLine).toStrictEqual(lineOf(routedAnswer([A, B])));
      const requests = api.requests.length;
      yield* passWait;
      expect(api.requests).toHaveLength(requests);
    }),
  );
});

describe("the selected section on the map", () => {
  builderTest("stays next to its waypoint until the new line", EDIT, ({ play, router }) =>
    Effect.gen(function* () {
      yield* play.click(button("Select waypoint 1"));
      const [section] = yield* selectedSections;
      expect(section?.[0]).toStrictEqual([A.lon, A.lat]);
      expect(section?.at(-1)).toStrictEqual([B.lon, B.lat]);
      router.delays = [5000];
      yield* play.click(button("Reverse"));
      yield* passWait;
      yield* play.expect(status).toHaveText("Updating route");
      expect(yield* selectedSections).toStrictEqual([section]);
    }),
  );
});

describe("the builder after Load saved route", () => {
  builderTest("drops the answer for a draft from before it", EDIT, ({ play, server, router }) =>
    Effect.gen(function* () {
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      server.routes = [{ ...drawnRoute, name: "Theirs", changeSeq: 9 }];
      server.writeDelay = 1000;
      yield* play.click(button("Save route"));
      // This answer arrives after the conflict and after two edits of the loaded route.
      router.delays = [900];
      yield* play.click(button("Reverse"));
      yield* TestClock.adjust("1 second");
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      yield* play.click(button("Load saved route"));
      yield* play.click(button("Remove waypoint 1"));
      yield* play.click(button("Paved"));
      yield* TestClock.adjust("2 seconds");
      yield* TestHost.settle;
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("1 second");
      yield* play.expect(status).toHaveText("Route saved: Theirs");
      const [saved] = server.routes;
      expect(saved?.controlPoints).toStrictEqual([B, C]);
      expect(saved?.polyline).toBe(routedAnswer([B, C]).polyline);
    }),
  );

  builderTest("keeps the sketch map in use when the live map failed", EDIT, (page) =>
    Effect.gen(function* () {
      const { play } = page;
      const zoom = button("Zoom in");
      yield* play.mounted(LeveretMapMount, { type: "failed", reason: "No map tile loaded." });
      yield* play.expect(HtmlLocator.role("note")).toHaveText("Map unavailable");
      yield* play.expect(zoom).toExist();
      yield* loadTheirs(page);
      yield* play.expect(HtmlLocator.role("note")).toHaveText("Map unavailable");
      yield* play.expect(zoom).toExist();
    }),
  );

  builderTest("adds a waypoint at the centre of the live map", EDIT, (page) =>
    Effect.gen(function* () {
      const { play, api } = page;
      yield* play.mounted(LeveretMapMount, { type: "ready" });
      yield* play.mounted(LeveretMapMount, {
        type: "moved",
        metresPerPixel: 2,
        center: { lon: 4.9, lat: 52.37 },
      });
      yield* play.keydown(MAP, "ArrowRight");
      yield* loadTheirs(page);
      const [map] = yield* mapArgs;
      expect(map).toMatchObject({ panSeq: 1, panX: 100, panY: 0 });
      yield* play.keydown(MAP, "Enter");
      yield* passWait;
      expect(yield* lastWaypoints(api)).toStrictEqual([A, B, C, { lat: 52.37, lon: 4.9 }]);
    }),
  );
});

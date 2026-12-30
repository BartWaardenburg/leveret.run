import { describe, expect, layer } from "@effect/vitest";
import { CreateRouteRequest } from "@leveret/contract/Routes";
import type { SnapRouteResponse } from "@leveret/contract/Routing";
import { encodePolyline, haversineM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { gpxFromRoute } from "../src/app/gpx.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { SketchLineDrag } from "../src/app/map/SketchMap.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  gpsRoutes,
  prepareRoutes,
  sampleRoute,
  sent,
  tilesAnswer,
} from "./apiFake.ts";
import { type dragSlots, mouse } from "./chartInput.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** A snapped line of 1 km north from the Vondelpark. */
const LINE = [
  { lat: 52.358, lon: 4.868 },
  { lat: 52.3625, lon: 4.868 },
  { lat: 52.367, lon: 4.868 },
];

/** A place for a waypoint that a request does not hold. */
const NOWHERE = { lat: 0, lon: 0 };

/** The answer of a router that snapped the whole line. */
const snapped: SnapRouteResponse = {
  version: 1,
  routingSource: "valhalla",
  fallbackReason: null,
  waypoints: [LINE[0] ?? { lat: 0, lon: 0 }, LINE[2] ?? { lat: 0, lon: 0 }],
  polyline: encodePolyline(LINE),
  watchPolyline: encodePolyline(LINE),
  legs: [{ distanceM: 1000.8, startIndex: 0, endIndex: 2, snapped: true }],
  distanceM: 1000.8,
  elevationGainM: 12,
  elevationLossM: 4,
  elevation: { source: "terrain", distanceM: [0, 500, 1000.8], elevationM: [2, 14, 10] },
};

/** The answer of the API while the router does not answer: straight legs. */
const direct: SnapRouteResponse = {
  ...snapped,
  routingSource: "direct",
  fallbackReason: "unavailable",
  legs: [{ distanceM: 1000.8, startIndex: 0, endIndex: 2, snapped: false }],
  elevation: { ...snapped.elevation, source: "synthetic" },
};

/** The router state of a configured router. */
const ready = { status: 200, body: { version: 1, configured: true, state: "ready" } };

/** Lets the 250 ms wait of the builder pass, and the answers arrive. */
const passWait = Effect.andThen(TestClock.adjust("300 millis"), TestHost.settle);

/** The map host, the keyboard path to add a waypoint at the centre. */
const MAP = HtmlLocator.role("application", { name: "Route map" });

const SnapBody = Schema.Struct({
  waypoints: Schema.Array(Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite })),
  preference: Schema.String,
  snapToPaths: Schema.Boolean,
});

/** The decoded bodies of the snap requests after `before`. */
const snapBodies = (api: ReturnType<typeof apiRoutes>, before: number) =>
  Effect.gen(function* () {
    const snaps = Arr.filter(Arr.drop(sent(api, "POST"), before), (request) =>
      Str.endsWith("/routes/snap")(request.url),
    );
    const bodies = yield* bodiesOf(snaps);
    return yield* Effect.forEach(bodies, (body) => Schema.decodeUnknownEffect(SnapBody)(body));
  });

describe("the route builder", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    // Without a route or a run the first centre is the default place.
    "/routes": { status: 200, body: { version: 1, routes: [] } },
    "GET /routes/router": ready,
    "POST /routes/snap": { status: 200, body: snapped },
    "POST /routes": { status: 200, body: { version: 1, route: sampleRoute } },
  });

  layer(appTest("/prepare/routes/new", api.layer), { buildPerTest: true })("builder", (it) => {
    it.effect("sends one snap request 250 ms after the last change and shows the answer", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* TestClock.adjust("100 millis");
        yield* play.keydown(MAP, "Enter");
        expect(yield* snapBodies(api, before)).toStrictEqual([]);
        yield* passWait;
        const bodies = yield* snapBodies(api, before);
        expect(bodies).toHaveLength(1);
        expect(bodies[0]?.waypoints).toHaveLength(3);
        expect(bodies[0]?.snapToPaths).toBe(true);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route 1.00 km, +12 m climb");
        const header = HtmlLocator.role("region", { name: "Route draft" });
        yield* play.expect(Locator.inside(header, Locator.text("100%"))).toExist();
        yield* play.expect(Locator.inside(header, Locator.text("3"))).toExist();
        yield* play.expect(Locator.text("+12 m climb, -4 m descent")).toExist();
        yield* play.expect(Locator.text("Route service unavailable.")).toBeAbsent();
      }),
    );

    it.effect("marks the toggles as pressed and undoes a change", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const snap = HtmlLocator.role("button", { name: "Snap to paths" });
        const back = HtmlLocator.role("button", { name: "Out and back" });
        yield* play.expect(snap).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(back).toHaveAttribute("aria-pressed", "false");
        yield* play.click(snap);
        yield* play.click(back);
        yield* play.expect(snap).toHaveAttribute("aria-pressed", "false");
        yield* play.expect(back).toHaveAttribute("aria-pressed", "true");
        yield* play.click(HtmlLocator.role("button", { name: "Undo" }));
        yield* play.expect(back).toHaveAttribute("aria-pressed", "false");
        yield* play.click(HtmlLocator.role("button", { name: "Redo" }));
        yield* play.expect(back).toHaveAttribute("aria-pressed", "true");
        yield* play.press("z", { meta: true });
        yield* play.expect(back).toHaveAttribute("aria-pressed", "false");
        yield* play.press("z", { meta: true, shift: true });
        yield* play.expect(back).toHaveAttribute("aria-pressed", "true");
      }),
    );

    it.effect("nudges, moves and removes a waypoint from the list", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        const nudge = HtmlLocator.role("button", { name: "Nudge waypoint 2" });
        yield* play.click(nudge);
        yield* play.expect(nudge).toHaveAttribute("aria-pressed", "true");
        yield* play.keydown(nudge, "ArrowUp", { shift: true });
        yield* play.keydown(nudge, "Escape");
        yield* play.expect(nudge).toHaveAttribute("aria-pressed", "false");
        yield* play.click(HtmlLocator.role("button", { name: "Move waypoint 2 earlier" }));
        yield* passWait;
        const [body] = yield* snapBodies(api, before);
        const [first, second] = body?.waypoints ?? [];
        expect((first?.lat ?? 0) - (second?.lat ?? 0)).toBeCloseTo(100 / 111_195, 6);
        yield* play.click(HtmlLocator.role("button", { name: "Remove waypoint 1" }));
        yield* play.expect(HtmlLocator.role("button", { name: "Remove waypoint 2" })).toBeAbsent();
        yield* play.expect(HtmlLocator.role("button", { name: "Remove waypoint 1" })).toExist();
      }),
    );

    it.effect("keeps the focus in the list after each removed waypoint, then on the map", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const remove = (number: number) =>
          HtmlLocator.role("button", { name: `Remove waypoint ${number}` });
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* play.click(remove(2));
        yield* play.expect(remove(2)).toBeFocused();
        yield* play.click(remove(2));
        yield* play.expect(remove(1)).toBeFocused();
        yield* play.click(remove(1));
        yield* play.expect(MAP).toBeFocused();
      }),
    );

    it.effect("saves the drawn route with its control points and returns to the library", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        yield* play.type(HtmlLocator.label("Route name"), "Canal & back");
        yield* play.click(HtmlLocator.role("button", { name: "Save route" }));
        const saves = Arr.filter(Arr.drop(sent(api, "POST"), before), (request) =>
          Str.endsWith("/routes")(request.url),
        );
        const [body] = yield* bodiesOf(saves);
        expect(body).toMatchObject({
          name: "Canal & back",
          distanceM: 1001,
          elevationGainM: 12,
          shape: "point_to_point",
          polyline: snapped.polyline,
          watchPolyline: snapped.watchPolyline,
          preference: "pedestrian",
          controlPoints: [
            { lat: 52.358, lon: 4.868 },
            { lat: 52.358, lon: 4.868 },
          ],
        });
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route saved: River loop");
        yield* play.expect(HtmlLocator.role("tab", { name: "Routes" })).toExist();
        // A reload opens this URL again, without the message.
        const router = yield* Router.Router;
        expect(router.location().url).toBe("/prepare");
      }),
    );

    it.effect("opens the GPX export and returns the focus to the opener", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const exportButton = HtmlLocator.role("button", { name: "Export GPX" });
        yield* play.expect(exportButton).toHaveAttribute("disabled", "");
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        yield* play.click(exportButton);
        const dialog = HtmlLocator.role("dialog", { name: "Export GPX" });
        yield* play
          .expect(Locator.inside(dialog, Locator.text("Track (trk), route (rte), elevation")))
          .toExist();
        yield* play.expect(Locator.inside(dialog, Locator.text("canal-back.gpx"))).toBeAbsent();
        yield* play.expect(Locator.inside(dialog, Locator.text("new-route.gpx"))).toExist();
        yield* play.click(Locator.inside(dialog, HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(dialog).toBeAbsent();
        yield* play.expect(exportButton).toBeFocused();
      }),
    );
  });
});

describe("the route builder with waypoints on one point", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /routes/router": ready,
    "POST /routes/snap": {
      status: 200,
      body: {
        ...snapped,
        legs: [{ distanceM: 0, startIndex: 0, endIndex: 1, snapped: true }],
        polyline: encodePolyline([LINE[0] ?? { lat: 0, lon: 0 }, LINE[0] ?? { lat: 0, lon: 0 }]),
        distanceM: 0,
        elevationGainM: 0,
        elevationLossM: 0,
        elevation: { source: "terrain", distanceM: [0, 0], elevationM: [2, 2] },
      } satisfies SnapRouteResponse,
    },
    "POST /routes": { status: 200, body: { version: 1, route: sampleRoute } },
  });

  layer(appTest("/prepare/routes/new", api.layer), { buildPerTest: true })("no distance", (it) => {
    it.effect("blocks the save and the export, and names the reason", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        const save = HtmlLocator.role("button", { name: "Save route" });
        yield* play.expect(save).toHaveAttribute("disabled", "");
        yield* play
          .expect(HtmlLocator.role("button", { name: "Export GPX" }))
          .toHaveAttribute("disabled", "");
        const inspector = HtmlLocator.role("complementary", { name: "Route" });
        yield* play
          .expect(Locator.inside(inspector, Locator.text("Route has no distance")))
          .toExist();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route has no distance");
        expect(
          Arr.filter(sent(api, "POST"), (request) => Str.endsWith("/routes")(request.url)),
        ).toStrictEqual([]);
      }),
    );
  });
});

describe("the route builder without a route service", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /routes/router": {
      status: 200,
      body: { version: 1, configured: true, state: "unavailable" },
    },
    "POST /routes/snap": { status: 200, body: direct },
  });

  layer(appTest("/prepare/routes/new", api.layer), { buildPerTest: true })("down", (it) => {
    it.effect("shows the router state of Paper and no climb for a synthetic profile", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.text("Route service unavailable.")).toExist();
        yield* play.expect(Locator.text("Path snapping paused")).toHaveText("Path snapping paused");
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        const header = HtmlLocator.role("region", { name: "Route draft" });
        yield* play.expect(Locator.inside(header, Locator.text("Down"))).toExist();
        yield* play.expect(Locator.inside(header, Locator.text("0%"))).toExist();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route 1.00 km");
        yield* play.expect(Locator.text("Elevation profile, synthetic")).toExist();
        yield* play.expect(Locator.text("+12 m climb, -4 m descent")).toBeAbsent();
        yield* play.expect(Locator.text("No terrain data")).toExist();
        yield* play.expect(HtmlLocator.role("button", { name: "Retry" })).toExist();
      }),
    );
  });
});

describe("the route library entry", () => {
  const api = apiRoutes(prepareRoutes);

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("library", (it) => {
    it.effect("links to the builder and exports a saved route without elevation", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const link = HtmlLocator.role("link", { name: "New route" });
        yield* play.expect(link).toHaveAttribute("href", "/prepare/routes/new");
        const opener = HtmlLocator.role("button", { name: "Export GPX, River loop" });
        yield* play.click(opener);
        const dialog = HtmlLocator.role("dialog", { name: "Export GPX" });
        yield* play.expect(Locator.inside(dialog, Locator.text("river-loop.gpx"))).toExist();
        yield* play
          .expect(Locator.inside(dialog, Locator.text("Track (trk), route (rte)")))
          .toExist();
        yield* play.click(Locator.inside(dialog, HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(opener).toBeFocused();
      }),
    );
  });
});

/** The answer of the API to a snap request that it refuses. */
const refusedSnap = {
  status: 400,
  body: {
    _tag: "@leveret/contract/BadRequestError",
    message: "Two waypoints next to each other are more than 50 km apart.",
  },
};

/** The decoded bodies of the `POST /routes` requests after `before`. */
const saveBodies = (api: ReturnType<typeof apiRoutes>, before: number) =>
  bodiesOf(
    Arr.filter(Arr.drop(sent(api, "POST"), before), (request) =>
      Str.endsWith("/routes")(request.url),
    ),
  );

describe("the route builder after a newer draft", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /routes/router": ready,
    "POST /routes/snap": [{ status: 200, body: snapped }, refusedSnap],
    "POST /routes": { status: 200, body: { version: 1, route: sampleRoute } },
  });

  layer(appTest("/prepare/routes/new", api.layer), { buildPerTest: true })("stale", (it) => {
    it.effect("saves and exports only the answer for the current draft", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const save = HtmlLocator.role("button", { name: "Save route" });
        const exportButton = HtmlLocator.role("button", { name: "Export GPX" });
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        yield* play.expect(save).toBeDisabled(false);
        yield* play.expect(exportButton).toBeDisabled(false);

        // A third waypoint makes the answer stale while its request is in flight.
        yield* play.keydown(MAP, "Enter");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Updating route");
        yield* play.expect(save).toBeDisabled(true);
        yield* play.expect(exportButton).toBeDisabled(true);

        // The API refuses the new draft: no line of the old draft remains.
        yield* passWait;
        yield* play
          .expect(HtmlLocator.role("status"))
          .toHaveText("Two waypoints next to each other are more than 50 km apart.");
        yield* play.expect(save).toBeDisabled(true);
        yield* play.expect(exportButton).toBeDisabled(true);
        yield* play.expect(Locator.text("Route 1.00 km, +12 m climb")).toBeAbsent();
        expect(yield* saveBodies(api, before)).toStrictEqual([]);
      }),
    );
  });
});

const PanArgs = Schema.Struct({ panSeq: Schema.Int, panX: Schema.Finite, panY: Schema.Finite });

/** The pan args of the live builder map that `TestHost` recorded. */
const panArgs = Effect.gen(function* () {
  const test = yield* TestHost.TestHost;
  const mounts = Arr.filter(test.host.mounts(), (record) => record.mount.name === "LeveretMap");
  return yield* Effect.forEach(mounts, (record) =>
    Schema.decodeUnknownEffect(PanArgs)(record.mount.args),
  );
});

describe("the route builder on a live map", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "/map/manifest": tilesAnswer,
    "GET /routes/router": ready,
    "POST /routes/snap": { status: 200, body: snapped },
  });

  layer(appTest("/prepare/routes/new", api.layer), { buildPerTest: true })("camera", (it) => {
    it.effect("adds each waypoint at the camera centre after an arrow key pans the map", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.mounted(LeveretMapMount, { type: "ready" });
        yield* play.mounted(LeveretMapMount, {
          type: "moved",
          metresPerPixel: 2,
          center: { lon: 4.9, lat: 52.37 },
        });
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "ArrowRight");
        expect(yield* panArgs).toStrictEqual([{ panSeq: 1, panX: 100, panY: 0 }]);
        // The live map pans and reports its new centre when the move ends.
        yield* play.mounted(LeveretMapMount, {
          type: "moved",
          metresPerPixel: 2,
          center: { lon: 4.9029, lat: 52.37 },
        });
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        const [body] = yield* snapBodies(api, before);
        expect(body?.waypoints).toStrictEqual([
          { lat: 52.37, lon: 4.9 },
          { lat: 52.37, lon: 4.9029 },
        ]);
      }),
    );
  });
});

/** The box of the sketch map on the screen of these tests, in pixels. Its centre is at 500, 350. */
const SKETCH_BOX = {
  x: 100,
  y: 50,
  left: 100,
  top: 50,
  width: 800,
  height: 600,
  right: 900,
  bottom: 650,
};

/** The builder on a screen where the sketch map has a size. */
const sketchTest = (api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare/routes/new" }),
    AtomRegistry.layer,
    api,
  ).pipe(
    Layer.provideMerge(TestHtmlHost.layer({ measure: () => SKETCH_BOX })),
    Layer.provideMerge(TestHost.layer()),
  );

const SKETCH = Locator.attr("class", "rr-sketch-ground");
const WAYPOINT_MARK = Locator.inside(SKETCH, Locator.attr("data-kind", "waypoint"));

const pointer = (x: number, y: number) => ({ ...mouse, x, y });

/** A press at `from` and a release at `to`. The same place is a click. */
const pressSketch = (
  play: Parameters<typeof dragSlots>[0],
  from: readonly [number, number],
  to: readonly [number, number] = from,
) =>
  Effect.gen(function* () {
    yield* play.fire(SKETCH, "pointerdown", pointer(...from));
    if (from !== to) {
      yield* play.fire(SKETCH, "pointermove", pointer(...to));
    }
    yield* play.fire(SKETCH, "pointerup", pointer(...to));
  });

describe("the route builder without map tiles", () => {
  const savedLine = { ...sampleRoute, polyline: encodePolyline(LINE) };
  const api = apiRoutes({
    ...prepareRoutes,
    "/routes": { status: 200, body: { version: 1, routes: [savedLine] } },
    "GET /routes/router": ready,
    "POST /routes/snap": { status: 200, body: snapped },
  });

  layer(sketchTest(api.layer), { buildPerTest: true })("sketch", (it) => {
    it.effect("says that the map is unavailable and adds a waypoint at each click", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("note")).toHaveText("Map unavailable");
        yield* pressSketch(play, [500, 350]);
        yield* pressSketch(play, [500, 250]);
        yield* pressSketch(play, [600, 250]);
        yield* passWait;
        const [body] = yield* snapBodies(api, before);
        const waypoints = body?.waypoints ?? [];
        expect(waypoints).toHaveLength(3);
        const [first = NOWHERE, second = NOWHERE, third = NOWHERE] = waypoints;
        // The centre is the middle of the last saved route of the runner.
        expect(first.lat).toBeCloseTo(52.3625, 5);
        expect(first.lon).toBeCloseTo(4.868, 5);
        expect(second.lat).toBeGreaterThan(first.lat);
        expect(third.lon).toBeGreaterThan(second.lon);
        expect(third.lat).toBeCloseTo(second.lat, 6);
        // The same distance on the screen is the same distance on the ground.
        expect(haversineM(second, third) / haversineM(first, second)).toBeCloseTo(1, 2);
      }),
    );

    it.effect("moves a waypoint with a drag, and undo and redo work", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* pressSketch(play, [500, 350]);
        yield* pressSketch(play, [505, 352], [605, 302]);
        yield* play.expect(WAYPOINT_MARK).toHaveCount(1);
        const at = "left: calc(50% + 100px); top: calc(50% + -50px)";
        yield* play.expect(WAYPOINT_MARK).toHaveAttribute("style", at);
        yield* play.click(HtmlLocator.role("button", { name: "Undo" }));
        yield* play
          .expect(WAYPOINT_MARK)
          .toHaveAttribute("style", "left: calc(50% + 0px); top: calc(50% + 0px)");
        yield* play.click(HtmlLocator.role("button", { name: "Redo" }));
        yield* play.expect(WAYPOINT_MARK).toHaveAttribute("style", at);
      }),
    );

    it.effect("adds a waypoint with a drag of the line as one step of undo", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* pressSketch(play, [500, 350]);
        yield* pressSketch(play, [500, 250]);
        yield* passWait;
        const before = sent(api, "POST").length;
        yield* play.mounted(SketchLineDrag, {
          type: "inserted",
          lon: 4.872,
          lat: 52.3625,
          anchorLon: 4.868,
          anchorLat: 52.3625,
        });
        yield* passWait;
        const [body] = yield* snapBodies(api, before);
        expect(body?.waypoints[1]).toStrictEqual({ lon: 4.872, lat: 52.3625 });
        yield* play.expect(WAYPOINT_MARK).toHaveCount(3);
        yield* play.click(HtmlLocator.role("button", { name: "Undo" }));
        yield* play.expect(WAYPOINT_MARK).toHaveCount(2);
      }),
    );

    it.effect("fits a reversed route that is outside the view after the answer", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.mounted(SketchLineDrag, { type: "resized", width: 800, height: 600 });
        yield* pressSketch(play, [500, 350]);
        yield* pressSketch(play, [500, 250]);
        yield* passWait;
        yield* pressSketch(play, [300, 300], [2300, 300]);
        const start = Locator.inside(SKETCH, Locator.attr("data-kind", "start"));
        yield* play.expect(start).toHaveAttribute("style", /1977px/u);
        yield* play.click(HtmlLocator.role("button", { name: "Reverse" }));
        yield* TestHost.settle;
        yield* play.expect(start).toHaveAttribute("style", /1977px/u);
        yield* passWait;
        yield* play.expect(start).toHaveAttribute("style", /left: calc\(50% \+ -\d{1,2}/u);
      }),
    );

    it.effect("moves the ground with a drag, the arrow keys and the zoom", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* pressSketch(play, [500, 350]);
        yield* pressSketch(play, [300, 300], [340, 320]);
        yield* play
          .expect(WAYPOINT_MARK)
          .toHaveAttribute("style", "left: calc(50% + 40px); top: calc(50% + 20px)");
        yield* play.keydown(MAP, "ArrowRight");
        yield* play
          .expect(WAYPOINT_MARK)
          .toHaveAttribute("style", "left: calc(50% + -60px); top: calc(50% + 20px)");
        yield* play.click(HtmlLocator.role("button", { name: "Zoom in" }));
        yield* play
          .expect(WAYPOINT_MARK)
          .toHaveAttribute("style", "left: calc(50% + -120px); top: calc(50% + 40px)");
      }),
    );
  });

  const runner = apiRoutes({
    ...prepareRoutes,
    ...gpsRoutes,
    "/routes": { status: 200, body: { version: 1, routes: [] } },
    "GET /routes/router": ready,
    "POST /routes/snap": { status: 200, body: snapped },
  });

  layer(sketchTest(runner.layer), { buildPerTest: true })("a runner without routes", (it) => {
    it.effect("starts at the place of the last run", () =>
      Effect.gen(function* () {
        const before = sent(runner, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* pressSketch(play, [500, 350]);
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        const [body] = yield* snapBodies(runner, before);
        expect(body?.waypoints[0]?.lat).toBeCloseTo(52.0045, 3);
        expect(body?.waypoints[0]?.lon).toBeCloseTo(5, 5);
      }),
    );
  });

  const live = apiRoutes({ ...prepareRoutes, "/map/manifest": tilesAnswer });

  layer(sketchTest(live.layer), { buildPerTest: true })("a live map that fails", (it) => {
    it.effect("takes clicks on the sketch only after the live map failed", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const zoom = HtmlLocator.role("button", { name: "Zoom in" });
        yield* play.expect(HtmlLocator.role("note")).toBeAbsent();
        yield* play.expect(zoom).toBeAbsent();
        yield* play.mounted(LeveretMapMount, { type: "failed", reason: "No map tile loaded." });
        yield* play.expect(HtmlLocator.role("note")).toHaveText("Map unavailable");
        yield* play.expect(zoom).toExist();
        yield* pressSketch(play, [500, 350]);
        yield* play.expect(WAYPOINT_MARK).toHaveCount(1);
      }),
    );
  });
});

/** A GPX file of the snapped line, with a rising `ele` on each point when `withEle` is true. */
const gpxFile = (withEle: boolean): File =>
  new File(
    [
      gpxFromRoute({
        name: "Canal",
        points: Arr.map(LINE, (point, index) => ({
          ...point,
          ele: withEle ? 4 + index * 5 : null,
        })),
        controlPoints: [],
      }),
    ],
    "canal.gpx",
    { type: "application/gpx+xml" },
  );

/** The answer of `POST /routes/elevation` in a stack without terrain data. */
const syntheticElevation = {
  status: 200,
  body: {
    version: 1,
    routingSource: "direct",
    fallbackReason: "unconfigured",
    elevationGainM: 9,
    elevationLossM: 3,
    elevation: { source: "synthetic", distanceM: [0, 500, 1000.8], elevationM: [11, 20, 17] },
  },
};

describe("the GPX import of the route library", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "POST /routes/elevation": syntheticElevation,
    "POST /routes": { status: 200, body: { version: 1, route: sampleRoute } },
  });
  const fileInput = Locator.attr("type", "file");

  /** The `POST` requests after `before` to a path that ends with `path`. */
  const postsTo = (before: number, path: string) =>
    Arr.filter(Arr.drop(sent(api, "POST"), before), (request) => Str.endsWith(path)(request.url));

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("import", (it) => {
    it.effect("keeps the file elevations and asks the API for none", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(fileInput, { files: [gpxFile(true)] });
        yield* TestHost.settle;
        expect(postsTo(before, "/routes/elevation")).toStrictEqual([]);
        const [body] = yield* bodiesOf(postsTo(before, "/routes"));
        const saved = yield* Schema.decodeUnknownEffect(CreateRouteRequest)(body);
        expect(saved.elevationGainM).toBe(10);
        expect(saved.elevation?.source).toBe("file");
        // The profile runs from the first to the last file elevation at the 30 m step.
        expect(saved.elevation?.elevationM[0]).toBe(4);
        expect(saved.elevation?.elevationM.at(-1)).toBe(14);
      }),
    );

    it.effect("saves nothing from a file that is cut off", () =>
      Effect.gen(function* () {
        const before = sent(api, "POST").length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const whole = yield* Effect.promise(() => gpxFile(true).text());
        const cut = new File([Str.slice(0, Math.floor(whole.length * 0.7))(whole)], "canal.gpx");
        yield* play.change(fileInput, { files: [cut] });
        yield* TestHost.settle;
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("The GPX file is incomplete. Export it again.");
        expect(postsTo(before, "")).toStrictEqual([]);
      }),
    );

    it.effect(
      "asks the API for the profile of a file without elevations and saves an unknown climb",
      () =>
        Effect.gen(function* () {
          const before = sent(api, "POST").length;
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.change(fileInput, { files: [gpxFile(false)] });
          yield* TestHost.settle;
          const [asked] = yield* bodiesOf(postsTo(before, "/routes/elevation"));
          expect(asked).toStrictEqual({ polyline: encodePolyline(LINE) });
          const [body] = yield* bodiesOf(postsTo(before, "/routes"));
          expect(body).toMatchObject({
            elevationGainM: null,
            elevation: syntheticElevation.body.elevation,
          });
        }),
    );
  });
});

import { describe, expect, layer } from "@effect/vitest";
import type { SnapRouteResponse } from "@leveret/contract/Routing";
import { encodePolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, bodiesOf, prepareRoutes, sampleRoute, sent } from "./apiFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** A snapped line of 1 km north from the Vondelpark. */
const LINE = [
  { lat: 52.358, lon: 4.868 },
  { lat: 52.3625, lon: 4.868 },
  { lat: 52.367, lon: 4.868 },
];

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
        const ribbon = HtmlLocator.role("region", { name: "Route draft" });
        yield* play.expect(Locator.inside(ribbon, Locator.text("100%"))).toExist();
        yield* play.expect(Locator.inside(ribbon, Locator.text("3"))).toExist();
        yield* play.expect(Locator.text("+12 m climb, -4 m descent")).toExist();
        yield* play.expect(Locator.text("Route service unavailable.")).toBeAbsent();
      }),
    );

    it.effect("marks the toggles as pressed and undoes a change", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const snap = HtmlLocator.role("button", { name: "Snap to paths" });
        const back = HtmlLocator.role("button", { name: "Out & back" });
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
        yield* play.expect(Locator.text("Path snapping paused until service returns.")).toExist();
        yield* play.keydown(MAP, "Enter");
        yield* play.keydown(MAP, "Enter");
        yield* passWait;
        const ribbon = HtmlLocator.role("region", { name: "Route draft" });
        yield* play.expect(Locator.inside(ribbon, Locator.text("Down"))).toExist();
        yield* play.expect(Locator.inside(ribbon, Locator.text("0%"))).toExist();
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
        const opener = HtmlLocator.role("button", { name: "Export River loop as GPX" });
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

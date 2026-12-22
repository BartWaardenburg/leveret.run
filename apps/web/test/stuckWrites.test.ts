/** The writes of the CP card, the settings and the route builder that get no answer. */
import { describe, expect, layer } from "@effect/vitest";
import { CreateRouteRequest } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  bodiesOf,
  pending,
  prepareRoutes,
  sampleRoute,
  sampleSettings,
  sent,
} from "./apiFake.ts";

const NO_ANSWER = "Leveret does not answer.";
const button = (name: string) => HtmlLocator.role("button", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const alertIn = (target: Locator.Locator) => Locator.inside(target, HtmlLocator.role("alert"));
const noTime = TestClock.adjust("30 seconds");

const decodeRoute = (body: string) =>
  Effect.runSync(
    Effect.orDie(Schema.decodeEffect(Schema.fromJsonString(CreateRouteRequest))(body)),
  );

const services = (url: string, api: ApiFake) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api.layer).pipe(
    Layer.provideMerge(TestHost.layer()),
  );
const open = HtmlPlay.make(App, Router.props(AppRoute));

/** Goes to another page and comes back with the history. */
const leaveAndBack = Effect.gen(function* () {
  const router = yield* Router.Router;
  yield* router.navigate(AppRoute.Watch.href());
  yield* TestHost.settle;
  yield* router.back;
  yield* TestHost.settle;
});

describe("the CP update without an answer", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, cpMode: "manual", manualCpWatts: 280 } },
    },
    "PATCH /settings": pending,
  });
  const card = region("CP update");

  layer(services("/plan", api), { buildPerTest: true })((it) => {
    it.effect("ends with a failure, and the runner can accept again", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Accept 288 W"));
        yield* noTime;
        yield* play.expect(alertIn(card)).toHaveText(NO_ANSWER);
        yield* play.expect(Locator.inside(card, Locator.attr("disabled", ""))).toBeAbsent();
      }),
    );

    it.effect("does not wait after Back", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Accept 288 W"));
        yield* leaveAndBack;
        yield* play.expect(button("Accept 288 W")).toExist();
        yield* play.expect(Locator.inside(card, Locator.attr("disabled", ""))).toBeAbsent();
      }),
    );
  });
});

describe("a setting without an answer", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "GET /settings": { status: 200, body: { version: 1, settings: sampleSettings } },
    "PATCH /settings": pending,
  });
  const card = region("Units & display");
  const miles = Locator.inside(card, button("mi"));

  layer(services("/settings", api), { buildPerTest: true })((it) => {
    it.effect("goes back to the stored value with a failure", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(miles);
        yield* play.expect(miles).toHaveAttribute("aria-pressed", "true");
        yield* noTime;
        yield* play.expect(alertIn(card)).toHaveText(NO_ANSWER);
        yield* play.expect(miles).toHaveAttribute("aria-pressed", "false");
      }),
    );

    it.effect("shows the stored value after Back", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(miles);
        yield* leaveAndBack;
        yield* play.expect(miles).toHaveAttribute("aria-pressed", "false");
      }),
    );
  });
});

describe("the route builder without an answer", () => {
  const map = HtmlLocator.role("application", { name: "Route map" });
  const line = [
    { lat: 52.358, lon: 4.868 },
    { lat: 52.367, lon: 4.868 },
  ];
  const snapped = {
    version: 1,
    routingSource: "valhalla",
    fallbackReason: null,
    waypoints: line,
    polyline: sampleRoute.polyline,
    watchPolyline: "",
    legs: [{ distanceM: 1000, startIndex: 0, endIndex: 1, snapped: true }],
    distanceM: 1000,
    elevationGainM: 12,
    elevationLossM: 4,
    elevation: { source: "terrain", distanceM: [0, 1000], elevationM: [2, 10] },
  };
  const router = { status: 200, body: { version: 1, configured: true, state: "ready" } };
  const draw = Effect.gen(function* () {
    const play = yield* open;
    yield* play.keydown(map, "Enter");
    yield* play.keydown(map, "Enter");
    yield* TestClock.adjust("300 millis");
    yield* TestHost.settle;
    return play;
  });

  const noSnap = apiRoutes({
    ...prepareRoutes,
    "GET /routes/router": router,
    "POST /routes/snap": pending,
  });
  layer(services("/prepare/routes/new", noSnap), { buildPerTest: true })((it) => {
    it.effect("ends the route update", () =>
      Effect.gen(function* () {
        const play = yield* draw;
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Updating route");
        yield* noTime;
        yield* play.expect(HtmlLocator.role("status")).toHaveText(NO_ANSWER);
      }),
    );
  });

  /** The body of the route that the first save stored without an answer. */
  const lost: { route: typeof sampleRoute | null } = { route: null };
  const noSave = apiRoutes({
    ...prepareRoutes,
    "GET /routes/router": router,
    "GET /routes": () => ({
      status: 200,
      body: { version: 1, routes: lost.route === null ? [] : [lost.route] },
    }),
    "POST /routes/snap": { status: 200, body: snapped },
    "POST /routes": ({ body }) => {
      const { id, name, shape, polyline, controlPoints } = decodeRoute(body);
      if (lost.route !== null) {
        return lost.route.id === id
          ? { status: 200, body: { version: 1, route: lost.route } }
          : {
              status: 409,
              body: { _tag: "@leveret/contract/ConflictError", message: "The route changed." },
            };
      }
      lost.route = {
        ...sampleRoute,
        id: id ?? "route_new",
        name,
        shape,
        polyline,
        controlPoints: controlPoints ?? [],
      };
      return pending;
    },
  });
  const saves = () => Arr.filter(sent(noSave, "POST"), ({ url }) => Str.endsWith("/routes")(url));

  layer(services("/prepare/routes/new", noSave), { buildPerTest: true })((it) => {
    it.effect("ends the save, and a second save makes no second route", () =>
      Effect.gen(function* () {
        const play = yield* draw;
        yield* play.click(button("Save route"));
        yield* noTime;
        yield* play.expect(Locator.text(NO_ANSWER)).toExist();
        yield* play.click(button("Save route"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route saved: New route");
        const [first, second, ...others] = yield* bodiesOf(saves());
        expect(second).toStrictEqual(first);
        expect(others).toHaveLength(0);
      }),
    );
  });
});

/** The changes of a saved route and of a Personal Stretch: rename, edit and delete. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { SnapRouteResponse } from "@leveret/contract/Routing";
import type { PersonalStretch } from "@leveret/contract/Stretches";
import { directRoute, encodePolyline, type GeoPoint, routeShape } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Struct from "effect/Struct";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { openedRoute, waypointIndexes } from "../src/app/pages/prepare/savedRouteDraft.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  bodiesOf,
  sampleRoute,
  sampleStretch,
  sent,
  urlsOf,
} from "./apiFake.ts";
import { type LibraryServer, libraryServer } from "./libraryFake.ts";
import { A, B, C, drawnRoute as drawn, LINE } from "./routeFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const alert = HtmlLocator.role("alert");
const nameField = HtmlLocator.label("Name");
const heading = (name: string, level: number) => HtmlLocator.role("heading", { name, level });

/** The answer of the router for a changed draft. */
const snapped: SnapRouteResponse = {
  version: 1,
  routingSource: "valhalla",
  fallbackReason: null,
  waypoints: [A, B],
  polyline: encodePolyline(LINE.slice(0, 3)),
  watchPolyline: encodePolyline(LINE.slice(0, 3)),
  legs: [{ distanceM: 480, startIndex: 0, endIndex: 2, snapped: true }],
  distanceM: 480,
  elevationGainM: 9,
  elevationLossM: 1,
  elevation: { source: "terrain", distanceM: [0, 480], elevationM: [2, 10] },
};

const hill: PersonalStretch = { ...sampleStretch, changeSeq: 4, matching: "done" };
const dike: PersonalStretch = {
  ...sampleStretch,
  id: "stretch_dike",
  name: "Dike",
  elevationGainM: 0,
  avgGradePct: 0,
  attempts: sampleStretch.attempts.slice(0, 1),
  changeSeq: 5,
  matching: "pending",
};

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const open = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* TestHost.settle;
  return play;
});

type Play = Effect.Success<typeof open>;

const editTest = <E>(
  name: string,
  url: string,
  test: (
    play: Play,
    server: LibraryServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  /** When a render runs. A browser can render after all other work, as with `last`. */
  flush: TestHost.Flush = "queued",
): void => {
  const server = libraryServer();
  server.routes = [sampleRoute, drawn];
  server.stretches = [hill, dike];
  const api = apiRoutes({
    ...server.answers,
    "GET /routes/router": {
      status: 200,
      body: { version: 1, configured: true, state: "ready" },
    },
    "POST /routes/snap": { status: 200, body: snapped },
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(
    Layer.provideMerge(testProbe),
    Layer.provideMerge(TestHtmlHost.layer()),
    Layer.provideMerge(TestHost.layer({ flush })),
  );
  layer(services, { buildPerTest: true })((test_) => {
    test_.effect(name, () =>
      Effect.gen(function* () {
        yield* test(yield* open, server, api);
      }),
    );
  });
};

describe("the rename of a route", () => {
  editTest(
    "saves the new name from the shown version, and gives the focus back",
    "/prepare",
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Rename River loop"));
        yield* play.expect(nameField).toBeFocused();
        yield* play.type(nameField, "  Canal loop ");
        yield* play.click(button("Save name"));
        yield* play.expect(heading("Canal loop", 2)).toExist();
        yield* play.expect(nameField).toBeAbsent();
        yield* play.expect(button("Rename Canal loop")).toBeFocused();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { name: "Canal loop", baseChangeSeq: sampleRoute.changeSeq },
        ]);
        expect(Arr.map(server.routes, ({ name }) => name)).toStrictEqual([
          "Canal loop",
          "Dike route",
        ]);
      }),
  );

  editTest(
    "needs a name, sends no unchanged name, and closes on Cancel",
    "/prepare",
    (play, _server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Rename River loop"));
        yield* play.type(nameField, " ");
        yield* play.click(button("Save name"));
        yield* play.expect(alert).toHaveText("Enter a name.");
        yield* play.type(nameField, "River loop");
        yield* play.click(button("Save name"));
        yield* play.expect(nameField).toBeAbsent();
        yield* play.click(button("Rename River loop"));
        yield* play.type(nameField, "Other");
        yield* play.click(button("Cancel"));
        yield* play.expect(nameField).toBeAbsent();
        yield* play.expect(heading("River loop", 2)).toExist();
        expect(sent(api, "PATCH")).toStrictEqual([]);
      }),
  );

  editTest("keeps the name as sent until its answer", "/prepare", (play, server) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* play.click(button("Rename River loop"));
      yield* play.type(nameField, "Canal loop");
      yield* play.click(button("Save name"));
      yield* play.type(nameField, "Lake loop");
      yield* play.expect(nameField).toHaveValue("Canal loop");
      yield* TestClock.adjust("1 second");
      yield* play.expect(heading("Canal loop", 2)).toExist();
    }),
  );

  editTest(
    "starts the next rename from the saved name, before the list is read again",
    "/prepare",
    (play, server, api) =>
      Effect.gen(function* () {
        server.readDelay = 60_000;
        yield* play.click(button("Rename River loop"));
        yield* play.type(nameField, "Canal loop");
        yield* play.click(button("Save name"));
        yield* play.expect(heading("Canal loop", 2)).toExist();
        yield* play.click(button("Rename Canal loop"));
        yield* play.expect(nameField).toHaveValue("Canal loop");
        yield* play.type(nameField, "Lake loop");
        yield* play.click(button("Save name"));
        yield* play.expect(alert).toBeAbsent();
        yield* play.expect(heading("Lake loop", 2)).toExist();
        yield* play.expect(heading("Dike route", 2)).toExist();
        yield* play.click(button("Export GPX, Lake loop"));
        yield* play.expect(Locator.text("lake-loop.gpx")).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { name: "Canal loop", baseChangeSeq: sampleRoute.changeSeq },
          { name: "Lake loop", baseChangeSeq: drawn.changeSeq + 1 },
        ]);
      }),
  );

  editTest("shows a later name of another device after a save", "/prepare", (play, server) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* play.click(button("Rename River loop"));
      yield* play.type(nameField, "Canal loop");
      yield* play.click(button("Save name"));
      server.routes = [{ ...sampleRoute, name: "Theirs", changeSeq: 20 }, drawn];
      yield* TestClock.adjust("1 second");
      yield* play.expect(heading("Theirs", 2)).toExist();
      yield* play.click(button("Rename Theirs"));
      yield* play.expect(nameField).toHaveValue("Theirs");
    }),
  );

  editTest(
    "does not replace the name of another device without a second save",
    "/prepare",
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(button("Rename River loop"));
        yield* play.type(nameField, "Mine");
        server.routes = [{ ...sampleRoute, name: "Theirs", changeSeq: 9 }, drawn];
        yield* play.click(button("Save name"));
        yield* play.expect(alert).toHaveText("Changed elsewhere");
        yield* play.expect(heading("Theirs", 2)).toExist();
        expect(server.routes[0]?.name).toBe("Theirs");
        yield* play.click(button("Save name"));
        yield* play.expect(heading("Mine", 2)).toExist();
      }),
  );
});

describe("the focus after a slow answer", () => {
  const railLink = HtmlLocator.role("link", { name: "Fitness" });
  const settings = HtmlLocator.role("link", { name: "Settings" });

  editTest("stays where the runner went during a rename", "/prepare", (play, server) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* play.click(button("Rename River loop"));
      yield* play.type(nameField, "Canal loop");
      yield* play.click(button("Save name"));
      yield* play.focus(railLink);
      yield* TestClock.adjust("1 second");
      yield* play.expect(heading("Canal loop", 2)).toExist();
      yield* play.expect(railLink).toBeFocused();
    }),
  );

  editTest("keeps the rename of another route open", "/prepare", (play, server) =>
    Effect.gen(function* () {
      const dikeName = Locator.inside(
        HtmlLocator.role("form", { name: "Rename Dike route" }),
        nameField,
      );
      server.writeDelay = 1000;
      yield* play.click(button("Rename River loop"));
      yield* play.type(nameField, "Canal loop");
      yield* play.click(button("Save name"));
      yield* play.click(button("Rename Dike route"));
      yield* play.type(dikeName, "Dike two");
      yield* TestClock.adjust("1 second");
      yield* play.expect(heading("Canal loop", 2)).toExist();
      yield* play.expect(dikeName).toHaveValue("Dike two");
      yield* play.expect(dikeName).toBeFocused();
    }),
  );

  editTest("stays where the runner went during a delete of a stretch", "/prepare", (play, server) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      yield* play.click(button(`Delete ${hill.name}`));
      yield* play.click(button("Delete stretch"));
      yield* play.focus(settings);
      yield* TestClock.adjust("1 second");
      yield* play.expect(Locator.text("Stretch deleted.")).toExist();
      yield* play.expect(settings).toBeFocused();
    }),
  );
});

describe("the edit of a drawn route", () => {
  const passWait = Effect.andThen(TestClock.adjust("300 millis"), TestHost.settle);
  const status = HtmlLocator.role("status");
  const routeName = HtmlLocator.label("Route name");
  const EDIT = AppRoute.RouteEditor.href({ params: { routeId: drawn.id } });
  /** The drawing as the server holds it. */
  const DRAWING = Struct.omit(drawn, ["id", "name", "changeSeq"]);

  editTest("is on the card of a drawn route only", "/prepare", (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(HtmlLocator.role("link", { name: "Edit Dike route" }))
        .toHaveAttribute("href", EDIT);
      yield* play.expect(HtmlLocator.role("link", { name: "Edit River loop" })).toBeAbsent();
    }),
  );

  editTest(
    "opens the stored line and control points without a request to the router",
    EDIT,
    (play, _server, api) =>
      Effect.gen(function* () {
        yield* passWait;
        yield* play.expect(HtmlLocator.role("region", { name: "Edit route" })).toExist();
        expect(HtmlLocator.value(play.root.get(routeName))).toBe("Dike route");
        expect(
          play.root.all(HtmlLocator.role("button", { name: /^Select waypoint/u })),
        ).toHaveLength(3);
        yield* play.expect(status).toHaveText(/^Route .* \+12 m climb$/u);
        yield* play.expect(button("Trail")).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(button("Snap to paths")).toHaveAttribute("aria-pressed", "true");
        expect(sent(api, "POST")).toStrictEqual([]);
      }),
  );

  editTest("saves a changed line as the same route", EDIT, (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(button("Remove waypoint 3"));
      yield* passWait;
      yield* play.click(button("Save route"));
      yield* play.expect(status).toHaveText("Route saved: Dike route");
      expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
        {
          name: "Dike route",
          drawing: {
            distanceM: 480,
            elevationGainM: 9,
            shape: "point_to_point",
            polyline: snapped.polyline,
            controlPoints: [A, B],
            watchPolyline: snapped.watchPolyline,
            elevation: snapped.elevation,
            preference: "trail",
          },
          baseChangeSeq: 7,
        },
      ]);
      expect(server.routes).toHaveLength(2);
      expect(server.routes[1]).toMatchObject({ id: drawn.id, distanceM: 480 });
    }),
  );

  editTest(
    "sends the stored drawing after an undo, and shows the stored line again",
    EDIT,
    (play, _server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Remove waypoint 3"));
        yield* passWait;
        yield* play.expect(status).toHaveText(/\+9 m climb$/u);
        yield* play.click(button("Undo"));
        yield* passWait;
        yield* play.expect(status).toHaveText(/\+12 m climb$/u);
        yield* play.type(routeName, "Dike route north");
        yield* play.click(button("Save route"));
        yield* play.expect(status).toHaveText("Route saved: Dike route north");
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { name: "Dike route north", drawing: DRAWING, baseChangeSeq: 7 },
        ]);
      }),
  );

  editTest("keeps the change of another device, and loads it on request", EDIT, (play, server) =>
    Effect.gen(function* () {
      server.routes = [sampleRoute, { ...drawn, name: "Theirs", changeSeq: 9 }];
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.routes[1]?.name).toBe("Theirs");
      yield* play.click(button("Load saved route"));
      expect(HtmlLocator.value(play.root.get(routeName))).toBe("Theirs");
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(status).toHaveText("Route saved: Mine");
      expect(server.routes[1]?.name).toBe("Mine");
    }),
  );

  for (const flush of ["queued", "first", "last", { seed: 1 }, { seed: 2 }] as const) {
    const render = typeof flush === "string" ? flush : `at seed ${flush.seed}`;
    editTest(
      `leaves after a save of only the name, with the render ${render}`,
      EDIT,
      (play, server) =>
        Effect.gen(function* () {
          const router = yield* Router.Router;
          yield* play.type(routeName, "Dike route north");
          yield* play.click(button("Save route"));
          yield* play.expect(status).toHaveText("Route saved: Dike route north");
          expect(router.location().url).toBe("/prepare");
          expect(server.routes[1]?.name).toBe("Dike route north");
        }),
      flush,
    );
  }

  editTest("asks about a change that the runner made during the save", EDIT, (play, server, api) =>
    Effect.gen(function* () {
      const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
      server.writeDelay = 1000;
      yield* play.type(routeName, "First");
      yield* play.click(button("Save route"));
      yield* play.type(routeName, "Second");
      yield* TestClock.adjust("1 second");
      yield* play.click(Locator.inside(question, button("Stay")));
      yield* play.click(button("Save route"));
      yield* TestClock.adjust("1 second");
      yield* play.expect(status).toHaveText("Route saved: Second");
      expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
        { name: "First", drawing: DRAWING, baseChangeSeq: 7 },
        { name: "Second", drawing: DRAWING, baseChangeSeq: 8 },
      ]);
    }),
  );

  editTest(
    "keeps the edit of a route that another device deleted, and saves it as a new route",
    EDIT,
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Remove waypoint 3"));
        yield* passWait;
        yield* play.type(routeName, "Mine");
        expect(play.root.head().title).toBe("Leveret: Edit route");
        server.routes = [sampleRoute];
        yield* play.click(button("Save route"));
        yield* play.expect(alert).toHaveText("Deleted elsewhere");
        yield* play.expect(HtmlLocator.role("heading", { name: "New route", level: 1 })).toExist();
        expect(play.root.head().title).toBe("Leveret: New route");
        yield* play.expect(button("Save as new route")).toBeFocused();
        yield* TestClock.adjust("1 minute");
        yield* TestHost.settle;
        expect(HtmlLocator.value(play.root.get(routeName))).toBe("Mine");
        expect(
          play.root.all(HtmlLocator.role("button", { name: /^Select waypoint/u })),
        ).toHaveLength(2);
        yield* play.click(button("Save as new route"));
        yield* play.expect(status).toHaveText("Route saved: Mine");
        expect(server.routes).toHaveLength(2);
        expect(server.routes[1]).toMatchObject({ name: "Mine", controlPoints: [A, B] });
        expect(server.routes[1]?.id).not.toBe(drawn.id);
        expect(sent(api, "PATCH")).toHaveLength(1);
      }),
  );

  editTest("saves a route as a new one when it went away after a conflict", EDIT, (play, server) =>
    Effect.gen(function* () {
      server.routes = [sampleRoute, { ...drawn, name: "Theirs", changeSeq: 9 }];
      yield* play.type(routeName, "Mine");
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      server.routes = [sampleRoute];
      yield* play.click(button("Save route"));
      yield* play.expect(alert).toHaveText("Deleted elsewhere");
      yield* play.expect(button("Load saved route")).toBeAbsent();
      yield* play.click(button("Save as new route"));
      yield* play.expect(status).toHaveText("Route saved: Mine");
    }),
  );

  editTest("asks before the runner leaves a changed route, and not before a change", EDIT, (play) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
      yield* play.type(routeName, "Mine");
      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.click(Locator.inside(question, button("Stay")));
      yield* play.type(routeName, "Dike route");
      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(heading("Fitness and critical power", 1)).toExist();
    }),
  );

  editTest(
    "starts from the new version after a rename in the library",
    "/prepare",
    (play, server) =>
      Effect.gen(function* () {
        const router = yield* Router.Router;
        yield* play.click(button("Rename Dike route"));
        yield* play.type(nameField, "Canal");
        server.readDelay = 1000;
        yield* play.click(button("Save name"));
        yield* router.navigate(EDIT);
        yield* play.expect(routeName).toBeAbsent();
        yield* TestClock.adjust("1 second");
        yield* TestHost.settle;
        yield* play.expect(routeName).toExist();
        expect(HtmlLocator.value(play.root.get(routeName))).toBe("Canal");
        yield* play.type(routeName, "Canal two");
        yield* play.click(button("Save route"));
        yield* play.expect(status).toHaveText("Route saved: Canal two");
        expect(server.routes[1]?.name).toBe("Canal two");
      }),
  );

  editTest(
    "says that an imported route has no waypoints",
    AppRoute.RouteEditor.href({ params: { routeId: sampleRoute.id } }),
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(Locator.text("An imported route has no waypoints to edit.")).toExist();
        yield* play.expect(routeName).toBeAbsent();
      }),
  );

  editTest(
    "says that a deleted route is not there",
    AppRoute.RouteEditor.href({ params: { routeId: "route_gone" } }),
    (play) => play.expect(Locator.text("Route not found.")).toExist(),
  );
});

describe("the draft of a saved route", () => {
  it("finds the leg between two control points in the stored line", () => {
    const { answer, builder } = openedRoute(drawn);
    expect(
      Arr.map(answer.legs, ({ startIndex, endIndex }) => [startIndex, endIndex]),
    ).toStrictEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(Arr.map(answer.legs, ({ snapped: onPath }) => onPath)).toStrictEqual([true, true]);
    expect(answer.elevationLossM).toBe(4);
    expect(builder.nextId).toBe(4);
  });

  it("keeps the order of the control points where the line uses a road twice", () => {
    expect(waypointIndexes([A, C, B, A], [...LINE, ...Arr.reverse(LINE).slice(1)])).toStrictEqual([
      0, 4, 6, 8,
    ]);
  });

  it("knows a route of straight legs, and the Out & back option", () => {
    const line = directRoute([A, B, C, B, A]).points;
    const { builder, answer } = openedRoute({
      ...drawn,
      shape: "out_and_back",
      polyline: encodePolyline(line),
    });
    expect(builder.draft).toMatchObject({ outAndBack: true, snapToPaths: false });
    expect(answer.legs).toHaveLength(4);
    expect(answer.routingSource).toBe("direct");
  });

  /** The place `northM` and `eastM` metres from a point. */
  const from = ({ lat, lon }: GeoPoint, northM: number, eastM: number): GeoPoint => ({
    lat: lat + northM / 111_195,
    lon: lon + eastM / 67_906,
  });
  /** A place beside the path. The router starts there on the path. */
  const besideA = from(A, 0, 40);
  /** A place so far beside the path that only a straight leg reaches it. */
  const besideB = from(B, 0, 48);
  /** Places on a second path. The router can snap a leg of the way back to it. */
  const nearA = from(A, 0, 20);
  const nearB = from(B, 0, 20);
  /** The places on the two sides of a canal, with a bridge 400 m from the start. */
  const side = Arr.map([0, 100, 200, 300, 400], (northM) => from(A, northM, 0));
  const otherSide = Arr.map(side, (place) => from(place, 0, 25));

  /** The points that the runner drew, the places on the paths that the line passes, and the option. */
  const DRAWN = [
    { name: "one way", points: [A, B, C], passed: [A, B, C], outAndBack: false },
    { name: "a loop", points: [A, B, C, A], passed: [A, B, C, A], outAndBack: false },
    { name: "a way back by hand", points: [A, B, A], passed: [A, B, A], outAndBack: false },
    {
      name: "a way back by hand over each point",
      points: [A, B, C, B, A],
      passed: [A, B, C, B, A],
      outAndBack: false,
    },
    {
      name: "a way back by hand to a place beside the start",
      points: [A, B, besideA],
      passed: [A, B, A],
      outAndBack: false,
    },
    {
      name: "a short way back by hand",
      points: [A, from(A, 30, 0), A],
      passed: [A, from(A, 15, 0), from(A, 30, 0), from(A, 15, 0), A],
      outAndBack: false,
    },
    {
      name: "two points on the two sides of a canal",
      points: [A, besideA],
      passed: [A, B, besideA],
      outAndBack: false,
    },
    {
      name: "three points on the two sides of a canal",
      points: [A, from(A, 0, 25), from(A, 100, 0)],
      passed: [
        ...side,
        ...Arr.reverse(otherSide),
        ...otherSide.slice(1),
        ...Arr.reverse(side).slice(0, -1),
      ],
      outAndBack: false,
    },
    { name: "one way", points: [A, B, C], passed: [A, B, C, B, A], outAndBack: true },
    { name: "a loop", points: [A, B, C, A], passed: [A, B, C, A, C, B, A], outAndBack: true },
    { name: "a way back by hand", points: [A, B, A], passed: [A, B, A, B, A], outAndBack: true },
    {
      name: "a loop with the way back on a second path",
      points: [A, B, C, A],
      passed: [A, B, C, A, C, nearB, nearA],
      outAndBack: true,
    },
    {
      name: "a loop from a place beside the path",
      points: [besideA, B, C, besideA],
      passed: [A, B, C, A, C, B, A],
      outAndBack: true,
    },
    {
      name: "one way with a straight leg on the way back",
      points: [A, besideB, C],
      passed: [A, B, C, besideB, A],
      outAndBack: true,
    },
    {
      name: "a loop with a straight leg on the way back",
      points: [A, besideB, C, A],
      passed: [A, B, C, A, C, besideB, A],
      outAndBack: true,
    },
    {
      name: "a short way with a straight leg on the way back",
      points: [A, from(A, 100, 45), from(A, 200, 0)],
      passed: [A, from(A, 100, 0), from(A, 200, 0), from(A, 100, 45), A],
      outAndBack: true,
    },
  ];

  it.each(DRAWN)(
    "opens with the Out & back option that the runner had: $name, $outAndBack",
    ({ outAndBack, passed, points }) => {
      const { distanceM, points: line } = directRoute(passed);
      const { answer, builder } = openedRoute({
        ...drawn,
        shape: outAndBack ? "out_and_back" : routeShape(line, distanceM),
        controlPoints: points,
        polyline: encodePolyline(line),
      });
      expect(builder.draft.outAndBack).toBe(outAndBack);
      expect(answer.legs).toHaveLength((outAndBack ? 2 : 1) * (points.length - 1));
    },
  );
});

describe("the changes of a stretch", () => {
  const toStretches = (play: Play) => play.click(HtmlLocator.role("tab", { name: "Stretches" }));
  const row = (name: RegExp) => HtmlLocator.role("button", { name });

  editTest("renames the chosen stretch from the shown version", "/prepare", (play, _server, api) =>
    Effect.gen(function* () {
      yield* toStretches(play);
      yield* play.click(button(`Rename ${hill.name}`));
      yield* play.expect(nameField).toBeFocused();
      yield* play.type(nameField, "Tower");
      yield* play.click(button("Save name"));
      yield* play.expect(heading("Tower", 2)).toExist();
      yield* play.expect(button("Rename Tower")).toBeFocused();
      expect(urlsOf(sent(api, "PATCH"))).toStrictEqual([`http://api.test/stretches/${hill.id}`]);
      expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
        { name: "Tower", baseChangeSeq: 4 },
      ]);
    }),
  );

  editTest(
    "archives the renamed stretch, before the list is read again",
    "/prepare",
    (play, server, api) =>
      Effect.gen(function* () {
        yield* toStretches(play);
        server.readDelay = 60_000;
        yield* play.click(button(`Rename ${hill.name}`));
        yield* play.type(nameField, "Tower");
        yield* play.click(button("Save name"));
        yield* play.expect(heading("Tower", 2)).toExist();
        yield* play.click(button("Archive Tower"));
        yield* play.expect(Locator.text("Stretch archived.")).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { name: "Tower", baseChangeSeq: hill.changeSeq },
          { archived: true, baseChangeSeq: dike.changeSeq + 1 },
        ]);
      }),
  );

  editTest("deletes a stretch after the question", "/prepare", (play, server, api) =>
    Effect.gen(function* () {
      yield* toStretches(play);
      yield* play.click(button(`Delete ${hill.name}`));
      yield* play.expect(button("Keep")).toBeFocused();
      yield* play.click(button("Keep"));
      yield* play.expect(button(`Delete ${hill.name}`)).toBeFocused();
      expect(sent(api, "DELETE")).toStrictEqual([]);
      yield* play.click(button(`Delete ${hill.name}`));
      yield* play.click(button("Delete stretch"));
      yield* play.expect(heading(hill.name, 2)).toBeAbsent();
      yield* play.expect(heading("Dike", 2)).toExist();
      yield* play.expect(Locator.text("Stretch deleted.")).toExist();
      yield* play.expect(button("Delete Dike")).toBeFocused();
      expect(Arr.map(server.stretches, ({ id }) => id)).toStrictEqual([dike.id]);
      yield* play.click(button("Delete Dike"));
      yield* play.click(button("Delete stretch"));
      yield* play.expect(heading("Dike", 2)).toBeAbsent();
      yield* play.expect(button("New stretch")).toBeFocused();
    }),
  );

  editTest(
    "asks again when another device changed the stretch before the delete",
    "/prepare",
    (play, server) =>
      Effect.gen(function* () {
        yield* toStretches(play);
        yield* play.click(button(`Delete ${hill.name}`));
        server.stretches = [{ ...hill, name: "Theirs", changeSeq: 9 }, dike];
        yield* play.click(button("Delete stretch"));
        yield* play.expect(alert).toHaveText("Changed elsewhere");
        yield* play.expect(Locator.text("Delete Theirs?")).toExist();
        expect(server.stretches).toHaveLength(2);
        yield* play.click(button("Delete stretch"));
        yield* play.expect(heading("Dike", 2)).toExist();
        expect(server.stretches).toHaveLength(1);
      }),
  );

  editTest(
    "shows the search for attempts and reads its result without a reload",
    "/prepare",
    (play, server, api) =>
      Effect.gen(function* () {
        const reads = () =>
          Arr.filter(sent(api, "GET"), ({ url }) => url === "http://api.test/stretches").length;
        const status = Locator.and(HtmlLocator.role("status"), Locator.attr("data-matching"));
        yield* toStretches(play);
        yield* play.click(row(/^Dike/u));
        yield* play.expect(status).toHaveText("Searching runs");
        server.stretches = [hill, { ...dike, attempts: hill.attempts, matching: "done" }];
        yield* TestClock.adjust("5 seconds");
        yield* TestHost.settle;
        yield* play.expect(status).toHaveText("");
        yield* play.expect(heading("Attempts (2 in 90 days)", 3)).toExist();
        const done = reads();
        yield* TestClock.adjust("30 seconds");
        yield* TestHost.settle;
        expect(reads()).toBe(done);
      }),
  );

  editTest("shows a flat stretch without a sign, and one attempt as one", "/prepare", (play) =>
    Effect.gen(function* () {
      yield* toStretches(play);
      yield* play.expect(row(/^Dike.* 1 attempt(?!s)/u)).toExist();
      yield* play.click(row(/^Dike/u));
      yield* play.expect(Locator.text("1.20 km, 0 m, 0.0% avg")).toExist();
    }),
  );
});

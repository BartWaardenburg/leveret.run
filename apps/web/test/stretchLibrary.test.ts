/** The ground, the filter and the archive of the Personal Stretches. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { PersonalStretch } from "@leveret/contract/Stretches";
import { encodePolyline } from "@leveret/models/Route";
import { reedRhythmStyle } from "@leveret/ui/styles";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  bodiesOf,
  sampleRoute,
  sampleSettings,
  sampleStretch,
  sent,
} from "./apiFake.ts";
import { type LibraryServer, libraryServer } from "./libraryFake.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const heading = (name: string) => HtmlLocator.role("heading", { name });
const image = (name: string | RegExp) => HtmlLocator.role("img", { name });
const elevation = HtmlLocator.role("region", { name: "Elevation profile" });
const values = HtmlLocator.role("table", { name: "Elevation values" });
const axis = Locator.className("rr-builder-plot-x");
const list = HtmlLocator.role("region", { name: "Personal stretches" });
const rows = Locator.inside(list, Locator.className("rr-prep-stretch-row"));

const notice = Locator.className("rr-status");

const LINE = encodePolyline([
  { lat: 52.358, lon: 4.868 },
  { lat: 52.362, lon: 4.87 },
  { lat: 52.366, lon: 4.868 },
]);

const climb: PersonalStretch = {
  ...sampleStretch,
  id: "stretch_climb",
  name: "Bridge climb",
  elevationGainM: 34,
  avgGradePct: 2.8,
  matching: "done",
  line: LINE,
  elevation: { distanceM: [0, 400, 800, 1200], elevationM: [2.2, 4, 28, 36] },
  changeSeq: 9,
};
const flat: PersonalStretch = {
  ...sampleStretch,
  id: "stretch_flat",
  name: "Canal straight",
  elevationGainM: 0,
  avgGradePct: 0,
  line: LINE,
  matching: "done",
  changeSeq: 8,
};
const descent: PersonalStretch = {
  ...climb,
  id: "stretch_descent",
  name: "Bridge descent",
  elevationGainM: 0,
  avgGradePct: -2.8,
  changeSeq: 7,
};
const hills: PersonalStretch = {
  ...climb,
  id: "stretch_hills",
  name: "Dune loop",
  elevationGainM: 30,
  avgGradePct: 0,
  changeSeq: 6,
};
const old: PersonalStretch = {
  ...flat,
  id: "stretch_old",
  name: "Old lap",
  archivedAt: 1_796_000_000_000,
  changeSeq: 5,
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
  yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
  return play;
});

type Play = Effect.Success<typeof open>;

const stretchTest = <E>(
  name: string,
  stretches: ReadonlyArray<PersonalStretch>,
  test: (
    play: Play,
    server: LibraryServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  settings: Partial<typeof sampleSettings> = {},
): void => {
  const server = libraryServer();
  server.routes = [sampleRoute];
  server.stretches = stretches;
  server.settings = { ...sampleSettings, ...settings };
  const api = apiRoutes(server.answers);
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(
    Layer.provideMerge(testProbe),
    Layer.provideMerge(TestHtmlHost.layer()),
    Layer.provideMerge(TestHost.layer({ flush: "queued" })),
  );
  layer(services, { buildPerTest: true })((test_) => {
    test_.effect(name, () => Effect.flatMap(open, (play) => test(play, server, api)));
  });
};

/** The legend of the grade bands. */
const bands = image("Grade: Under -5%, -5 to -2%, -2 to 2%, 2 to 5%, Over 5%");

describe("the ground of a stretch", () => {
  stretchTest("shows the line on a map and the profile with its values", [climb], (play) =>
    Effect.gen(function* () {
      yield* play.expect(heading("Map")).toExist();
      yield* play.expect(image("Bridge climb map")).toExist();
      yield* play.expect(image("Elevation from 2 to 36 m over 1.20 km")).toExist();
      yield* play.expect(axis).toHaveText("0 km0.51");
      yield* play.expect(values).toHaveText("Gain mGrade %Low mHigh m342.8236");
      yield* play.expect(Locator.inside(elevation, bands)).toExist();
    }),
  );

  stretchTest(
    "shows the distance of the profile in miles",
    [climb],
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(image("Elevation from 2 to 36 m over 0.75 mi")).toExist();
        yield* play.expect(axis).toHaveText("0 mi0.20.40.6");
      }),
    { distanceUnit: "mi" },
  );

  for (const [lengthM, ticks] of [
    [600, "0 km0.20.40.6"],
    [100, "0 km0.020.040.060.080.1"],
    [30, "0 km0.010.020.03"],
    [5000, "0 km12345"],
  ] as const) {
    stretchTest(
      `has a tick at each step to the end of ${lengthM} m`,
      [{ ...climb, elevation: { distanceM: [0, lengthM], elevationM: [2, 4] } }],
      (play) => play.expect(axis).toHaveText(ticks),
    );
  }

  stretchTest("shows a dash without a profile, and no gain", [flat], (play) =>
    Effect.gen(function* () {
      yield* play.expect(image("Canal straight map")).toExist();
      yield* play.expect(elevation).toHaveText("Elevation profile-");
      yield* play.expect(values).toBeAbsent();
      yield* play.expect(Locator.text("1.20 km, +0 m, 0.0% avg")).toBeAbsent();
    }),
  );

  stretchTest(
    "shows the saved route when the stretch has no line of its own",
    [{ ...sampleStretch, routeId: sampleRoute.id }],
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(heading(`Route: ${sampleRoute.name}`)).toExist();
        yield* play.expect(image(`${sampleRoute.name} map`)).toExist();
      }),
  );

  stretchTest("has no map without a line and without a route", [sampleStretch], (play) =>
    Effect.gen(function* () {
      yield* play.expect(image(/ map$/u)).toBeAbsent();
      yield* play.expect(elevation).toHaveText("Elevation profile-");
    }),
  );

  it("clips the live map to the corners of its box", () => {
    expect(reedRhythmStyle).toMatch(/\.rr-prep-stretch-route \.rr-map \{[^}]*overflow: hidden;/u);
  });
});

describe("the filter of the stretches", () => {
  const all = [climb, flat, descent, hills];

  stretchTest("shows the climbs, the flat stretches, and all of them again", all, (play) =>
    Effect.gen(function* () {
      yield* play.expect(rows).toHaveCount(4);
      yield* play.click(button("Climbs"));
      yield* play.expect(button("Climbs")).toHaveAttribute("aria-pressed", "true");
      yield* play.expect(rows).toHaveCount(1);
      yield* play.expect(rows).toHaveText(/^Bridge climb/u);
      yield* play.click(button("Flat"));
      yield* play.expect(rows).toHaveCount(1);
      yield* play.expect(rows).toHaveText(/^Canal straight/u);
      yield* play.expect(HtmlLocator.role("article", { name: "Canal straight" })).toExist();
      yield* play.click(button("All"));
      yield* play.expect(rows).toHaveCount(4);
    }),
  );

  stretchTest("tells that no stretch has the terrain, and shows no detail", [flat], (play) =>
    Effect.gen(function* () {
      yield* play.click(button("Climbs"));
      yield* play.expect(Locator.text("No climbs.")).toExist();
      yield* play.expect(HtmlLocator.role("article")).toBeAbsent();
    }),
  );
});

describe("the archive of the stretches", () => {
  stretchTest("hides the archived stretches until the runner asks", [climb, old], (play) =>
    Effect.gen(function* () {
      yield* play.expect(rows).toHaveCount(1);
      yield* play.expect(Locator.text("1 archived: Old lap")).toExist();
      const show = button("Show archived stretches");
      yield* play.expect(show).toHaveAttribute("aria-expanded", "false");
      yield* play.click(show);
      yield* play.expect(rows).toHaveCount(2);
      const hide = button("Hide archived stretches");
      yield* play.expect(hide).toHaveAttribute("aria-expanded", "true");
      yield* play.click(button(/^Old lap/u));
      yield* play.expect(button("Unarchive Old lap")).toExist();
      yield* play.click(hide);
      yield* play.expect(HtmlLocator.role("article", { name: "Bridge climb" })).toExist();
    }),
  );

  stretchTest(
    "archives the chosen stretch from the shown version, and takes it back",
    [climb, flat],
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Archive Bridge climb"));
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Stretch archived.")).toExist();
        yield* play.expect(rows).toHaveCount(1);
        yield* play.expect(button("Archive Canal straight")).toBeFocused();
        yield* play.click(button("Show archived stretches"));
        yield* play.click(button(/^Bridge climb/u));
        yield* play.click(button("Unarchive Bridge climb"));
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Stretch unarchived.")).toExist();
        yield* play.expect(button("Archive Bridge climb")).toBeFocused();
        yield* play.expect(button("Show archived stretches")).toBeAbsent();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { archived: true, baseChangeSeq: 9 },
          { archived: false, baseChangeSeq: 10 },
        ]);
        expect(Arr.map(server.stretches, ({ archivedAt }) => archivedAt)).toEqual([
          undefined,
          undefined,
        ]);
      }),
  );

  stretchTest("moves the focus to the new stretch button after the last stretch", [climb], (play) =>
    Effect.gen(function* () {
      yield* play.click(button("Archive Bridge climb"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("All stretches are archived.")).toExist();
      yield* play.expect(button("New stretch")).toBeFocused();
    }),
  );

  for (const [action, clicks] of [
    ["archive", ["Archive Bridge climb"]],
    ["delete", ["Delete Bridge climb", "Delete stretch"]],
  ] as const) {
    stretchTest(
      `moves the focus to the open form after the ${action} of the last stretch`,
      [climb],
      (play) =>
        Effect.gen(function* () {
          yield* play.click(button("New stretch"));
          yield* Effect.forEach(clicks, (name) => play.click(button(name)));
          yield* TestHost.settle;
          yield* play.expect(rows).toHaveCount(0);
          yield* play.expect(HtmlLocator.role("textbox", { name: "Name" })).toBeFocused();
        }),
    );
  }

  stretchTest(
    "keeps the stretch in the list when another device changed it",
    [climb],
    (play, server) =>
      Effect.gen(function* () {
        server.stretches = [{ ...climb, name: "Theirs", changeSeq: 12 }];
        yield* play.click(button("Archive Bridge climb"));
        yield* TestHost.settle;
        yield* play.expect(notice).toHaveText(/^Stretch not archived: /u);
        yield* play.expect(button("Archive Theirs")).toExist();
      }),
  );
});

/** The writes that lose their answer, repeat, or meet a change of another tab. */
import { describe, expect, layer } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  bodiesOf,
  posted,
  prepareRoutes,
  samplePlan,
  sampleRoute,
  sampleRun,
  sent,
  urlsOf,
} from "./apiFake.ts";
import { type LibraryServer, libraryServer } from "./libraryFake.ts";
import { type PlanServer, planServer, workoutOf } from "./planFake.ts";

const NO_ANSWER = "Leveret does not answer.";
const button = (name: string) => HtmlLocator.role("button", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const alert = HtmlLocator.role("alert");
const noTime = TestClock.adjust("30 seconds");

const open = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* TestHost.settle;
  return play;
});

type Play = Effect.Success<typeof open>;

const services = (url: string, api: ApiFake) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

const MORNING = Date.UTC(2026, 11, 22, 10);

const planTest = <E>(
  name: string,
  setUp: (server: PlanServer) => void,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  now = MORNING,
): void => {
  const server = planServer([]);
  setUp(server);
  const api = apiRoutes({ ...prepareRoutes, ...server.routes });
  layer(services("/plan", api), { buildPerTest: true })((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(now);
        yield* test(yield* open, server, api);
      }),
    );
  });
};

const libraryTest = <E>(
  name: string,
  url: string,
  test: (
    play: Play,
    server: LibraryServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  answers: Parameters<typeof apiRoutes>[0] = {},
): void => {
  const server = libraryServer();
  const api = apiRoutes({ ...server.answers, ...answers });
  layer(services(url, api), { buildPerTest: true })((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(MORNING);
        yield* test(yield* open, server, api);
      }),
    );
  });
};

describe("the first save of a plan", () => {
  const other: TrainingPlan = { ...samplePlan, revision: 1 };

  planTest(
    "never replaces the plan that another tab stored a moment before it",
    (server) => {
      server.plan = null;
    },
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Add goal"));
        yield* play.type(HtmlLocator.label("Race"), "Mine");
        yield* play.change(HtmlLocator.label("Race date"), "2027-04-11");
        yield* play.type(HtmlLocator.label("Target time"), "0:45:00");
        const reads = sent(api, "GET").length;
        // The other tab stores its plan after each read and before the write.
        server.beforeWrite = () => {
          server.plan = other;
        };
        yield* play.click(button("Save goal"));
        yield* play.expect(region("Changed elsewhere")).toExist();
        expect(server.plan).toStrictEqual(other);
        expect(yield* bodiesOf(sent(api, "PUT"))).toMatchObject([{ baseRevision: 0 }]);
        const before = Arr.takeWhile(Arr.drop(api.requests, 0), ({ method }) => method !== "PUT");
        expect(Arr.filter(before, ({ method }) => method === "GET")).toHaveLength(reads);
      }),
  );
});

describe("a workout for today", () => {
  const withWorkouts = (server: PlanServer): void => {
    server.candidates = [
      {
        source: { type: "template", templateId: "easy", values: {} },
        workout: workoutOf("easy"),
        steps: [],
        rule: "test",
        totals: { seconds: 2700, distanceM: 8000, load: 45 },
      },
    ];
  };
  const add = button(`Add ${workoutOf("easy").name}`);
  const today = region("Today");
  const batches = (api: ApiFake): number =>
    Arr.filter(urlsOf(posted(api)), Str.endsWith("/batch")).length;

  planTest(
    "is not added two times while the week does not load",
    withWorkouts,
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.expect(add).toExist();
        server.weekHangs = true;
        yield* play.click(add);
        yield* noTime;
        const added = button(`Added ${workoutOf("easy").name}`);
        yield* play.expect(Locator.and(added, Locator.attr("disabled", ""))).toExist();
        yield* play.expect(add).toBeAbsent();
        yield* noTime;
        expect(batches(api)).toBe(1);
        expect(server.runs).toHaveLength(1);
      }),
  );

  planTest(
    "is stored one time when the server kept the first request in silence",
    (server) => {
      withWorkouts(server);
      server.next = "stores in silence";
    },
    (play, server, api) =>
      Effect.gen(function* () {
        server.weekHangs = true;
        yield* play.click(add);
        yield* noTime;
        yield* play.expect(Locator.inside(today, alert)).toHaveText(new RegExp(NO_ANSWER, "u"));
        yield* play.click(Locator.inside(today, button("Retry")));
        expect(batches(api)).toBe(2);
        expect(server.runs).toHaveLength(1);
      }),
  );

  const LATE = Date.UTC(2026, 11, 22, 23, 59, 45);

  planTest(
    "of yesterday is refused after midnight, and the card loads again",
    withWorkouts,
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.expect(add).toExist();
        const reads = Arr.filter(urlsOf(posted(api)), Str.endsWith("/today")).length;
        yield* TestClock.setTime(LATE + 20_000);
        yield* play.click(add);
        yield* TestHost.settle;
        expect(server.runs).toHaveLength(0);
        const read = Arr.filter(posted(api), ({ url }) => Str.endsWith("/today")(url));
        expect(read.length).toBe(reads + 1);
        expect(read[read.length - 1]?.body).toContain("2026-12-23");
      }),
    LATE,
  );

  planTest(
    "of yesterday is refused on Retry after midnight",
    (server) => {
      withWorkouts(server);
      server.next = "fails";
    },
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(add);
        yield* play.expect(Locator.inside(today, button("Retry"))).toExist();
        yield* TestClock.setTime(LATE + 20_000);
        yield* play.click(Locator.inside(today, button("Retry")));
        yield* TestHost.settle;
        expect(server.runs).toHaveLength(0);
        yield* play.expect(Locator.inside(today, button("Retry"))).toBeAbsent();
      }),
    LATE,
  );
});

describe("the open goal form", () => {
  planTest(
    "keeps its draft, because no other change of the plan can start",
    () => undefined,
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(button("Preview change"));
        yield* play.click(button("Edit goal"));
        yield* play.type(HtmlLocator.label("Target time"), "1:35:00");
        yield* play
          .expect(Locator.and(button("Apply plan change"), Locator.attr("disabled", "")))
          .toExist();
        yield* play
          .expect(Locator.and(button("Build plan"), Locator.attr("disabled", "")))
          .toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Target time")))).toBe("1:35:00");
        expect(server.plan).toStrictEqual(samplePlan);
        const form = HtmlLocator.role("form", { name: "Race goal" });
        yield* play.click(Locator.inside(form, button("Cancel")));
        yield* play
          .expect(Locator.and(button("Apply plan change"), Locator.attr("disabled", "")))
          .toBeAbsent();
      }),
  );
});

describe("the edit of a run", () => {
  const url = `/runs/${sampleRun.id}`;
  const title = HtmlLocator.label("Title");
  const saved = HtmlLocator.role("status");
  const versions = HtmlLocator.role("table", { name: "Run versions" });
  const edit = (play: Play, text: string) =>
    Effect.gen(function* () {
      yield* play.click(button("Edit run"));
      yield* play.type(title, text);
      yield* play.click(button("Save changes"));
    });

  libraryTest("does not overwrite a newer title on a retry", url, (play, server) =>
    Effect.gen(function* () {
      server.next = "stores in silence";
      yield* edit(play, "A");
      yield* noTime;
      yield* play.expect(alert).toHaveText(NO_ANSWER);
      server.run = { ...server.run, title: "B", changeSeq: server.run.changeSeq + 1 };
      yield* play.click(button("Save changes"));
      yield* play.expect(versions).toHaveText(/TitleAB/u);
      expect(server.run.title).toBe("B");

      yield* play.click(button("Use newer values"));
      yield* play.expect(versions).toBeAbsent();
      expect(server.run.title).toBe("B");
    }),
  );

  libraryTest("stores the value of the runner after the choice for it", url, (play, server) =>
    Effect.gen(function* () {
      yield* play.click(button("Edit run"));
      yield* play.type(title, "A");
      server.run = { ...server.run, title: "B", changeSeq: server.run.changeSeq + 1 };
      yield* play.click(button("Save changes"));
      yield* play.expect(versions).toExist();
      yield* play.click(button("Use my change"));
      yield* play.expect(saved).toHaveText("Run saved.");
      yield* play.expect(button("Edit run")).toBeFocused();
      expect(server.run.title).toBe("A");
    }),
  );

  libraryTest("goes again by itself when only the number changed", url, (play, server, api) =>
    Effect.gen(function* () {
      const { changeSeq } = server.run;
      yield* play.click(button("Edit run"));
      yield* play.type(title, "A");
      server.run = { ...server.run, load: 77, changeSeq: changeSeq + 5 };
      yield* play.click(button("Save changes"));
      yield* play.expect(saved).toHaveText("Run saved.");
      expect(server.run).toMatchObject({ title: "A", load: 77 });
      expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
        { title: "A", baseChangeSeq: changeSeq },
        { title: "A", baseChangeSeq: changeSeq + 5 },
      ]);
    }),
  );
});

describe("a new item of the library", () => {
  const line = [
    { lat: 52.358, lon: 4.868 },
    { lat: 52.367, lon: 4.868 },
  ];
  const builder = {
    "GET /routes/router": { status: 200, body: { version: 1, configured: true, state: "ready" } },
    "POST /routes/snap": {
      status: 200,
      body: {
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
      },
    },
  };

  libraryTest(
    "is one route when the library does not show the first save yet",
    "/prepare/routes/new",
    (play, server) =>
      Effect.gen(function* () {
        const map = HtmlLocator.role("application", { name: "Route map" });
        yield* play.keydown(map, "Enter");
        yield* play.keydown(map, "Enter");
        yield* TestClock.adjust("300 millis");
        yield* TestHost.settle;
        server.fresh = false;
        server.next = "stores in silence";
        yield* play.click(button("Save route"));
        yield* noTime;
        yield* play.expect(Locator.text(NO_ANSWER)).toExist();
        yield* play.click(button("Save route"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Route saved: New route");
        expect(server.routes).toHaveLength(1);
      }),
    builder,
  );

  libraryTest("is one shoe after a lost answer", "/settings", (play, server) =>
    Effect.gen(function* () {
      const form = HtmlLocator.role("form", { name: "Add shoe" });
      yield* play.click(HtmlLocator.role("tab", { name: "Shoes" }));
      yield* play.click(button("Add shoe"));
      yield* play.type(HtmlLocator.label("Brand"), "Brand");
      yield* play.type(HtmlLocator.label("Model"), "Model");
      server.next = "stores in silence";
      const store = Locator.inside(form, Locator.attr("type", "submit"));
      yield* play.click(store);
      yield* noTime;
      yield* play.expect(Locator.inside(form, alert)).toHaveText(NO_ANSWER);
      yield* play.click(store);
      yield* play.expect(form).toBeAbsent();
      expect(server.shoes).toHaveLength(1);
    }),
  );
});

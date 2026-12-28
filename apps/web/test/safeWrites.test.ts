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

  libraryTest("stays open until the answer, because its save goes on", url, (play, server) =>
    Effect.gen(function* () {
      const others = Arr.map(["Cancel", "Edit run", "Delete run"], button);
      server.writeDelay = 5000;
      yield* edit(play, "A");
      yield* Effect.forEach(others, (other) => play.expect(other).toBeDisabled());
      yield* TestClock.adjust("6 seconds");
      yield* play.expect(saved).toHaveText("Run saved.");
      yield* play.expect(title).toBeAbsent();
      yield* play.expect(button("Edit run")).toBeFocused();

      server.writeDelay = 0;
      yield* edit(play, "B");
      yield* play.expect(title).toBeAbsent();
      expect(server.run.title).toBe("B");
    }),
  );

  libraryTest("closes on Cancel after a failure", url, (play, server) =>
    Effect.gen(function* () {
      server.next = "never arrives";
      yield* edit(play, "A");
      yield* noTime;
      yield* play.expect(alert).toHaveText(NO_ANSWER);
      yield* play.click(button("Cancel"));
      yield* play.expect(title).toBeAbsent();
      yield* play.expect(alert).toBeAbsent();
    }),
  );

  describe("before the page has read the saved run again", () => {
    const heading = (name: string) => HtmlLocator.role("heading", { name, level: 1 });
    const saveTitle = (play: Play, server: LibraryServer) =>
      Effect.gen(function* () {
        server.readDelay = 60_000;
        yield* edit(play, "A");
        yield* play.expect(saved).toHaveText("Run saved.");
      });

    libraryTest("starts the next edit from the saved run", url, (play, server, api) =>
      Effect.gen(function* () {
        const { changeSeq } = server.run;
        yield* saveTitle(play, server);
        yield* play.expect(heading("A")).toExist();
        expect(play.root.head().title).toBe("Leveret: A");
        yield* play.click(button("Edit run"));
        yield* play.expect(title).toHaveValue("A");
        yield* play.type(title, "B");
        yield* play.click(button("Save changes"));
        yield* play.expect(versions).toBeAbsent();
        yield* play.expect(heading("B")).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { title: "A", baseChangeSeq: changeSeq },
          { title: "B", baseChangeSeq: changeSeq + 1 },
        ]);
      }),
    );

    libraryTest("starts the next edit after a repeat of a lost save", url, (play, server, api) =>
      Effect.gen(function* () {
        const { changeSeq } = server.run;
        server.next = "stores in silence";
        server.readDelay = 60_000;
        yield* edit(play, "A");
        yield* noTime;
        yield* play.expect(alert).toHaveText(NO_ANSWER);
        // The read of the repeated save ends before each read of the page.
        server.readDelay = 1000;
        yield* play.click(button("Save changes"));
        yield* TestClock.adjust("1 second");
        yield* play.expect(heading("A")).toExist();
        yield* edit(play, "B");
        yield* play.expect(heading("B")).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { title: "A", baseChangeSeq: changeSeq },
          { title: "A", baseChangeSeq: changeSeq },
          { title: "B", baseChangeSeq: changeSeq + 1 },
        ]);
      }),
    );

    libraryTest("starts the next edit from the newer run of a conflict", url, (play, server, api) =>
      Effect.gen(function* () {
        const { changeSeq } = server.run;
        server.run = { ...server.run, title: "B", changeSeq: changeSeq + 1 };
        server.readDelay = 1000;
        yield* edit(play, "A");
        yield* TestClock.adjust("1 second");
        yield* play.expect(versions).toHaveText(/TitleAB/u);
        yield* play.click(button("Use newer values"));
        yield* play.expect(heading("B")).toExist();
        yield* edit(play, "C");
        yield* play.expect(heading("C")).toExist();
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { title: "A", baseChangeSeq: changeSeq },
          { title: "C", baseChangeSeq: changeSeq + 1 },
        ]);
      }),
    );

    libraryTest("deletes the saved run", url, (play, server, api) =>
      Effect.gen(function* () {
        const { changeSeq } = server.run;
        const question = HtmlLocator.role("dialog", { name: "Delete run" });
        yield* saveTitle(play, server);
        yield* play.click(button("Delete run"));
        yield* play.click(Locator.inside(question, button("Delete run")));
        expect(Arr.map(sent(api, "DELETE"), ({ query }) => query)).toStrictEqual([
          `baseChangeSeq=${changeSeq + 1}`,
        ]);
      }),
    );
  });

  libraryTest("shows a later change of another device after a save", url, (play, server) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* edit(play, "A");
      server.run = { ...server.run, title: "B", changeSeq: server.run.changeSeq + 1 };
      yield* TestClock.adjust("1 second");
      yield* play.expect(HtmlLocator.role("heading", { name: "B", level: 1 })).toExist();
      yield* play.click(button("Edit run"));
      yield* play.expect(title).toHaveValue("B");
    }),
  );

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

  libraryTest("is one stretch after a lost answer", "/prepare", (play, server) =>
    Effect.gen(function* () {
      yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
      yield* play.click(button("New stretch"));
      yield* play.type(HtmlLocator.label("Name"), "Hill");
      yield* play.type(HtmlLocator.label("Distance (km)"), "0.65");
      yield* play.type(HtmlLocator.label("Gain (m)"), "18");
      server.next = "stores in silence";
      yield* play.click(button("Save stretch"));
      yield* noTime;
      yield* play.expect(alert).toHaveText(NO_ANSWER);
      yield* play.click(button("Save stretch"));
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved: Hill");
      expect(server.stretches).toHaveLength(1);
    }),
  );

  libraryTest("is one token whose text is lost with its answer", "/settings", (play, server) =>
    Effect.gen(function* () {
      yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
      yield* play.type(HtmlLocator.label("Token name"), "Desk");
      server.next = "stores in silence";
      yield* play.click(button("Create token"));
      yield* noTime;
      yield* play.expect(alert).toHaveText(NO_ANSWER);
      yield* play.click(button("Create token"));
      yield* play.expect(alert).toHaveText("Token Desk exists, its text is lost.");
      yield* play.expect(button("Revoke Desk")).toHaveCount(1);
      expect(server.tokens).toHaveLength(1);

      yield* play.click(button("Create token"));
      yield* play.expect(alert).toBeAbsent();
      expect(server.tokens).toHaveLength(2);
    }),
  );
});

describe("an add form after the runner cancelled a create that waits for its answer", () => {
  /** An add form: where it is, how the runner fills it in, and what the server holds. */
  interface AddForm {
    readonly item: string;
    readonly url: string;
    readonly tab: string;
    readonly add: string;
    readonly name: string;
    readonly label: string;
    /** The other fields that the form needs, with their labels. */
    readonly others: ReadonlyArray<readonly [label: string, text: string]>;
    /** The texts that the page shows after the late answer of a stored "First". */
    readonly says: ReadonlyArray<string>;
    readonly stored: (server: LibraryServer) => ReadonlyArray<string>;
  }
  const forms: ReadonlyArray<AddForm> = [
    {
      item: "shoe",
      url: "/settings",
      tab: "Shoes",
      add: "Add shoe",
      name: "Add shoe",
      label: "Brand",
      others: [["Model", "Model"]],
      says: [],
      stored: ({ shoes }) => Arr.map(shoes, ({ brand }) => brand),
    },
    {
      item: "stretch",
      url: "/prepare",
      tab: "Stretches",
      add: "New stretch",
      name: "New stretch",
      label: "Name",
      others: [
        ["Distance (km)", "0.65"],
        ["Gain (m)", "18"],
      ],
      says: ["Saved: First"],
      stored: ({ stretches }) => Arr.map(stretches, ({ name }) => name),
    },
  ];

  for (const { item, url, tab, add, name, label, others, says, stored } of forms) {
    const form = HtmlLocator.role("form", { name });
    const store = Locator.inside(form, Locator.attr("type", "submit"));
    const failure = Locator.inside(form, alert);
    const pass = (seconds: number) =>
      Effect.andThen(TestClock.adjust(`${seconds} seconds`), TestHost.settle);
    const fill = (play: Play, text: string) =>
      Effect.gen(function* () {
        yield* play.click(button(add));
        yield* play.type(HtmlLocator.label(label), text);
        yield* Effect.forEach(others, ([other, value]) =>
          play.type(HtmlLocator.label(other), value),
        );
      });
    /** Sends "First" with an answer after 5 seconds, and cancels the form at once. */
    const cancelFirst = (play: Play, server: LibraryServer) =>
      Effect.gen(function* () {
        yield* play.click(HtmlLocator.role("tab", { name: tab }));
        yield* fill(play, "First");
        server.writeDelay = 5000;
        yield* play.click(store);
        server.writeDelay = 0;
        yield* play.click(Locator.inside(form, button("Cancel")));
        yield* play.expect(form).toBeAbsent();
      });

    libraryTest(
      `keeps the ${item} that the runner types when the answer comes`,
      url,
      (play, server) =>
        Effect.gen(function* () {
          yield* cancelFirst(play, server);
          yield* fill(play, "Second");
          yield* pass(6);
          yield* play.expect(HtmlLocator.label(label)).toHaveValue("Second");
          expect(stored(server)).toStrictEqual(["First"]);
        }),
    );

    libraryTest(
      `leaves the closed form and the focus when the ${item} is stored`,
      url,
      (play, server) =>
        Effect.gen(function* () {
          yield* cancelFirst(play, server);
          const elsewhere = HtmlLocator.role("tab", { name: tab });
          yield* play.focus(elsewhere);
          yield* pass(6);
          expect(stored(server)).toStrictEqual(["First"]);
          yield* play.expect(form).toBeAbsent();
          yield* play.expect(elsewhere).toBeFocused();
          yield* Effect.forEach(says, (text) =>
            play.expect(HtmlLocator.role("status")).toHaveText(text),
          );
        }),
    );

    libraryTest(`shows no failure of the ${item} in the next form`, url, (play, server) =>
      Effect.gen(function* () {
        server.next = "never arrives";
        yield* cancelFirst(play, server);
        yield* fill(play, "Second");
        const held = Locator.inside(form, button("Cancel"));
        yield* play.focus(held);
        yield* noTime;
        yield* play.expect(failure).toBeAbsent();
        yield* play.expect(held).toBeFocused();
      }),
    );

    libraryTest(`stays closed and empty when the ${item} gets no answer`, url, (play, server) =>
      Effect.gen(function* () {
        server.next = "never arrives";
        yield* cancelFirst(play, server);
        yield* noTime;
        yield* play.expect(form).toBeAbsent();
        yield* play.click(button(add));
        yield* play.expect(failure).toBeAbsent();
      }),
    );

    libraryTest(`stores the next ${item} one time after a lost answer`, url, (play, server) =>
      Effect.gen(function* () {
        yield* cancelFirst(play, server);
        yield* fill(play, "Second");
        server.next = "stores in silence";
        yield* play.click(store);
        yield* noTime;
        yield* play.expect(failure).toHaveText(NO_ANSWER);
        yield* play.click(store);
        yield* play.expect(form).toBeAbsent();
        expect(stored(server)).toStrictEqual(["First", "Second"]);
      }),
    );

    libraryTest(
      `stores the same ${item} one time when the runner sends it again`,
      url,
      (play, server) =>
        Effect.gen(function* () {
          yield* cancelFirst(play, server);
          yield* fill(play, "First");
          server.next = "stores in silence";
          yield* play.click(store);
          yield* noTime;
          yield* play.expect(failure).toHaveText(NO_ANSWER);
          yield* play.click(store);
          yield* play.expect(form).toBeAbsent();
          expect(stored(server)).toStrictEqual(["First"]);
        }),
    );

    libraryTest(`stores an equal ${item} after the answer`, url, (play, server) =>
      Effect.gen(function* () {
        yield* cancelFirst(play, server);
        yield* pass(6);
        yield* fill(play, "First");
        yield* play.click(store);
        yield* play.expect(form).toBeAbsent();
        yield* play.expect(button(add)).toBeFocused();
        expect(stored(server)).toStrictEqual(["First", "First"]);
      }),
    );
  }
});

describe("a form that waits for the answer of its save", () => {
  type Steps = ReturnType<Play["click"]>;

  /** A form: how the runner opens it, its text field, its button, and the name that the server holds. */
  interface SentForm {
    readonly item: string;
    readonly url: string;
    readonly open: (play: Play) => Steps;
    readonly field: Locator.Locator;
    /** Makes a choice of the form, and checks that the form does not take it. */
    readonly choose?: (play: Play) => Steps;
    readonly save: string;
    readonly stored: (server: LibraryServer) => string | null | undefined;
  }
  const tab = (name: string) => HtmlLocator.role("tab", { name });
  const inForm = (name: string, label: string) =>
    Locator.inside(HtmlLocator.role("form", { name }), HtmlLocator.label(label));
  /** Clicks the button of a run family in the shoe form, and checks if it is on. */
  const pressFamily = (play: Play, name: string, on: "true" | "false"): Steps => {
    const family = Locator.inside(HtmlLocator.role("form", { name: "Add shoe" }), button(name));
    return Effect.andThen(
      play.click(family),
      play.expect(family).toHaveAttribute("aria-pressed", on),
    );
  };
  const forms: ReadonlyArray<SentForm> = [
    {
      item: "shoe",
      url: "/settings",
      open: (play) =>
        Effect.gen(function* () {
          yield* play.click(tab("Shoes"));
          yield* play.click(button("Add shoe"));
          yield* play.type(HtmlLocator.label("Model"), "Model");
          yield* pressFamily(play, "Long", "true");
        }),
      field: inForm("Add shoe", "Brand"),
      choose: (play) => pressFamily(play, "Easy", "false"),
      save: "Add shoe",
      stored: ({ shoes }) => shoes[0]?.brand,
    },
    {
      item: "stretch",
      url: "/prepare",
      open: (play) =>
        Effect.gen(function* () {
          yield* play.click(tab("Stretches"));
          yield* play.click(button("New stretch"));
          yield* play.type(HtmlLocator.label("Distance (km)"), "0.65");
          yield* play.type(HtmlLocator.label("Gain (m)"), "18");
        }),
      field: inForm("New stretch", "Name"),
      save: "Save stretch",
      stored: ({ stretches }) => stretches[0]?.name,
    },
    {
      item: "token",
      url: "/settings",
      open: (play) => play.click(tab("Account")),
      field: HtmlLocator.label("Token name"),
      choose: (play) => {
        const scope = HtmlLocator.role("switch", { name: "Write plan" });
        return Effect.andThen(
          play.change(scope, { checked: true }),
          play.expect(scope).toBeChecked(false),
        );
      },
      save: "Create token",
      stored: ({ tokens }) => tokens[0]?.label,
    },
    {
      item: "run title",
      url: `/runs/${sampleRun.id}`,
      open: (play) => play.click(button("Edit run")),
      field: HtmlLocator.label("Title"),
      choose: (play) => {
        const race = HtmlLocator.label("Race");
        const marked = Locator.inside(race, HtmlLocator.role("option", { name: "No" }));
        // A browser puts the options back, the test host keeps the value of the event.
        return Effect.andThen(
          play.change(race, "yes"),
          Effect.sync(() => expect(play.root.get(marked).props?.selected).toBe(true)),
        );
      },
      save: "Save changes",
      stored: ({ run }) => run.title,
    },
  ];

  for (const { item, url, open: openForm, field, choose, save, stored } of forms) {
    libraryTest(`keeps the ${item} as sent`, url, (play, server) =>
      Effect.gen(function* () {
        yield* openForm(play);
        yield* play.type(field, "First");
        server.writeDelay = 5000;
        yield* play.click(button(save));
        yield* play.type(field, "Second");
        yield* play.expect(field).toHaveValue("First");
        if (choose !== undefined) {
          yield* choose(play);
        }
        yield* TestClock.adjust("6 seconds");
        yield* TestHost.settle;
        expect(stored(server)).toBe("First");
      }),
    );

    libraryTest(`takes another ${item} after a failure`, url, (play, server) =>
      Effect.gen(function* () {
        yield* openForm(play);
        yield* play.type(field, "First");
        server.next = "never arrives";
        yield* play.click(button(save));
        yield* noTime;
        yield* play.type(field, "Second");
        yield* play.click(button(save));
        yield* TestHost.settle;
        expect(stored(server)).toBe("Second");
      }),
    );
  }
});

describe("a change of the settings", () => {
  const unit = (name: string) =>
    Locator.inside(HtmlLocator.role("group", { name: "Distance" }), button(name));
  const elsewhere = (server: LibraryServer, patch: Partial<LibraryServer["settings"]>): void => {
    server.settings = {
      ...server.settings,
      ...patch,
      changeSeq: server.settings.changeSeq + 1,
    };
  };

  libraryTest("goes on top of a change of another value", "/settings", (play, server, api) =>
    Effect.gen(function* () {
      const { changeSeq } = server.settings;
      elsewhere(server, { tempUnit: "f" });
      yield* play.click(unit("mi"));
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings).toMatchObject({ distanceUnit: "mi", tempUnit: "f" });
      expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
        { distanceUnit: "mi", baseChangeSeq: changeSeq },
        { distanceUnit: "mi", baseChangeSeq: changeSeq + 1 },
      ]);
    }),
  );

  libraryTest("does not replace a newer choice of the same value", "/settings", (play, server) =>
    Effect.gen(function* () {
      const smoothing = HtmlLocator.role("group", { name: "Power smoothing" });
      elsewhere(server, { powerSmoothingSec: 3 });
      yield* play.click(Locator.inside(smoothing, button("30s")));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.settings.powerSmoothingSec).toBe(3);
      yield* play
        .expect(Locator.inside(smoothing, button("3s")))
        .toHaveAttribute("aria-pressed", "true");
      yield* play.click(Locator.inside(smoothing, button("30s")));
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings.powerSmoothingSec).toBe(30);
    }),
  );

  /** Lets the answer arrive of a write that takes one second. */
  const nextAnswer = Effect.andThen(TestClock.adjust("1 second"), TestHost.settle);

  libraryTest("keeps the order of quick choices", "/settings", (play, server, api) =>
    Effect.gen(function* () {
      server.writeDelay = 1000;
      yield* play.click(unit("mi"));
      yield* play.click(unit("km"));
      yield* play.click(unit("mi"));
      // Each choice after the first one conflicts with the one before it, and goes again.
      yield* Effect.repeat(nextAnswer, { times: 4 });
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings.distanceUnit).toBe("mi");
      const units = Arr.map(["mi", "km", "km", "mi", "mi"], (distanceUnit) => ({ distanceUnit }));
      expect(yield* bodiesOf(sent(api, "PATCH"))).toMatchObject(units);
    }),
  );

  libraryTest("stores two quick choices of different settings", "/settings", (play, server) =>
    Effect.gen(function* () {
      const smoothing = HtmlLocator.role("group", { name: "Power smoothing" });
      server.writeDelay = 1000;
      yield* play.click(unit("mi"));
      yield* play.click(Locator.inside(smoothing, button("30s")));
      yield* Effect.repeat(nextAnswer, { times: 2 });
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings).toMatchObject({ distanceUnit: "mi", powerSmoothingSec: 30 });
    }),
  );

  /** Reads the settings again, as a page does when the runner comes back to it. */
  const comeBack = Effect.gen(function* () {
    yield* TestHost.setVisible(false);
    yield* TestHost.setVisible(true);
    yield* TestHost.settle;
  });

  const smoothingGroup = HtmlLocator.role("group", { name: "Power smoothing" });

  /** Leaves the page during a write and comes back with the history. A typed CP asks a question first. */
  const leaveAndBack = (play: Play, question: "a question" | "no question") =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      yield* router.navigate(AppRoute.Fitness.href());
      yield* TestHost.settle;
      if (question === "a question") {
        yield* play.click(button("Leave"));
      }
      yield* play.expect(smoothingGroup).toBeAbsent();
      yield* router.back;
      yield* TestHost.settle;
      yield* play.expect(smoothingGroup).toExist();
    });

  const smoothing = {
    values: { first: 3, second: 10, third: 30 },
    question: "no question" as const,
    open: () => Effect.void,
    choose: (play: Play, value: number) =>
      play.click(Locator.inside(smoothingGroup, button(`${value}s`))),
    patch: (value: number) => ({
      powerSmoothingSec: value === 3 ? (3 as const) : value === 10 ? (10 as const) : (30 as const),
    }),
  };

  const cpField = HtmlLocator.label("Manual CP (W)");
  const manualCp = {
    values: { first: 300, second: 305, third: 310 },
    question: "a question" as const,
    open: (play: Play, server: LibraryServer) =>
      Effect.gen(function* () {
        elsewhere(server, { cpMode: "manual", manualCpWatts: 280 });
        yield* TestClock.adjust("2 minutes");
        yield* comeBack;
        yield* play.expect(cpField).toHaveValue("280");
      }),
    choose: (play: Play, value: number) =>
      Effect.andThen(play.type(cpField, String(value)), play.click(button("Save CP"))),
    patch: (value: number) => ({ manualCpWatts: value }),
  };

  describe.each([
    ["the smoothing", smoothing],
    ["the manual CP", manualCp],
  ])(
    "of %s after a choice without a confirmation",
    (_, { values, question, open: openPlace, choose, patch }) => {
      const { first, second, third } = values;

      libraryTest("goes on top of a change of another value", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "never arrives";
          yield* choose(play, first);
          yield* choose(play, third);
          elsewhere(server, { tempUnit: "f" });
          yield* noTime;
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject({ ...patch(third), tempUnit: "f" });
        }),
      );

      libraryTest("goes on from an earlier choice that is stored", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.writeDelay = 1000;
          yield* choose(play, first);
          server.writeDelay = 0;
          server.next = "never arrives";
          yield* choose(play, second);
          yield* choose(play, third);
          yield* TestClock.adjust("1 second");
          yield* noTime;
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on from a choice whose answer was lost", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          server.readDelay = 60_000;
          yield* choose(play, first);
          yield* noTime;
          yield* play.expect(alert).toExist();
          expect(server.settings).toMatchObject(patch(first));
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on from the first of two lost choices", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          server.readDelay = 60_000;
          yield* choose(play, first);
          yield* noTime;
          server.next = "never arrives";
          yield* choose(play, second);
          yield* noTime;
          expect(server.settings).toMatchObject(patch(first));
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on from a choice on its way after Back", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          server.readDelay = 60_000;
          yield* choose(play, first);
          yield* leaveAndBack(play, question);
          expect(server.settings).toMatchObject(patch(first));
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("does not wait for an earlier choice after Back", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          server.readDelay = 60_000;
          yield* choose(play, first);
          yield* choose(play, second);
          yield* leaveAndBack(play, question);
          expect(server.settings).toMatchObject(patch(first));
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on from a lost choice after Back", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          server.readDelay = 60_000;
          yield* choose(play, first);
          yield* noTime;
          server.next = "never arrives";
          yield* choose(play, second);
          yield* leaveAndBack(play, question);
          expect(server.settings).toMatchObject(patch(first));
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      /** Stores two quick choices, and the second one waits for its answer. No read gets an answer. */
      const storeTwo = (play: Play, server: LibraryServer) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.writeDelay = 1000;
          yield* choose(play, third);
          yield* choose(play, first);
          yield* nextAnswer;
          // The write of the second choice conflicts with the first one, and goes again.
          server.next = "stores in silence";
          yield* nextAnswer;
          expect(server.settings).toMatchObject(patch(first));
          server.writeDelay = 0;
          server.readDelay = 60_000;
        });

      libraryTest("goes on when only the last answer was lost", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* storeTwo(play, server);
          yield* noTime;
          yield* play.expect(alert).toExist();
          server.readDelay = 0;
          yield* choose(play, second);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(second));
        }),
      );

      libraryTest("goes on from the last of two choices after Back", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* storeTwo(play, server);
          yield* leaveAndBack(play, question);
          server.readDelay = 0;
          yield* choose(play, second);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(second));
        }),
      );

      libraryTest("goes on after a read during the write and Back", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          yield* TestClock.adjust("2 minutes");
          elsewhere(server, { tempUnit: "f" });
          server.writeDelay = 1000;
          yield* choose(play, first);
          yield* comeBack;
          server.next = "stores in silence";
          yield* nextAnswer;
          expect(server.settings).toMatchObject(patch(first));
          server.writeDelay = 0;
          server.readDelay = 60_000;
          yield* leaveAndBack(play, question);
          server.readDelay = 0;
          yield* choose(play, third);
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on from the first of three quick choices", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          server.next = "stores in silence";
          yield* choose(play, first);
          yield* choose(play, second);
          yield* choose(play, third);
          server.next = "never arrives";
          // The first choice fails, and the page reads its value. Then the second one fails.
          yield* TestClock.adjust("20 seconds");
          yield* TestHost.settle;
          expect(server.settings).toMatchObject(patch(first));
          yield* TestClock.adjust("20 seconds");
          yield* TestHost.settle;
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject(patch(third));
        }),
      );

      libraryTest("goes on after a read during the first write", "/settings", (play, server) =>
        Effect.gen(function* () {
          yield* openPlace(play, server);
          yield* TestClock.adjust("2 minutes");
          elsewhere(server, { tempUnit: "f" });
          server.writeDelay = 1000;
          yield* choose(play, first);
          yield* comeBack;
          yield* choose(play, third);
          // Each write conflicts one time, so it needs two answers.
          yield* nextAnswer;
          expect(server.settings).toMatchObject(patch(first));
          yield* nextAnswer;
          yield* nextAnswer;
          yield* nextAnswer;
          yield* play.expect(alert).toBeAbsent();
          expect(server.settings).toMatchObject({ ...patch(third), tempUnit: "f" });
        }),
      );

      libraryTest(
        "does not count a failed choice after newer settings",
        "/settings",
        (play, server) =>
          Effect.gen(function* () {
            yield* openPlace(play, server);
            elsewhere(server, patch(third));
            server.next = "never arrives";
            yield* choose(play, first);
            yield* noTime;
            elsewhere(server, patch(first));
            yield* choose(play, second);
            yield* play.expect(alert).toHaveText("Changed elsewhere");
            expect(server.settings).toMatchObject(patch(first));
          }),
      );

      describe.each(["before", "after"] as const)(
        "with a second one %s newer settings",
        (moment) => {
          libraryTest("does not count the first failed choice", "/settings", (play, server) =>
            Effect.gen(function* () {
              yield* openPlace(play, server);
              elsewhere(server, { tempUnit: "f" });
              server.next = "never arrives";
              yield* choose(play, first);
              if (moment === "before") {
                yield* choose(play, second);
              }
              yield* TestClock.adjust("10 seconds");
              server.next = "never arrives";
              // The first choice fails, so the page reads the settings.
              yield* TestClock.adjust("10 seconds");
              yield* TestHost.settle;
              if (moment === "after") {
                yield* choose(play, second);
              }
              yield* TestClock.adjust("20 seconds");
              yield* play.expect(alert).toHaveText(NO_ANSWER);
              elsewhere(server, patch(first));
              yield* choose(play, third);
              yield* play.expect(alert).toHaveText("Changed elsewhere");
              expect(server.settings).toMatchObject(patch(first));
            }),
          );
        },
      );

      libraryTest(
        "does not count a failed choice next to a later one on its way",
        "/settings",
        (play, server) =>
          Effect.gen(function* () {
            yield* openPlace(play, server);
            server.next = "never arrives";
            server.writeDelay = 1000;
            yield* choose(play, first);
            yield* choose(play, third);
            // The first choice fails, and the page reads the third one before its answer arrives.
            yield* TestClock.adjust("20 seconds");
            yield* TestHost.settle;
            expect(server.settings).toMatchObject(patch(third));
            yield* choose(play, second);
            elsewhere(server, patch(first));
            yield* nextAnswer;
            yield* nextAnswer;
            yield* play.expect(alert).toHaveText("Changed elsewhere");
            expect(server.settings).toMatchObject(patch(first));
          }),
      );

      libraryTest(
        "does not replace the value from before two quick choices",
        "/settings",
        (play, server) =>
          Effect.gen(function* () {
            yield* openPlace(play, server);
            const { powerSmoothingSec, manualCpWatts } = server.settings;
            server.writeDelay = 1000;
            yield* choose(play, first);
            yield* choose(play, third);
            yield* nextAnswer;
            expect(server.settings).toMatchObject(patch(first));
            elsewhere(server, { powerSmoothingSec, manualCpWatts });
            yield* nextAnswer;
            yield* nextAnswer;
            yield* play.expect(alert).toHaveText("Changed elsewhere");
            expect(server.settings).toMatchObject({ powerSmoothingSec, manualCpWatts });
          }),
      );

      libraryTest(
        "does not replace the first value of three quick choices",
        "/settings",
        (play, server) =>
          Effect.gen(function* () {
            yield* openPlace(play, server);
            server.writeDelay = 1000;
            yield* choose(play, third);
            yield* choose(play, first);
            yield* choose(play, second);
            // The write of the second choice conflicts with the first one, so it needs two answers.
            yield* nextAnswer;
            yield* nextAnswer;
            yield* nextAnswer;
            expect(server.settings).toMatchObject(patch(first));
            elsewhere(server, patch(third));
            yield* nextAnswer;
            yield* nextAnswer;
            yield* play.expect(alert).toHaveText("Changed elsewhere");
            expect(server.settings).toMatchObject(patch(third));
          }),
      );

      libraryTest(
        "does not replace a newer choice of an older value",
        "/settings",
        (play, server) =>
          Effect.gen(function* () {
            yield* openPlace(play, server);
            yield* choose(play, first);
            yield* choose(play, second);
            yield* TestHost.settle;
            elsewhere(server, patch(first));
            yield* choose(play, third);
            yield* play.expect(alert).toHaveText("Changed elsewhere");
            expect(server.settings).toMatchObject(patch(first));
          }),
      );
    },
  );

  libraryTest(
    "stores a start CP when another device chose the same CP mode",
    "/fitness",
    (play, server) =>
      Effect.gen(function* () {
        const inCard = (locator: Locator.Locator) => Locator.inside(region("Start CP"), locator);
        elsewhere(server, { cpMode: "manual" });
        yield* play.type(inCard(HtmlLocator.label("Critical power W")), "280");
        yield* play.click(inCard(button("Pod")));
        yield* play.click(inCard(button("Save start CP")));
        yield* play.expect(inCard(Locator.text("Saved"))).toExist();
        expect(server.settings).toMatchObject({ cpMode: "manual", manualCpWatts: 280 });
      }),
    {
      "/fitness": {
        status: 200,
        body: { version: 1, latestCpWatts: null, series: [], cpHistory: [] },
      },
    },
  );

  libraryTest("goes back to the automatic CP after a lost answer", "/settings", (play, server) =>
    Effect.gen(function* () {
      server.next = "stores in silence";
      server.readDelay = 60_000;
      yield* play.click(button("Manual lock"));
      yield* noTime;
      expect(server.settings.cpMode).toBe("manual");
      server.readDelay = 0;
      yield* play.click(button("Auto-fit from CP"));
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings.cpMode).toBe("auto");
    }),
  );

  libraryTest("does not replace a newer CP after a failed one", "/settings", (play, server) =>
    Effect.gen(function* () {
      yield* manualCp.open(play, server);
      server.next = "never arrives";
      yield* manualCp.choose(play, 300);
      yield* manualCp.choose(play, 310);
      elsewhere(server, { manualCpWatts: 305 });
      yield* noTime;
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.settings.manualCpWatts).toBe(305);
    }),
  );

  libraryTest("does not replace a newer boundary or CP", "/settings", (play, server) =>
    Effect.gen(function* () {
      yield* play.type(HtmlLocator.label("Z2 to Z3"), "88");
      elsewhere(server, { zoneBoundariesPct: [75, 86, 95, 100] });
      yield* play.click(button("Save zones"));
      yield* play.expect(alert).toHaveText("Not saved. Changed elsewhere");
      expect(server.settings.zoneBoundariesPct).toEqual([75, 86, 95, 100]);
      yield* play.click(button("Retry"));
      yield* play.expect(alert).toBeAbsent();
      expect(server.settings.zoneBoundariesPct).toEqual([75, 88, 95, 100]);

      yield* play.click(button("Manual lock"));
      elsewhere(server, { manualCpWatts: 300 });
      yield* play.type(HtmlLocator.label("Manual CP (W)"), "310");
      yield* play.click(button("Save CP"));
      yield* play.expect(alert).toHaveText("Changed elsewhere");
      expect(server.settings.manualCpWatts).toBe(300);
    }),
  );
});

describe("the race mark of a run", () => {
  libraryTest("goes back to automatic", `/runs/${sampleRun.id}`, (play, server, api) =>
    Effect.gen(function* () {
      const race = HtmlLocator.label("Race");
      server.run = { ...server.run, isRace: true, raceMark: "chosen" };
      yield* play.click(button("Edit run"));
      yield* play.change(race, "automatic");
      yield* play.click(button("Save changes"));
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
      expect(yield* bodiesOf(sent(api, "PATCH"))).toMatchObject([{ raceMark: "automatic" }]);
      expect(server.run.raceMark).toBe("automatic");
    }),
  );
});

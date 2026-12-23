/** The writes of the week card while a write fails, waits, or meets the change of another device. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { weekDays, weekTotals } from "../src/app/pages/plan/week.ts";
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
} from "./apiFake.ts";
import { plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

const thursday = plannedRun("plan-thu", "2026-12-24", "tempo", { routeId: sampleRoute.id });
const saturday = plannedRun("plan-sat", "2026-12-26", "long", { revision: 5 });
const recorded = { ...sampleRun, id: "run-monday", localDate: "2026-12-21", load: 61 };

const easyName = workoutOf("easy").name;

const card = HtmlLocator.role("region", { name: "Weekly calendar" });
const button = (name: string) => HtmlLocator.role("button", { name });
const inDay = (date: string, target: Locator.Locator) =>
  Locator.inside(Locator.attr("data-date", date), target);
const sheet = HtmlLocator.role("dialog");
const inSheet = (name: string) => Locator.inside(sheet, button(name));
const date = HtmlLocator.label("Date");
const changed = Locator.className("rr-cal-changed");
const alert = Locator.inside(sheet, HtmlLocator.role("alert"));

/** The operations of each batch that the page sent. */
const batchesOf = (api: ApiFake) =>
  bodiesOf(Arr.filter(posted(api), ({ url }) => Str.endsWith("/scheduled-runs/batch")(url)));

/** The runs of the server as `id date revision`. */
const storedRuns = (server: PlanServer) =>
  Arr.sort(
    Arr.map(server.runs, (run) => `${run.id} ${run.date} ${run.revision}`),
    Order.String,
  );

/** Reads the shown data again, as after a return to the browser tab. */
const refresh = Effect.gen(function* () {
  yield* TestClock.adjust("2 minutes");
  yield* TestHost.setVisible(false);
  yield* TestHost.setVisible(true);
});

const change = (server: PlanServer, id: string, next: Partial<ScheduledRun>): void => {
  server.runs = Arr.map(server.runs, (run) =>
    run.id === id ? { ...run, ...next, revision: run.revision + 1 } : run,
  );
};

const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

type Play = Effect.Success<typeof openPlan>;

/** Runs a test of the plan page with its own server. */
const weekTest = <E>(
  name: string,
  runs: ReadonlyArray<ScheduledRun>,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  recordings: ReadonlyArray<typeof sampleRun> = [recorded],
): void => {
  const server = planServer(runs);
  const api = apiRoutes({
    ...prepareRoutes,
    "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
    "/runs": { status: 200, body: { version: 1, runs: recordings } },
    ...server.routes,
  });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/plan" }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () =>
      Effect.gen(function* () {
        const play = yield* openPlan;
        yield* test(play, server, api);
      }),
    );
  });
};

const openRun = (play: Play, run: ScheduledRun) =>
  play.click(inDay(run.date, button(run.workout.name)));

describe("the focus after a stored change", () => {
  weekTest("goes to the day of the new run", [], (play) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      yield* play.click(inSheet("Add to week"));
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(Locator.attr("data-date", "2026-12-23")).toBeFocused();
    }),
  );

  weekTest("goes to the card when the run moved out of the shown weeks", [thursday], (play) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2027-01-06");
      yield* play.click(inSheet("Move"));
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(card).toBeFocused();
    }),
  );
});

describe("a write that failed", () => {
  weekTest(
    "keeps its base revision, so a retry after a change elsewhere is a conflict",
    [thursday],
    (play, server, api) =>
      Effect.gen(function* () {
        yield* openRun(play, thursday);
        yield* play.change(date, "2026-12-27");
        server.next = "fails";
        yield* play.click(inSheet("Move"));
        yield* play.expect(alert).toHaveText("Leveret does not answer.");
        change(server, thursday.id, { date: "2026-12-23" });
        yield* play.click(inSheet("Retry"));
        yield* play.expect(changed).toHaveText("Changed elsewhere");
        yield* play.expect(sheet).toBeAbsent();
        const [first, second] = yield* batchesOf(api);
        expect(second).toStrictEqual(first);
        expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-23 3"]);
      }),
  );

  weekTest(
    "sends both runs of a swap again, also after a change of the other run",
    [thursday, saturday],
    (play, server, api) =>
      Effect.gen(function* () {
        yield* openRun(play, thursday);
        yield* play.change(date, saturday.date);
        server.next = "fails";
        change(server, saturday.id, { date: "2026-12-27" });
        yield* play.click(inSheet("Swap"));
        yield* play.expect(inDay("2026-12-27", button(saturday.workout.name))).toExist();
        yield* play.click(inSheet("Retry"));
        yield* play.expect(changed).toHaveText("Changed elsewhere");
        const [first, second] = yield* batchesOf(api);
        expect(first).toMatchObject({ operations: [{ id: "plan-thu" }, { id: "plan-sat" }] });
        expect(second).toStrictEqual(first);
        expect(storedRuns(server)).toStrictEqual([
          "plan-sat 2026-12-27 6",
          "plan-thu 2026-12-24 2",
        ]);
      }),
  );

  weekTest("closes the sheet when only its answer was lost", [], (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      server.next = "loses the answer";
      yield* play.click(inSheet("Add to week"));
      yield* play.expect(inDay("2026-12-23", button(easyName))).toExist();
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(changed).toHaveText("");
      expect(yield* batchesOf(api)).toHaveLength(1);
      expect(server.runs).toHaveLength(1);
    }),
  );

  weekTest("becomes a new write after an edit", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      server.next = "fails";
      yield* play.click(inSheet("Move"));
      yield* play.expect(alert).toExist();
      yield* play.change(date, "2026-12-28");
      yield* play.expect(alert).toBeAbsent();
      yield* play.click(inSheet("Move"));
      yield* play.expect(sheet).toBeAbsent();
      expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-28 3"]);
    }),
  );
});

describe("an open sheet", () => {
  const cases: ReadonlyArray<readonly [string, (server: PlanServer) => void]> = [
    [
      "done",
      (server) => {
        change(server, thursday.id, { status: "done", runId: recorded.id });
      },
    ],
    [
      "gone",
      (server) => {
        server.runs = [];
      },
    ],
    [
      "at another revision",
      (server) => {
        change(server, thursday.id, { date: "2026-12-23" });
      },
    ],
  ];
  for (const [name, elsewhere] of cases) {
    weekTest(`closes when a refresh shows its run ${name}`, [thursday], (play, server, api) =>
      Effect.gen(function* () {
        yield* openRun(play, thursday);
        yield* play.expect(inSheet("Remove")).toExist();
        elsewhere(server);
        yield* refresh;
        yield* play.expect(changed).toHaveText("Changed elsewhere");
        yield* play.expect(sheet).toBeAbsent();
        expect(yield* batchesOf(api)).toStrictEqual([]);
      }),
    );
  }
});

describe("a write on its way", () => {
  weekTest("adds one run when the runner cancels and adds again", [], (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      server.next = "waits";
      yield* play.click(inSheet("Add to week"));
      yield* play.click(inSheet("Cancel"));
      yield* play.expect(sheet).toBeAbsent();
      yield* play
        .expect(inDay("2026-12-23", HtmlLocator.role("button")))
        .toHaveAttribute("disabled", "");
      yield* TestClock.adjust("1 second");
      yield* play.expect(inDay("2026-12-23", button(easyName))).toExist();
      yield* play.click(inDay("2026-12-24", button("Add Thu 24")));
      yield* play.expect(date).toHaveValue("2026-12-24");
      expect(yield* batchesOf(api)).toHaveLength(1);
    }),
  );

  weekTest("holds the fields of its sheet", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      server.next = "waits";
      yield* play.click(inSheet("Move"));
      yield* play
        .expect(Locator.inside(sheet, Locator.tag("fieldset")))
        .toHaveAttribute("disabled", "");
      yield* TestClock.adjust("1 second");
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(inDay("2026-12-27", button(thursday.workout.name))).toExist();
    }),
  );
});

describe("a write on its way when the runner leaves the page", () => {
  /** Leaves the page through the question and comes back with the history. */
  const leaveAndBack = (play: Play) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      yield* router.navigate(AppRoute.Fitness.href());
      yield* play.click(button("Leave"));
      yield* play.expect(card).toBeAbsent();
      yield* router.back;
      yield* TestClock.adjust("1 second");
      yield* play.expect(Locator.className("rr-cal")).toExist();
    });

  weekTest("can be sent again after Back", [], (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      server.next = "never arrives";
      yield* play.click(inSheet("Add to week"));
      yield* leaveAndBack(play);
      yield* play.click(inSheet("Retry"));
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(inDay("2026-12-23", button(easyName))).toExist();
      const [first, second] = yield* batchesOf(api);
      expect(second).toStrictEqual(first);
      expect(server.runs).toHaveLength(1);
    }),
  );

  weekTest("closes its sheet after Back when the week has its result", [], (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      server.next = "waits";
      yield* play.click(inSheet("Add to week"));
      yield* leaveAndBack(play);
      yield* play.expect(inDay("2026-12-23", button(easyName))).toExist();
      yield* play.expect(sheet).toBeAbsent();
      expect(yield* batchesOf(api)).toHaveLength(1);
    }),
  );
});

describe("a new run on a day with a run", () => {
  weekTest("replaces the planned run", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      yield* play.change(date, thursday.date);
      yield* play.click(inSheet("Replace"));
      yield* play.expect(sheet).toBeAbsent();
      expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-24 3"]);
      expect(server.runs[0]?.source).toMatchObject({ templateId: "easy" });
      expect(server.runs[0]?.routeId).toBeUndefined();
    }),
  );

  const done = plannedRun("plan-done", "2026-12-24", "easy", {
    status: "done",
    runId: recorded.id,
  });
  for (const [name, runs] of [
    ["a done run", [done]],
    ["two planned runs", [thursday, { ...saturday, date: thursday.date }]],
  ] as const) {
    weekTest(`adds a run beside ${name}`, runs, (play, server) =>
      Effect.gen(function* () {
        yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
        yield* play.change(date, thursday.date);
        yield* play.click(inSheet("Add to week"));
        yield* play.expect(sheet).toBeAbsent();
        expect(server.runs).toHaveLength(runs.length + 1);
      }),
    );
  }
});

describe("the done values", () => {
  it("count in the week of the recording, one time", () => {
    const sources = {
      today: "2026-12-22",
      scheduled: [
        plannedRun("plan-sun", "2026-12-20", "easy", { status: "done", runId: recorded.id }),
      ],
      runs: [recorded],
      loads: new Map([[recorded.id, { value: 61, estimated: false }]]),
      routes: [],
    };
    const totals = Arr.map(["2026-12-14", "2026-12-21"], (monday) =>
      weekTotals(weekDays(monday, sources), sources.today),
    );
    expect(Arr.map(totals, ({ doneLoad, plannedLoad }) => [doneLoad, plannedLoad])).toStrictEqual([
      [null, { value: 50.4, estimated: false }],
      [{ value: 61, estimated: false }, null],
    ]);
    expect(Arr.map(totals, ({ doneMetres }) => doneMetres)).toStrictEqual([null, 12_345]);
  });
});

describe("a recording without a plan", () => {
  const planned = plannedRun("plan-mon", "2026-12-21", "easy");

  weekTest("links to the one workout of its day", [planned], (play, server, api) =>
    Effect.gen(function* () {
      server.next = "fails";
      yield* play.click(inDay("2026-12-21", button("Link")));
      yield* play.expect(Locator.inside(card, Locator.text("Not saved"))).toExist();
      yield* play.click(Locator.inside(card, button("Retry")));
      yield* play.expect(inDay("2026-12-21", button("Link"))).toBeAbsent();
      const [first, second] = yield* batchesOf(api);
      expect(second).toStrictEqual(first);
      expect(first).toMatchObject({
        operations: [
          {
            type: "put",
            id: planned.id,
            run: { baseRevision: 2, link: { type: "run", runId: recorded.id } },
          },
        ],
      });
      expect(server.runs).toMatchObject([{ status: "done", runId: recorded.id }]);
    }),
  );

  weekTest(
    "has no link with two workouts on its day",
    [planned, { ...planned, id: "plan-two" }],
    (play) => play.expect(inDay("2026-12-21", button("Link"))).toBeAbsent(),
  );

  weekTest(
    "has no link beside a second recording",
    [planned],
    (play) => play.expect(inDay("2026-12-21", button("Link"))).toBeAbsent(),
    [recorded, { ...recorded, id: "run-second" }],
  );
});

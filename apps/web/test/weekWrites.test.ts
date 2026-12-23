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
import { keepRuns, plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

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
const versions = Locator.inside(sheet, HtmlLocator.role("region", { name: "Changed elsewhere" }));
const row = (name: string) =>
  Locator.inside(sheet, HtmlLocator.role("row", { name: new RegExp(`^${name}`, "u") }));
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

describe("the Undo of a removed run", () => {
  const undo = inDay(thursday.date, button(`Undo remove ${thursday.workout.name}`));
  const remove = (play: Play) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.click(inSheet("Remove"));
      yield* play.expect(sheet).toBeAbsent();
    });
  const planned = { ...thursday, origin: "plan", locked: true } as const;

  weekTest("brings the same run back with its origin and its lock", [planned], (play, server) =>
    Effect.gen(function* () {
      yield* remove(play);
      expect(server.runs).toEqual([]);
      yield* play.click(undo);
      yield* play.expect(inDay(thursday.date, button(thursday.workout.name))).toExist();
      yield* play.expect(undo).toBeAbsent();
      yield* play.expect(Locator.attr("data-date", thursday.date)).toBeFocused();
      expect(server.runs).toEqual([{ ...planned, revision: planned.revision + 1 }]);
    }),
  );

  weekTest("ends when a rebuild filled the day again", [planned], (play, server) =>
    Effect.gen(function* () {
      yield* remove(play);
      const generated = plannedRun("plan-again", thursday.date, "easy", { origin: "plan" });
      server.beforeWrite = () => {
        server.runs = [generated];
      };
      yield* play.click(undo);
      yield* play.expect(changed).toHaveText("Undo not possible");
      yield* play.expect(undo).toBeAbsent();
      yield* play.expect(button("Retry")).toBeAbsent();
      yield* play.expect(Locator.attr("data-date", thursday.date)).toBeFocused();
      expect(server.runs).toEqual([generated]);
      yield* TestClock.adjust("4 seconds");
      yield* play.expect(changed).toHaveText("");
    }),
  );

  for (const day of ["2026-12-23", "2027-03-03"]) {
    weekTest(`is absent for a run that another tab moved to ${day}`, [thursday], (play, server) =>
      Effect.gen(function* () {
        yield* openRun(play, thursday);
        change(server, thursday.id, { date: day });
        yield* play.click(inSheet("Remove"));
        yield* play.expect(versions).toExist();
        yield* play.expect(undo).toBeAbsent();
        yield* play.click(inSheet("Use newer run"));
        yield* play.expect(sheet).toBeAbsent();
        yield* play.expect(undo).toBeAbsent();
        expect(storedRuns(server)).toStrictEqual([`plan-thu ${day} 3`]);
      }),
    );
  }

  weekTest("is there when only the answer of the removal was lost", [thursday], (play, server) =>
    Effect.gen(function* () {
      server.next = "loses the answer";
      yield* remove(play);
      yield* play.click(undo);
      yield* play.expect(inDay(thursday.date, button(thursday.workout.name))).toExist();
      expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-24 3"]);
    }),
  );

  weekTest("brings one run back when its first write fails", [thursday], (play, server, api) =>
    Effect.gen(function* () {
      yield* remove(play);
      server.next = "fails";
      yield* play.click(undo);
      yield* play.expect(button("Retry")).toExist();
      yield* play.click(undo);
      yield* play.expect(undo).toBeAbsent();
      expect(server.runs).toHaveLength(1);
      const [, first, second] = yield* batchesOf(api);
      expect(second).toEqual(first);
    }),
  );

  weekTest("ends with the next change of the week", [thursday, saturday], (play) =>
    Effect.gen(function* () {
      yield* remove(play);
      yield* play.expect(undo).toExist();
      yield* openRun(play, saturday);
      yield* play.click(inSheet("Skip"));
      yield* play.expect(sheet).toBeAbsent();
      yield* play.expect(undo).toBeAbsent();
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
        yield* play.expect(versions).toBeFocused();
        yield* play.expect(row("Day")).toHaveText("DaySun 27 DecWed 23 Dec");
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
        yield* play.expect(versions).toExist();
        const [first, second] = yield* batchesOf(api);
        expect(first).toMatchObject({ operations: [{ id: "plan-thu" }, { id: "plan-sat" }] });
        expect(second).toStrictEqual(first);
        expect(storedRuns(server)).toStrictEqual([
          "plan-sat 2026-12-27 6",
          "plan-thu 2026-12-24 2",
        ]);
        yield* play.click(inSheet("Use my change"));
        yield* play.expect(sheet).toBeAbsent();
        expect(storedRuns(server)).toStrictEqual([
          "plan-sat 2026-12-27 6",
          "plan-thu 2026-12-26 3",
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

describe("a run that another tab changed first", () => {
  const moveElsewhere = (server: PlanServer): void => {
    change(server, thursday.id, { date: "2026-12-23" });
  };

  /** Sends a write that meets the change of the other tab, and waits for the choice. */
  const meet = (
    play: Play,
    server: PlanServer,
    elsewhere: (server: PlanServer) => void,
    name: string,
  ) =>
    Effect.gen(function* () {
      elsewhere(server);
      yield* play.click(inSheet(name));
      yield* play.expect(versions).toExist();
      yield* play.expect(inSheet("Use newer run")).toExist();
    });

  weekTest("moves on top of the newer workout", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      yield* meet(
        play,
        server,
        () => {
          change(server, thursday.id, {
            source: { type: "template", templateId: "easy", values: {} },
            workout: workoutOf("easy"),
          });
        },
        "Move",
      );
      yield* play.expect(row("Day")).toHaveText("DaySun 27 DecThu 24 Dec");
      yield* play.expect(row("Workout")).toHaveText(`Workout${easyName}${easyName}`);
      yield* play.expect(row("Route")).toBeAbsent();
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([
        { id: thursday.id, date: "2026-12-27", source: { templateId: "easy" }, revision: 4 },
      ]);
    }),
  );

  weekTest("replaces the workout on the newer day", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(HtmlLocator.label("Workout"), "template:easy");
      yield* meet(play, server, moveElsewhere, "Replace");
      yield* play.expect(row("Day")).toHaveText("DayWed 23 DecWed 23 Dec");
      yield* play.expect(row("Workout")).toHaveText(`Workout${easyName}${thursday.workout.name}`);
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([
        { date: "2026-12-23", source: { templateId: "easy" }, revision: 4 },
      ]);
    }),
  );

  weekTest("skips the run on its newer day", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* meet(play, server, moveElsewhere, "Skip");
      yield* play.expect(row("Status")).toHaveText("StatusSkippedPlanned");
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([{ date: "2026-12-23", status: "skipped" }]);
    }),
  );

  weekTest("removes the newer run", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* meet(play, server, moveElsewhere, "Remove");
      yield* play.expect(row("Status")).toHaveText("StatusRemovedPlanned");
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toStrictEqual([]);
    }),
  );

  weekTest("keeps the newer run when the runner takes it", [thursday], (play, server, api) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      yield* meet(play, server, moveElsewhere, "Move");
      yield* play.click(inSheet("Use newer run"));
      yield* play.expect(sheet).toBeAbsent();
      expect(yield* batchesOf(api)).toHaveLength(1);
      expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-23 3"]);
    }),
  );

  weekTest("finds the newer run far outside the shown weeks", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(HtmlLocator.label("Workout"), "template:easy");
      yield* meet(
        play,
        server,
        () => {
          change(server, thursday.id, { date: "2027-03-15" });
        },
        "Replace",
      );
      yield* play.expect(row("Day")).toHaveText("DayMon 15 MarMon 15 Mar");
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([
        { id: thursday.id, date: "2027-03-15", source: { templateId: "easy" } },
      ]);
    }),
  );

  weekTest("comes back with a new identifier when it is gone", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      yield* meet(
        play,
        server,
        () => {
          keepRuns(server, []);
        },
        "Move",
      );
      yield* play.expect(row("Status")).toHaveText("StatusPlannedRemoved");
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([
        { date: "2026-12-27", source: { templateId: "tempo" }, routeId: sampleRoute.id },
      ]);
      expect(server.runs[0]?.id).not.toBe(thursday.id);
    }),
  );

  weekTest("has no place for a skip when it is done", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* meet(
        play,
        server,
        () => {
          change(server, thursday.id, { status: "done", runId: recorded.id });
        },
        "Skip",
      );
      yield* play.expect(row("Status")).toHaveText("StatusPlannedDone");
      yield* play.expect(inSheet("Use my change")).toBeAbsent();
    }),
  );

  weekTest("stays in its sheet when a refresh finds the change", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* openRun(play, thursday);
      yield* play.change(date, "2026-12-27");
      moveElsewhere(server);
      yield* refresh;
      yield* play.expect(date).toHaveValue("2026-12-27");
      yield* play.click(inSheet("Move"));
      yield* play.expect(versions).toExist();
    }),
  );
});

describe("a new run whose first answer was lost", () => {
  /** Adds a run whose answer is lost, while another tab changes the week before the page reads it. */
  const addAndLose = (play: Play, server: PlanServer) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      server.next = "loses the answer";
      server.reads = false;
      yield* play.click(inSheet("Add to week"));
      yield* play.expect(alert).toExist();
    });
  const retry = (play: Play, server: PlanServer) =>
    Effect.gen(function* () {
      server.reads = true;
      yield* refresh;
      yield* play.click(inSheet("Retry"));
      yield* play.expect(versions).toExist();
      yield* play.click(inSheet("Use my change"));
      yield* play.expect(sheet).toBeAbsent();
    });

  weekTest("comes back after another tab removed it", [], (play, server) =>
    Effect.gen(function* () {
      yield* addAndLose(play, server);
      const [first] = server.runs;
      keepRuns(server, []);
      yield* retry(play, server);
      expect(server.runs).toMatchObject([{ date: "2026-12-23", source: { templateId: "easy" } }]);
      expect(server.runs[0]?.id).not.toBe(first?.id);
    }),
  );

  weekTest("stays one run after another tab moved it", [], (play, server) =>
    Effect.gen(function* () {
      yield* addAndLose(play, server);
      const id = server.runs[0]?.id ?? "";
      change(server, id, { date: "2026-12-27" });
      yield* retry(play, server);
      expect(storedRuns(server)).toStrictEqual([`${id} 2026-12-23 3`]);
    }),
  );
});

describe("an open sheet without a change", () => {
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
        yield* TestClock.adjust("4 seconds");
        yield* play.expect(changed).toHaveText("");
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

  weekTest(
    "gives the choice when another tab changed the replaced run",
    [thursday],
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
        yield* play.change(date, thursday.date);
        change(server, thursday.id, {
          source: { type: "template", templateId: "long", values: {} },
          workout: workoutOf("long"),
        });
        yield* refresh;
        yield* play.expect(inDay(thursday.date, button(workoutOf("long").name))).toExist();
        yield* play.click(inSheet("Replace"));
        yield* play.expect(versions).toBeFocused();
        yield* play
          .expect(row("Workout"))
          .toHaveText(`Workout${easyName}${workoutOf("long").name}`);
        expect(yield* batchesOf(api)).toHaveLength(0);
        expect(storedRuns(server)).toStrictEqual(["plan-thu 2026-12-24 3"]);
        yield* play.click(inSheet("Use my change"));
        yield* play.expect(sheet).toBeAbsent();
        expect(server.runs).toMatchObject([
          { id: thursday.id, source: { templateId: "easy" }, revision: 4 },
        ]);
      }),
  );

  weekTest("gives the choice when another tab filled the free day", [], (play, server, api) =>
    Effect.gen(function* () {
      yield* play.click(inDay(thursday.date, button("Add Thu 24")));
      server.runs = [thursday];
      yield* refresh;
      yield* play.click(inSheet("Replace"));
      yield* play.expect(versions).toExist();
      yield* play.click(inSheet("Use newer run"));
      yield* play.expect(sheet).toBeAbsent();
      expect(yield* batchesOf(api)).toHaveLength(0);
      expect(server.runs).toEqual([thursday]);
    }),
  );

  weekTest("adds the run when another tab freed the day", [thursday], (play, server) =>
    Effect.gen(function* () {
      yield* play.click(inDay("2026-12-23", button("Add Wed 23")));
      yield* play.change(date, thursday.date);
      keepRuns(server, []);
      yield* refresh;
      yield* play.click(inSheet("Add to week"));
      yield* play.expect(sheet).toBeAbsent();
      expect(server.runs).toMatchObject([{ date: thursday.date, source: { templateId: "easy" } }]);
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
      unit: "km" as const,
      saved: [],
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

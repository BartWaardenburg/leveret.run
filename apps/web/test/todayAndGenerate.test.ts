/** The workouts for today, the generation of the plan, and the runs that a generation keeps. */
import { describe, expect, layer } from "@effect/vitest";
import type { PlanRefusedError } from "@leveret/contract/Errors";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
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
import { type ApiFake, apiRoutes, posted, prepareRoutes, samplePlan } from "./apiFake.ts";
import { plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

const TODAY = "2026-12-22";
const button = (name: string) => HtmlLocator.role("button", { name });
const today = HtmlLocator.role("region", { name: "Today" });
const inToday = (target: Locator.Locator) => Locator.inside(today, target);
const dialog = HtmlLocator.role("dialog", { name: "Plan change" });
const inDialog = (target: Locator.Locator) => Locator.inside(dialog, target);
const alert = HtmlLocator.role("alert");
const noTime = TestClock.adjust("30 seconds");

const candidates: PlanServer["candidates"] = Arr.map(["easy", "tempo"], (templateId, index) => ({
  source: { type: "template" as const, templateId, values: {} },
  workout: workoutOf(templateId),
  steps: [],
  rule: "test",
  totals: { seconds: 2700, distanceM: 8000 + index * 1000, load: 45 + index * 20 },
}));

const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("heading", { name: "Training plan" })).toExist();
  return play;
});

type Play = Effect.Success<typeof openPlan>;

const pageTest = <E>(
  name: string,
  setUp: (server: PlanServer) => void,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = planServer([]);
  setUp(server);
  const api = apiRoutes({ ...prepareRoutes, ...server.routes });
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

/** The bodies of the writes to a path. */
const sentTo = (api: ApiFake, path: string): ReadonlyArray<string> =>
  Arr.map(
    Arr.filter(posted(api), ({ url }) => Str.endsWith(path)(url)),
    ({ body }) => body,
  );

describe("the workouts for today", () => {
  pageTest(
    "add one as the planned run of today",
    (server) => {
      server.candidates = candidates;
    },
    (play, server) =>
      Effect.gen(function* () {
        yield* play.expect(inToday(HtmlLocator.role("table"))).toExist();
        const add = play.root.all(inToday(HtmlLocator.role("button")));
        expect(add).toHaveLength(2);
        yield* play.click(button(`Add ${workoutOf("tempo").name}`));
        yield* play.expect(today).toBeAbsent();
        expect(Arr.map(server.runs, ({ date, status }) => [date, status])).toStrictEqual([
          [TODAY, "planned"],
        ]);
        expect(server.runs[0]?.source).toMatchObject({ templateId: "tempo" });
        yield* play.expect(HtmlLocator.role("group", { name: "Added to today" })).toBeFocused();
      }),
  );

  pageTest(
    "do not show on a day with a planned run",
    (server) => {
      server.candidates = candidates;
      server.runs = [plannedRun("plan-today", TODAY, "easy")];
    },
    (play, _server, api) =>
      Effect.gen(function* () {
        yield* play.expect(today).toBeAbsent();
        expect(sentTo(api, "/workouts/today")).toHaveLength(0);
      }),
  );

  pageTest(
    "show Rest without a workout",
    () => undefined,
    (play) => play.expect(inToday(Locator.text("Rest"))).toExist(),
  );

  pageTest(
    "keep an add without an answer and store it once on Retry",
    (server) => {
      server.candidates = candidates;
      server.next = "never arrives";
    },
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(button(`Add ${workoutOf("easy").name}`));
        yield* noTime;
        yield* play.expect(inToday(alert)).toHaveText(/Leveret does not answer\./u);
        yield* play.click(inToday(button("Retry")));
        yield* play.expect(today).toBeAbsent();
        expect(server.runs).toHaveLength(1);
      }),
  );
});

describe("the generation of the plan", () => {
  const table = inDialog(HtmlLocator.role("table", { name: "Plan change" }));

  pageTest(
    "shows the difference first and stores it on Apply",
    () => undefined,
    (play, server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Build plan"));
        yield* play.expect(table).toHaveText(/336/u);
        yield* play.expect(inDialog(HtmlLocator.role("table", { name: "Added" }))).toExist();
        expect(server.plan).toStrictEqual(samplePlan);
        yield* play.click(inDialog(button("Apply plan change")));
        yield* play.expect(table).toBeAbsent();
        expect(server.plan?.generation?.stale).toBe(false);
        expect(sentTo(api, "/plan/generate")).toStrictEqual(["{}", '{"applyToken":"token-1"}']);
        yield* play.expect(button("Rebuild plan")).toExist();
      }),
  );

  pageTest(
    "shows the new difference when the plan changed in the meantime",
    () => undefined,
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(button("Build plan"));
        yield* play.expect(table).toExist();
        server.generation = { ...server.generation, applyToken: "token-2" };
        yield* play.click(inDialog(button("Apply plan change")));
        yield* play.expect(inDialog(alert)).toHaveText("Changed elsewhere");
        expect(server.plan).toStrictEqual(samplePlan);
        yield* play.click(inDialog(button("Apply plan change")));
        yield* play.expect(table).toBeAbsent();
        expect(server.plan?.generation).toBeDefined();
      }),
  );

  pageTest(
    "ends an apply without an answer, and Retry stores it",
    () => undefined,
    (play, server) =>
      Effect.gen(function* () {
        yield* play.click(button("Build plan"));
        yield* play.expect(table).toExist();
        server.next = "never arrives";
        yield* play.click(inDialog(button("Apply plan change")));
        yield* noTime;
        yield* play.expect(inDialog(alert)).toHaveText("Leveret does not answer.");
        yield* play.click(inDialog(button("Retry")));
        yield* play.expect(table).toBeAbsent();
        expect(server.plan?.generation).toBeDefined();
      }),
  );

  pageTest(
    "marks a plan whose goal or CP changed after it",
    (server) => {
      server.plan = {
        ...samplePlan,
        generation: { generatedAt: 1, rulesVersion: "rules-v1", revision: 4, stale: true },
      };
    },
    (play) => play.expect(Locator.className("rr-plan-generate")).toHaveText("ChangedRebuild plan"),
  );

  const REFUSALS: Readonly<Record<PlanRefusedError["reason"], string>> = {
    "no-goal": "No goal race",
    "race-in-past": "Race date is in the past",
    "race-too-far": "Race is more than 52 weeks away",
    "no-cp": "No CP",
    "invalid-date": "Plan has a date that does not exist",
  };

  for (const reason of [
    "no-goal",
    "race-in-past",
    "race-too-far",
    "no-cp",
    "invalid-date",
  ] as const) {
    pageTest(
      `names the refusal ${reason}`,
      (server) => {
        server.refusal = reason;
      },
      (play) =>
        Effect.gen(function* () {
          yield* play.click(button("Build plan"));
          yield* play.expect(inDialog(alert)).toHaveText(REFUSALS[reason]);
          yield* play.expect(inDialog(button("Apply plan change"))).toBeAbsent();
          yield* play.click(inDialog(button("Close")));
          yield* play.expect(alert).toBeAbsent();
        }),
    );
  }
});

describe("a run that the generation keeps", () => {
  const locked: ScheduledRun = plannedRun("plan-lock", "2026-12-24", "tempo", {
    origin: "plan",
    locked: true,
  });

  pageTest(
    "has a lock until the runner unlocks it",
    (server) => {
      server.runs = [locked];
    },
    (play, server) =>
      Effect.gen(function* () {
        const lock = Locator.className("rr-cal-lock");
        yield* play.expect(lock).toHaveText("Locked");
        const name = Locator.inside(
          Locator.attr("data-date", "2026-12-24"),
          Locator.className("rr-cal-name"),
        );
        yield* play.click(name);
        yield* play.click(button("Unlock"));
        yield* play.expect(lock).toBeAbsent();
        expect(server.runs[0]?.locked ?? false).toBe(false);
        expect(server.runs[0]?.date).toBe("2026-12-24");
      }),
  );
});

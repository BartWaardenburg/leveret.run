/** A run on a saved route: the estimated time in the library, and the sheet that opens with the route. */
import { describe, expect, it, layer } from "@effect/vitest";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { routeFit, secondsAt } from "../src/app/routeFit.ts";
import { firstFreeDay } from "../src/app/pages/plan/week.ts";
import { addDays } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  apiRoutes,
  prepareRoutes,
  sampleRoute,
  sampleRun,
  sampleSettings,
} from "./apiFake.ts";
import { plannedRun, type PlanServer, planServer, workoutOf } from "./planFake.ts";

const TODAY = "2026-12-22";
const dialog = HtmlLocator.role("dialog");
const inDialog = (target: Locator.Locator) => Locator.inside(dialog, target);
const fit = inDialog(HtmlLocator.role("table", { name: "Workout and route" }));
const planRun = HtmlLocator.role("link", { name: `Plan run, ${sampleRoute.name}` });

interface Runner {
  readonly url: string;
  readonly speedMps?: number;
  readonly settings?: Partial<UserSettings>;
  readonly scheduled?: PlanServer["runs"];
  /** The answers on some paths, in place of the usual ones. */
  readonly answers?: Readonly<Record<string, Answer | ReadonlyArray<Answer>>>;
}

const failed: Answer = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Internal error." },
};

const routesAnswer = (speedMps: number | undefined): Answer => ({
  status: 200,
  body: {
    version: 1,
    routes: [sampleRoute],
    ...(speedMps === undefined ? {} : { averageSpeedMps: speedMps }),
  },
});

const openApp = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

type Play = Effect.Success<typeof openApp>;

const pageTest = <E>(
  name: string,
  { url, speedMps, settings, scheduled = [], answers = {} }: Runner,
  test: (
    play: Play,
    server: PlanServer,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = planServer(scheduled);
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    apiRoutes({
      ...prepareRoutes,
      ...server.routes,
      "/routes": routesAnswer(speedMps),
      "/settings": {
        status: 200,
        body: { version: 1, settings: { ...sampleSettings, ...settings } },
      },
      ...answers,
    }).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () => Effect.flatMap(openApp, (play) => test(play, server)));
  });
};

describe("routeFit", () => {
  // The default easy run is a run by time.
  const easy = workoutOf("easy", { minutes: 50 });

  it("gives how much longer the route is", () => {
    const { workout, estimated, difference } = routeFit(easy, { distanceM: 10_200 }, 3);
    expect(workout).toStrictEqual({ metres: 9000, seconds: 3000 });
    expect(estimated).toStrictEqual({ metres: true, seconds: false });
    expect(difference).toStrictEqual({ metres: 1200, seconds: 400 });
  });

  it("has no estimate without a speed", () => {
    expect(routeFit(easy, { distanceM: 10_200 }, null)).toStrictEqual({
      workout: { metres: null, seconds: 3000 },
      estimated: { metres: true, seconds: false },
      route: { metres: 10_200, seconds: null },
      difference: { metres: null, seconds: null },
    });
    expect(secondsAt(1000, 0)).toBeNull();
  });
});

describe("firstFreeDay", () => {
  const tomorrow = "2026-12-23";

  it("is the first day without a planned or a recorded run", () => {
    const planned = plannedRun("a", TODAY, "easy");
    const recorded = { ...sampleRun, localDate: tomorrow };
    expect(firstFreeDay(TODAY, [], [])).toBe(TODAY);
    expect(firstFreeDay(TODAY, [planned], [])).toBe(tomorrow);
    expect(firstFreeDay(TODAY, [planned], [recorded])).toBe("2026-12-24");
    expect(firstFreeDay(TODAY, [{ ...planned, status: "skipped" }], [])).toBe(TODAY);
  });

  it("is null when each day of the next 4 weeks has a run", () => {
    const planned = Arr.makeBy(28, (offset) =>
      plannedRun(`run-${offset}`, addDays(TODAY, offset), "easy"),
    );
    expect(firstFreeDay(TODAY, planned, [])).toBeNull();
    expect(firstFreeDay(TODAY, Arr.dropRight(planned, 1), [])).toBe("2027-01-18");
  });
});

describe("the route library", () => {
  pageTest("shows the estimated time with its pace", { url: "/prepare", speedMps: 3 }, (play) =>
    play
      .expect(HtmlLocator.role("article", { name: sampleRoute.name }))
      .toHaveText(/Est\. time56:40at 5:33 \/km/u),
  );

  pageTest(
    "shows the pace per mile",
    { url: "/prepare", speedMps: 3, settings: { distanceUnit: "mi" } },
    (play) =>
      play
        .expect(HtmlLocator.role("article", { name: sampleRoute.name }))
        .toHaveText(/at 8:56 \/mi/u),
  );

  pageTest("shows no time without a recent run", { url: "/prepare" }, (play) =>
    Effect.gen(function* () {
      yield* play.expect(planRun).toExist();
      yield* play.expect(Locator.text("Est. time")).toBeAbsent();
    }),
  );
});

describe("Plan run", () => {
  pageTest("is a link to the plan page with the route", { url: "/prepare" }, (play) =>
    play.expect(planRun).toHaveAttribute("href", `/plan?route=${sampleRoute.id}`),
  );

  pageTest(
    "opens the sheet with the route and compares it with the workout",
    { url: `/plan?route=${sampleRoute.id}`, speedMps: 3 },
    (play, server) =>
      Effect.gen(function* () {
        yield* play
          .expect(fit)
          .toHaveText(
            /RunDistance kmTimeWorkoutestimated ~[\d.]+[\d:]+Route10\.2estimated ~56:40Differenceestimated ~[+\u2212][\d.]+estimated ~[+\u2212][\d:]+$/u,
          );
        yield* play.click(inDialog(HtmlLocator.role("button", { name: "Add to week" })));
        yield* play.expect(fit).toBeAbsent();
        expect(Arr.map(server.runs, ({ date, routeId }) => [date, routeId])).toStrictEqual([
          [TODAY, sampleRoute.id],
        ]);
      }),
  );

  pageTest(
    "opens the sheet one time",
    { url: `/plan?route=${sampleRoute.id}`, speedMps: 3 },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(fit).toExist();
        yield* play.click(inDialog(HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(fit).toBeAbsent();
        yield* TestClock.adjust("2 minutes");
        yield* play.expect(fit).toBeAbsent();
      }),
  );

  pageTest(
    "opens the sheet without a route that is gone",
    { url: "/plan?route=route_gone", speedMps: 3 },
    (play) => play.expect(fit).toHaveText(/^RunDistance kmTimeWorkout[^A-Z]*$/u),
  );
});

describe("Plan run before each list has loaded", () => {
  const url = `/plan?route=${sampleRoute.id}`;
  const date = inDialog(HtmlLocator.label("Date"));
  const week = HtmlLocator.role("region", { name: "Weekly calendar" });
  const retry = Locator.inside(week, HtmlLocator.role("button", { name: "Retry" }));
  const recordedToday: Answer = {
    status: 200,
    body: { version: 1, runs: [{ ...sampleRun, localDate: TODAY }] },
  };

  pageTest(
    "waits for the recorded runs, so the day of a recorded run is not free",
    { url, speedMps: 3, answers: { "/runs": { ...recordedToday, delay: 1000 } } },
    (play) =>
      Effect.gen(function* () {
        yield* TestClock.adjust("500 millis");
        yield* play.expect(week).toExist();
        yield* play.expect(fit).toBeAbsent();
        yield* TestClock.adjust("2 seconds");
        yield* play.expect(date).toHaveValue("2026-12-23");
      }),
  );

  pageTest(
    "shows that the recorded runs did not load, and opens after a retry",
    { url, speedMps: 3, answers: { "/runs": [failed, recordedToday] } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(Locator.inside(week, Locator.text("Not loaded"))).toExist();
        yield* play.expect(fit).toBeAbsent();
        yield* play.click(retry);
        yield* play.expect(date).toHaveValue("2026-12-23");
      }),
  );

  pageTest(
    "shows that the routes did not load, and opens with the route after a retry",
    { url, answers: { "/routes": [failed, routesAnswer(3)] } },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(Locator.inside(week, Locator.text("Not loaded"))).toExist();
        yield* play.expect(fit).toBeAbsent();
        yield* play.click(retry);
        yield* play.expect(fit).toHaveText(/Route10\.2/u);
      }),
  );

  pageTest(
    "goes back to this week first, so the planned run of today counts",
    { url: "/plan", speedMps: 3, scheduled: [plannedRun("a", TODAY, "easy")] },
    (play) =>
      Effect.gen(function* () {
        const next = Locator.inside(week, HtmlLocator.role("button", { name: "Next" }));
        yield* play.click(next);
        yield* play.click(next);
        yield* play.click(next);
        const router = yield* Router.Router;
        yield* router.navigate(url);
        yield* play.expect(date).toHaveValue("2026-12-23");
      }),
  );
});

/** The notice of each page on the first load when the server names items that it could not read. */
import { describe, expect, layer } from "@effect/vitest";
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
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  gpsDetail,
  gpsRun,
  prepareRoutes,
  samplePrediction,
  sampleRecords,
  sampleRun,
} from "./apiFake.ts";
import { planServer } from "./planFake.ts";
import { seasonRoutes } from "./seasonFake.ts";

const notice = Locator.className("rr-unreadable");
const ok = (body: object) => ({ status: 200, body: { version: 1, ...body } });
type Routes = Parameters<typeof apiRoutes>[0];
type Play = Effect.Success<ReturnType<typeof openPage>>;

const openPage = () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
    return yield* HtmlPlay.make(App, Router.props(AppRoute));
  });

const base: Routes = {
  ...prepareRoutes,
  ...planServer([]).routes,
  "/fitness": seasonRoutes["/fitness"],
  "/records": { status: 200, body: sampleRecords },
};

const pageTest = <E>(
  name: string,
  url: string,
  routes: Routes,
  test: (play: Play) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    apiRoutes({ ...base, ...routes }).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () => Effect.flatMap(openPage(), test));
  });
};

const textsOf = (play: Play): ReadonlyArray<string> =>
  Arr.map(play.root.all(notice), Locator.textOf);

/** The tab of the prepare page that holds a list. */
const TABS: Readonly<Record<string, string>> = { stretches: "Stretches", workouts: "Workouts" };

const week = { today: "2026-12-22", timeZone: "UTC", cpWatts: 288, runs: [] };
const day = { date: "2026-12-22", rulesVersion: "rules-v1", candidates: [] };
const [firstDistance, ...otherDistances] = sampleRecords.distances;

describe("the items that the server could not read", () => {
  const pages: ReadonlyArray<readonly [string, string, Routes, ReadonlyArray<string>]> = [
    [
      "runs",
      "/runs",
      { "/runs": ok({ runs: [sampleRun], unreadableIds: ["a"] }) },
      ["1 run cannot be read"],
    ],
    [
      "routes",
      "/prepare",
      { "/routes": ok({ routes: [], unreadableIds: ["a", "b"] }) },
      ["2 routes cannot be read"],
    ],
    [
      "stretches",
      "/prepare",
      { "/stretches": ok({ stretches: [], unreadableIds: ["a"], incompleteIds: ["b"] }) },
      ["1 stretch cannot be read", "1 stretch with a missing attempt cannot be read"],
    ],
    [
      "workouts",
      "/prepare",
      { "/workouts": ok({ workouts: [], unreadableIds: ["a"] }) },
      ["1 workout cannot be read"],
    ],
    [
      "shoes",
      "/settings",
      { "/shoes": ok({ shoes: [], unreadableIds: ["a"] }) },
      ["1 shoe cannot be read"],
    ],
    [
      "planned runs",
      "/plan",
      { "/scheduled-runs": ok({ ...week, unreadableIds: ["a"] }) },
      ["1 planned run cannot be read"],
    ],
    [
      "the workouts for today",
      "/plan",
      { "POST /workouts/today": ok({ ...day, unreadableIds: ["a"] }) },
      ["1 run cannot be read"],
    ],
    [
      "the critical power and the load",
      "/fitness",
      {
        "/fitness": ok({
          ...seasonRoutes["/fitness"].body,
          unreadableIds: ["a"],
          unreadableCpIds: ["b", "c"],
        }),
      },
      ["2 critical powers cannot be read", "1 run cannot be read"],
    ],
    [
      "the records",
      "/fitness",
      {
        "/records": ok({
          ...sampleRecords,
          distances: [{ ...firstDistance, unreadableIds: ["a"] }, ...otherDistances],
          unreadableIds: ["b", "c"],
        }),
      },
      ["1 time cannot be read", "2 times cannot be read"],
    ],
    [
      "the settings of the critical power",
      "/fitness",
      { "/prediction": ok({ ...samplePrediction, unreadableCpDates: ["2026-12-01"] }) },
      ["1 critical power setting cannot be read"],
    ],
  ];

  for (const [name, url, routes, texts] of pages) {
    pageTest(`have a count: ${name}`, url, routes, (play) =>
      Effect.gen(function* () {
        const tab = TABS[name];
        if (tab !== undefined) {
          yield* play.click(HtmlLocator.role("tab", { name: tab }));
        }
        yield* play.expect(notice).toHaveCount(texts.length);
        expect(textsOf(play)).toHaveLength(texts.length);
        expect(textsOf(play)).toEqual(expect.arrayContaining([...texts]));
      }),
    );
  }

  for (const url of ["/runs", "/prepare", "/settings", "/plan", "/fitness"]) {
    pageTest(`have no notice when each item reads: ${url}`, url, {}, (play) =>
      play.expect(notice).toBeAbsent(),
    );
  }

  pageTest(
    "make no rest day",
    "/plan",
    { "POST /workouts/today": ok({ ...day, unreadableIds: ["a"] }) },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(notice).toExist();
        yield* play.expect(Locator.className("rr-today-rest")).toBeAbsent();
      }),
  );

  pageTest(
    "make no rest day in the calendar",
    "/plan",
    { "/scheduled-runs": ok({ ...week, unreadableIds: ["a"] }) },
    (play) =>
      Effect.gen(function* () {
        yield* play.expect(notice).toExist();
        const days = Arr.map(play.root.all(Locator.className("rr-cal-rest")), Locator.textOf);
        expect(Arr.dedupe(days)).toEqual(["Add"]);
      }),
  );

  const server = planServer([]);
  pageTest(
    "have a count in the change of the plan",
    "/plan",
    {
      "POST /plan/generate": {
        status: 200,
        body: { ...server.generation, unreadableIds: ["a"] },
      },
    },
    (play) =>
      Effect.gen(function* () {
        yield* play.click(HtmlLocator.role("button", { name: "Build plan" }));
        yield* play
          .expect(Locator.inside(HtmlLocator.role("dialog", { name: "Plan change" }), notice))
          .toHaveText("1 run cannot be read");
      }),
  );

  pageTest(
    "give a run that lacks a part the label Incomplete",
    `/runs/${gpsRun.id}`,
    {
      "/runs": ok({ runs: [gpsRun], incompleteIds: [gpsRun.id] }),
      [`/runs/${gpsRun.id}`]: { status: 200, body: gpsDetail },
    },
    (play) => play.expect(notice).toHaveText("Incomplete"),
  );
});

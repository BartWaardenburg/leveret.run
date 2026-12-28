/** The power source on the fitness page, in the settings and in the review of a run. */
import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  prepareRoutes,
  runDetail,
  sampleRun,
  sampleSettings,
  sent,
} from "./apiFake.ts";
import { seasonRoutes, seasonRuns } from "./seasonFake.ts";

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

const report = { ...seasonRoutes["/fitness"].body, powerSource: "watch" };
const fitness = { status: 200, body: report };
const criticalPower = HtmlLocator.role("group", { name: "Critical power" });

describe("the critical power of the fitness page", () => {
  const api = apiRoutes({ ...seasonRoutes, "/fitness": fitness });
  layer(appTest("/fitness", api.layer), { buildPerTest: true })("/fitness", (it) => {
    it.effect("has the name of the active source beside it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.inside(criticalPower, Locator.text("Watch"))).toExist();
      }),
    );
  });

  const manualApi = apiRoutes({
    ...seasonRoutes,
    "/fitness": fitness,
    "/settings": {
      status: 200,
      body: {
        version: 1,
        settings: {
          ...sampleSettings,
          cpMode: "manual",
          manualCpWatts: 281,
          manualCpSource: "pod",
        },
      },
    },
  });
  layer(appTest("/fitness", manualApi.layer), { buildPerTest: true })("a manual CP", (it) => {
    it.effect("has its own source beside it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.inside(criticalPower, Locator.text("281"))).toExist();
        yield* play.expect(Locator.inside(criticalPower, Locator.text("Pod"))).toExist();
        yield* play.expect(Locator.inside(criticalPower, Locator.text("Watch"))).toBeAbsent();
      }),
    );
  });
  layer(appTest("/settings", manualApi.layer), { buildPerTest: true })("the zones", (it) => {
    it.effect("have the source of the manual CP", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.className("rr-set-cp-readout")).toHaveText(/281W ?Pod/u);
      }),
    );
  });
});

describe("a manual CP next to the runs of two sources", () => {
  /** The hard runs are from the pod, and the easy runs from the watch. */
  const runs = Arr.map(seasonRuns, (run) => ({
    ...run,
    powerSource: run.family === "easy" ? "watch" : "pod",
  }));
  const api = apiRoutes({
    ...seasonRoutes,
    "/plan": { status: 200, body: { version: 1, plan: null } },
    "/runs": { status: 200, body: { version: 1, runs } },
    "/fitness": fitness,
    "/settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, cpMode: "manual", manualCpWatts: 281 } },
    },
    "PATCH /settings": {
      status: 200,
      body: { version: 1, settings: { ...sampleSettings, cpMode: "manual", manualCpWatts: 301 } },
    },
  });
  layer(appTest("/plan", api.layer), { buildPerTest: true })("the CP update", (it) => {
    it.effect("has only efforts of the active source, and saves that source", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const card = HtmlLocator.role("region", { name: "CP update" });
        yield* play.expect(card).toExist();
        // The best efforts of the season are from the test run of 3 December, with the pod.
        yield* play.expect(Locator.inside(card, Locator.text("3 Dec"))).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: /^Accept/u }));
        yield* play.expect(Locator.className("rr-cp-update-status")).toHaveText(/set to 301 W/u);
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { manualCpWatts: 301, manualCpSource: "watch", baseChangeSeq: sampleSettings.changeSeq },
        ]);
      }),
    );
  });
});

describe("the estimated loads of the runs and the fitness page", () => {
  const [newest, ...older] = seasonRuns;
  const runs = [{ ...newest, load: 61, loadBasis: "other-source" }, ...older];
  const api = apiRoutes({
    ...seasonRoutes,
    "/runs": { status: 200, body: { version: 1, runs } },
  });
  layer(appTest("/runs", api.layer), { buildPerTest: true })("/runs", (it) => {
    it.effect("marks the sum of a week with an estimate, and no other sum", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const sums = Locator.className("rr-week-sum");
        yield* play.expect(sums).toHaveCount(3);
        const texts = Arr.map(play.root.all(sums), Locator.textOf);
        expect(Arr.map(texts, Str.includes("Load estimated ~"))).toStrictEqual([
          true,
          false,
          false,
        ]);
      }),
    );
  });
  layer(appTest("/fitness", api.layer), { buildPerTest: true })("/fitness", (it) => {
    it.effect("marks the load of the day of an estimate", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const table = HtmlLocator.role("table", { name: "Fitness, fatigue and form" });
        yield* play.expect(table).toExist();
        const marked = Arr.filter(
          Arr.map(play.root.all(Locator.inside(table, Locator.tag("tr"))), Locator.textOf),
          Str.includes("~"),
        );
        expect(marked).toHaveLength(1);
        expect(marked[0]).toContain("2026-12-16");
      }),
    );
  });
});

describe("the choice of the power source in the settings", () => {
  const api = apiRoutes({
    ...prepareRoutes,
    "PATCH /settings": {
      status: 200,
      body: {
        version: 1,
        settings: { ...sampleSettings, powerSourceMode: "pod", changeSeq: 7 },
      },
    },
  });
  layer(appTest("/settings", api.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("is automatic at first, saves a source and reads the fitness again", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const choice = (name: string) =>
          Locator.inside(
            HtmlLocator.role("group", { name: "Power source" }),
            HtmlLocator.role("button", { name }),
          );
        yield* play.expect(choice("Automatic")).toHaveAttribute("aria-pressed", "true");
        const reads = () =>
          Arr.filter(sent(api, "GET"), ({ url }) => Str.endsWith("/fitness")(url)).length;
        const before = reads();
        yield* play.click(choice("Pod"));
        yield* play.expect(choice("Pod")).toHaveAttribute("aria-pressed", "true");
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { powerSourceMode: "pod", baseChangeSeq: sampleSettings.changeSeq },
        ]);
        expect(reads()).toBeGreaterThan(before);
      }),
    );
  });
});

describe("the power source of a run", () => {
  const run = { ...sampleRun, powerSource: "watch", load: 61, loadBasis: "other-source" };
  const api = apiRoutes({
    ...prepareRoutes,
    [`/runs/${sampleRun.id}`]: { status: 200, body: { ...runDetail, run } },
    [`PATCH /runs/${sampleRun.id}`]: {
      status: 200,
      body: { version: 1, run: { ...run, powerSource: "pod" } },
    },
  });
  layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })(
    "/runs/:runId",
    (it) => {
      it.effect("is in the review with the mark of an estimated load, and can change", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const header = HtmlLocator.role("region", { name: "Run status" });
          yield* play.expect(Locator.inside(header, Locator.text("Watch"))).toExist();
          yield* play.expect(Locator.inside(header, Locator.text("~61"))).toExist();
          yield* play
            .expect(Locator.inside(header, HtmlLocator.role("link", { name: "Runs" })))
            .toHaveAttribute("href", "/runs");
          yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
          yield* play.change(HtmlLocator.label("Power source"), "pod");
          yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
          expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
            { powerSource: "pod", baseChangeSeq: sampleRun.changeSeq },
          ]);
        }),
      );
    },
  );
});

describe("an edit of a run that a switch of the source changed", () => {
  const conflict = {
    status: 409,
    body: { _tag: "@leveret/contract/ConflictError", message: "The run changed." },
  };
  const switched = { ...sampleRun, load: 70, loadBasis: "other-source", changeSeq: 40 };
  const path = `/runs/${sampleRun.id}`;
  const api = apiRoutes({
    ...prepareRoutes,
    [path]: [
      { status: 200, body: runDetail },
      { status: 200, body: { ...runDetail, run: switched } },
    ],
    [`PATCH ${path}`]: [
      conflict,
      { status: 200, body: { version: 1, run: { ...switched, title: "Tempo", changeSeq: 41 } } },
    ],
  });
  layer(appTest(path, api.layer), { buildPerTest: true })("the title", (it) => {
    it.effect("is saved without a conflict, because the load is not a field of the edit", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
        yield* play.type(HtmlLocator.label("Title"), "Tempo");
        yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
        expect(yield* bodiesOf(sent(api, "PATCH"))).toStrictEqual([
          { title: "Tempo", baseChangeSeq: sampleRun.changeSeq },
          { title: "Tempo", baseChangeSeq: 40 },
        ]);
      }),
    );
  });
});

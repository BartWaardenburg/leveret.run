import { assert, describe, expect, it, layer, vi } from "@effect/vitest";
import {
  type PlanAdaptation,
  type PlanBlockWeek,
  PutTrainingPlanRequest,
  type TrainingPlan,
} from "@leveret/contract/Plan";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { goalFormOf, goalRaceOf } from "../src/app/pages/plan/goalForm.ts";
import { trimRequest } from "../src/app/pages/RunReviewPage.ts";
import { deletionCountsText } from "../src/app/pages/settings/AccountCard.ts";
import { mondayOf, type PlanBlock, withAdaptation, withoutAdaptation } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import { blockWeeks } from "./blockWeeks.ts";
import { planServer } from "./planFake.ts";
import { chartHost, dragSlots, pointerAt, scrolls } from "./chartInput.ts";
import {
  apiRoutes,
  bodiesOf,
  pending,
  prepareRoutes,
  type Received,
  sampleArchives,
  sampleDeletion,
  samplePlan,
  sampleSessions,
  sent,
  urlsOf,
  workoutDetail,
  workoutRoutes,
  workoutRun,
} from "./apiFake.ts";

/** What the entry module provides: the Router at `url`, the API client and a fake of the downloads. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api,
    TestFiles.layer,
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

/** The 500 answer of a store that is down. */
const serverError = {
  status: 500,
  body: { _tag: "@leveret/contract/InternalError", message: "Store offline." },
};

/** The workout run trimmed to 100 s to 400 s of its original timeline. */
const trimmedDetail: RunDetailDocument = {
  ...workoutDetail,
  run: { ...workoutRun, durationSec: 300, changeSeq: 2 },
  columns: {
    ...workoutDetail.columns,
    elapsedSec: Arr.makeBy(301, (index) => index),
    powerW: Arr.take(Arr.drop(workoutDetail.columns.powerW, 100), 301),
    heartRateBpm: Arr.take(Arr.drop(workoutDetail.columns.heartRateBpm, 100), 301),
    speedMps: Arr.take(Arr.drop(workoutDetail.columns.speedMps, 100), 301),
    cadenceSpm: Arr.take(Arr.drop(workoutDetail.columns.cadenceSpm, 100), 301),
    altitudeM: Arr.makeBy(301, () => null),
    distanceM: Arr.makeBy(301, (index) => index * 3.4),
    lat: Arr.makeBy(301, () => null),
    lon: Arr.makeBy(301, () => null),
  },
  trim: { startSec: 100, endSec: 400 },
  canRestore: true,
};

const detailPath = `/runs/${workoutRun.id}`;
const detailOk = { status: 200, body: workoutDetail };
const trimmedOk = { status: 200, body: trimmedDetail };

describe("the trim, restore and export of a run review", () => {
  layer(
    appTest(
      detailPath,
      apiRoutes({
        ...prepareRoutes,
        ...workoutRoutes,
        [`GET ${detailPath}`]: [detailOk, trimmedOk, detailOk],
        [`POST ${detailPath}/trim`]: trimmedOk,
        [`POST ${detailPath}/restore`]: detailOk,
      }).layer,
    ),
    { buildPerTest: true },
  )("/runs/:runId", (it) => {
    it.effect("offers the original recording as a download next to the GPX export", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const link = HtmlLocator.role("link", { name: "Export original" });
        yield* play
          .expect(link)
          .toHaveAttribute("href", `/api/runs/${workoutRun.id}/export?page-user=user-1`);
        yield* play.expect(link).toHaveAttribute("download", "");
      }),
    );
  });

  const api = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`GET ${detailPath}`]: [detailOk, trimmedOk, detailOk],
    [`POST ${detailPath}/trim`]: trimmedOk,
    [`POST ${detailPath}/restore`]: detailOk,
  });

  layer(appTest(detailPath, api.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("trims the run to the selection after the confirmation, then restores it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const strip = HtmlLocator.role("region", { name: "Selected range" });
        const confirm = HtmlLocator.role("group", { name: "Trim run" });
        const badge = Locator.className("rr-trim-badge");
        yield* play.expect(badge).toBeAbsent();
        yield* dragSlots(play, 27, 106);
        yield* play.expect(strip).toHaveAttribute("data-range", "102-400");

        yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
        yield* play
          .expect(confirm)
          .toHaveText(/^MeasureNowTrimmedChangeDuration1:02:054:58\u221257:07Original/u);
        yield* play
          .expect(Locator.inside(confirm, Locator.text("Original recording kept")))
          .toExist();
        expect(sent(api, "POST")).toHaveLength(0);

        yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
        yield* play.expect(badge).toHaveText("Trimmed (1:40–6:40)");
        yield* play.expect(strip).toBeAbsent();
        const trims = sent(api, "POST");
        expect(urlsOf(trims)).toStrictEqual([`http://api.test${detailPath}/trim`]);
        expect(yield* bodiesOf(trims)).toStrictEqual([
          { startSec: 102, endSec: 400, baseChangeSeq: workoutRun.changeSeq },
        ]);

        yield* play.click(HtmlLocator.role("button", { name: "Restore original" }));
        yield* play.expect(badge).toBeAbsent();
        expect(urlsOf(sent(api, "POST"))).toStrictEqual([
          `http://api.test${detailPath}/trim`,
          `http://api.test${detailPath}/restore`,
        ]);
      }),
    );
  });

  const cancelApi = apiRoutes({ ...prepareRoutes, ...workoutRoutes });

  layer(appTest(detailPath, cancelApi.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("cancels a trim, and offers no trim for a range under 10 seconds", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const trim = HtmlLocator.role("button", { name: "Trim to selection" });
        const confirm = HtmlLocator.role("group", { name: "Trim run" });
        yield* dragSlots(play, 27, 106);
        yield* play.click(trim);
        yield* play.expect(confirm).toExist();
        yield* play.click(Locator.inside(confirm, HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(confirm).toBeAbsent();

        yield* dragSlots(play, 27, 28);
        yield* play
          .expect(HtmlLocator.role("region", { name: "Selected range" }))
          .toHaveAttribute("data-range", "102-106");
        yield* play.expect(trim).toHaveAttribute("disabled", "");
        expect(sent(cancelApi, "POST")).toHaveLength(0);
      }),
    );
  });

  /** The workout run with one hour of samples at 1 Hz. */
  const hourDetail: RunDetailDocument = {
    ...workoutDetail,
    columns: {
      elapsedSec: Arr.makeBy(3601, (index) => index),
      powerW: Arr.makeBy(3601, () => 220),
      heartRateBpm: Arr.makeBy(3601, () => 140),
      speedMps: Arr.makeBy(3601, () => 3.4),
      cadenceSpm: Arr.makeBy(3601, () => 178),
      altitudeM: Arr.makeBy(3601, () => null),
      distanceM: Arr.makeBy(3601, (index) => index * 3.4),
      lat: Arr.makeBy(3601, () => null),
      lon: Arr.makeBy(3601, () => null),
    },
  };
  const exactApi = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`GET ${detailPath}`]: { status: 200, body: hourDetail },
    [`POST ${detailPath}/trim`]: trimmedOk,
  });
  const pressed = Locator.attr("data-slot", "13");
  const strip = HtmlLocator.role("region", { name: "Selected range" });
  const trim = HtmlLocator.role("button", { name: "Trim to selection" });

  layer(appTest(detailPath, exactApi.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("trims to the seconds under the finger, as the label and the inspector show", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.fire(pressed, "pointerdown", pointerAt(300 / 3600, "touch"));
        yield* play.fire(pressed, "pointermove", pointerAt(3300 / 3600, "touch"));
        yield* play.fire(pressed, "pointerup", pointerAt(3300 / 3600, "touch"));
        yield* play.expect(strip).toHaveAttribute("data-range", "300-3300");
        yield* play.expect(Locator.inside(strip, Locator.text("5:00 to 55:00"))).toExist();
        yield* play.expect(Locator.attr("data-selection", "300-3300")).toExist();
        expect(Locator.textOf(play.root.get(Locator.attr("data-readout")))).toContain("55:00");
        yield* play.click(trim);
        yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
        yield* play.expect(strip).toBeAbsent();
        expect(yield* bodiesOf(sent(exactApi, "POST"))).toStrictEqual([
          { startSec: 300, endSec: 3300, baseChangeSeq: workoutRun.changeSeq },
        ]);
      }),
    );

    it.effect("keeps the range from before a cancelled drag, and gives none without one", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.fire(pressed, "pointerdown", pointerAt(300 / 3600));
        yield* play.fire(pressed, "pointermove", pointerAt(3300 / 3600));
        yield* play.expect(strip).toExist();
        yield* play.fire(pressed, "pointercancel", pointerAt(3300 / 3600));
        yield* play.expect(strip).toBeAbsent();
        yield* play.expect(trim).toBeAbsent();

        yield* dragSlots(play, 53, 106);
        yield* play.expect(strip).toHaveAttribute("data-range", "1200-2400");
        yield* play.fire(pressed, "pointerdown", pointerAt(300 / 3600));
        yield* play.fire(pressed, "pointermove", pointerAt(3300 / 3600));
        yield* play.expect(strip).toHaveAttribute("data-range", "300-3300");
        yield* play.fire(pressed, "pointerup", pointerAt(300 / 3600));
        yield* play.expect(strip).toHaveAttribute("data-range", "1200-2400");
      }),
    );
  });

  const failingApi = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`POST ${detailPath}/trim`]: {
      status: 400,
      body: {
        _tag: "@leveret/contract/BadRequestError",
        message: "Trim endSec (2871) cannot exceed run duration (2700).",
      },
    },
  });

  layer(appTest(detailPath, failingApi.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("keeps the confirmation open and shows the reason of a refused trim", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* dragSlots(play, 27, 106);
        yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Range not valid for this run");
        yield* play.expect(HtmlLocator.role("group", { name: "Trim run" })).toExist();
        yield* play.expect(Locator.className("rr-trim-badge")).toBeAbsent();
      }),
    );
  });

  const retrimApi = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`GET ${detailPath}`]: trimmedOk,
    [`POST ${detailPath}/trim`]: trimmedOk,
  });

  layer(appTest(detailPath, retrimApi.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect(
      "bounds the range of a trimmed run to its trimmed columns, not its original steps",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const strip = HtmlLocator.role("region", { name: "Selected range" });
          yield* play.expect(Locator.className("rr-trim-badge")).toHaveText("Trimmed (1:40–6:40)");
          // The last time slot of the chart reads the last trimmed second.
          yield* dragSlots(play, 11, 159);
          yield* play.expect(strip).toHaveAttribute("data-range", "21-300");

          yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
          yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
          yield* play.expect(strip).toBeAbsent();
          expect(yield* bodiesOf(sent(retrimApi, "POST"))).toStrictEqual([
            { startSec: 121, endSec: 400, baseChangeSeq: 2 },
          ]);
        }),
    );
  });

  const conflict = {
    status: 409,
    body: { _tag: "@leveret/contract/ConflictError", message: "The run changed." },
  };
  const wanted = { startSec: 102, endSec: 400 };
  /** The run after a change of another device. */
  const changed = (trim: RunDetailDocument["trim"], changeSeq = 9) => ({
    status: 200,
    body: {
      ...(trim === null ? workoutDetail : trimmedDetail),
      trim,
      run: { ...workoutRun, changeSeq },
    },
  });
  const trims = [
    {
      name: "sends the trim again when only the number changed",
      stored: null,
      bases: [1, 9],
      saved: true,
    },
    { name: "takes a trim that the server already holds", stored: wanted, bases: [1], saved: true },
    {
      name: "does not replace the range of another device",
      stored: { startSec: 50, endSec: 300 },
      bases: [1],
      saved: false,
    },
  ];
  for (const { bases, name, saved, stored } of trims) {
    const conflictApi = apiRoutes({
      ...prepareRoutes,
      ...workoutRoutes,
      [`GET ${detailPath}`]: [detailOk, changed(stored)],
      [`POST ${detailPath}/trim`]: [conflict, trimmedOk],
    });
    layer(appTest(detailPath, conflictApi.layer), { buildPerTest: true })("a conflict", (it) => {
      it.effect(name, () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* dragSlots(play, 27, 106);
          yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
          yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
          const confirm = HtmlLocator.role("group", { name: "Trim run" });
          if (saved) {
            yield* play.expect(confirm).toBeAbsent();
          } else {
            yield* play.expect(HtmlLocator.role("alert")).toHaveText("Changed elsewhere");
            // The reason is below the chart, off the screen of a phone.
            expect(scrolls.at(-1)).toStrictEqual({ behavior: "instant", block: "nearest" });
            // The run is now 50 s to 300 s, so the selected seconds are another part of it.
            yield* play.expect(HtmlLocator.role("region", { name: "Selected range" })).toBeAbsent();
            yield* play.expect(Locator.attr("data-selection")).toBeAbsent();
            yield* play
              .expect(HtmlLocator.role("button", { name: "Save as stretch" }))
              .toBeAbsent();
          }
          expect(yield* bodiesOf(sent(conflictApi, "POST"))).toStrictEqual(
            Arr.map(bases, (baseChangeSeq) => ({ ...wanted, baseChangeSeq })),
          );
        }),
      );
    });
  }

  const restoreApi = apiRoutes({
    ...prepareRoutes,
    ...workoutRoutes,
    [`GET ${detailPath}`]: [trimmedOk, changed({ startSec: 100, endSec: 400 }), detailOk],
    [`POST ${detailPath}/restore`]: [conflict, detailOk],
  });
  layer(appTest(detailPath, restoreApi.layer), { buildPerTest: true })("a conflict", (it) => {
    it.effect("sends the restore again when only the number changed", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Restore original" }));
        yield* play.expect(Locator.className("rr-trim-badge")).toBeAbsent();
        expect(Arr.map(sent(restoreApi, "POST"), ({ query }) => query)).toStrictEqual([
          "baseChangeSeq=2",
          "baseChangeSeq=9",
        ]);
      }),
    );
  });

  const rangeWrites = [
    {
      name: "restores the run, although the page has not read it again",
      action: "restore",
      stored: { startSec: 100, endSec: 400 },
      refused: false,
    },
    {
      name: "does not restore over the range of another device",
      action: "restore",
      stored: { startSec: 50, endSec: 300 },
      refused: true,
    },
    {
      name: "does not trim over the range of another device",
      action: "trim",
      stored: { startSec: 50, endSec: 300 },
      refused: true,
    },
  ];
  for (const { action, name, refused, stored } of rangeWrites) {
    /** Stores a range from the newest change number only. */
    const storeRange = ({ body, query }: Received) =>
      /baseChangeSeq\W+10\b/u.test(`${query}${body}`) ? changed(null, 11) : conflict;
    const editApi = apiRoutes({
      ...prepareRoutes,
      ...workoutRoutes,
      // The first read of the page, the read of the edit, the next read of the page, and the read of the range write.
      [`GET ${detailPath}`]: [trimmedOk, changed(stored), pending, changed(stored, 10), pending],
      [`PATCH ${detailPath}`]: [
        conflict,
        { status: 200, body: { version: 1, run: { ...workoutRun, changeSeq: 10 } } },
      ],
      [`POST ${detailPath}/restore`]: storeRange,
      [`POST ${detailPath}/trim`]: storeRange,
    });
    layer(appTest(detailPath, editApi.layer), { buildPerTest: true })(
      "an edit that is stored on top of a change of another device",
      (it) => {
        it.effect(name, () =>
          Effect.gen(function* () {
            const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
            yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
            yield* play.type(HtmlLocator.label("Title"), "Canal reps");
            yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
            yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
            if (action === "trim") {
              yield* dragSlots(play, 11, 159);
              yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
              yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
            } else {
              yield* play.click(HtmlLocator.role("button", { name: "Restore original" }));
            }
            if (refused) {
              yield* play.expect(HtmlLocator.role("alert")).toHaveText("Changed elsewhere");
              expect(sent(editApi, "POST")).toHaveLength(1);
            } else {
              yield* play.expect(Locator.className("rr-trim-badge")).toBeAbsent();
              expect(sent(editApi, "POST")).toHaveLength(2);
            }
          }),
        );
      },
    );
  }

  it("moves a range on a trimmed run to the original timeline", () => {
    expect(trimRequest(trimmedDetail, { startSec: 20, endSec: 80 })).toStrictEqual({
      startSec: 120,
      endSec: 180,
    });
    expect(trimRequest(workoutDetail, { startSec: 20, endSec: 80 })).toStrictEqual({
      startSec: 20,
      endSec: 80,
    });
  });
});

/** The `PUT /plan` bodies that a fake API received, decoded by the contract schema. */
const putBodies = (api: ReturnType<typeof apiRoutes>) =>
  Effect.flatMap(bodiesOf(sent(api, "PUT")), (bodies) =>
    Effect.forEach(bodies, (body) => Schema.decodeUnknownEffect(PutTrainingPlanRequest)(body)),
  );

const planOk = (plan: TrainingPlan | null) => ({ status: 200, body: { version: 1, plan } });

/** The text of each element. */
const textsOf = (nodes: ReadonlyArray<Locator.Node>): ReadonlyArray<string> =>
  Arr.map(nodes, (node) => Locator.textOf(node));

/** The entries of the applied changes list. */
const APPLIED_CHANGE = Locator.inside(
  HtmlLocator.role("list", { name: "Applied changes" }),
  HtmlLocator.role("listitem"),
);

/** The bar of a week in the season strip, by its accessible name. */
const seasonWeek = (name: string) =>
  Locator.inside(
    HtmlLocator.role("list", { name: /week season$/u }),
    Locator.attr("aria-label", name),
  );

/**
 * The plan that the API test of wave 3 stores: a marathon goal with a
 * target range, a long run in each week, a race week, and a vacation with a
 * note. The plan page must send each of these fields back as it got them.
 */
const apiFixturePlan: TrainingPlan = {
  goalRace: {
    name: "Rotterdam Marathon",
    date: "2027-04-11",
    distanceKm: 42.195,
    targetMinSec: 10_200,
    targetMaxSec: 10_500,
  },
  blockWeeks: [
    {
      weekNumber: 1,
      startDate: "2027-01-18",
      phase: "base",
      loadBudget: 320,
      longRunKm: 20,
      isDeload: false,
      isBRace: false,
    },
    {
      weekNumber: 12,
      startDate: "2027-04-05",
      phase: "race",
      loadBudget: 180,
      longRunKm: 42.2,
      isDeload: false,
      isBRace: false,
    },
  ],
  adaptations: [
    {
      id: "adapt-1",
      kind: "vacation",
      startDate: "2027-02-01",
      endDate: "2027-02-07",
      capacityPct: 60,
      note: "Alps week",
    },
  ],
  updatedAt: 1_797_000_000_000,
  changeSeq: 3,
  revision: 3,
};

describe("the persisted plan", () => {
  const weeks = blockWeeks("2026-12-14");
  const server = planServer([]);
  server.plan = { ...samplePlan, blockWeeks: weeks, adaptations: [] };
  const changedApi = apiRoutes({ ...workoutRoutes, ...server.routes });

  layer(appTest("/plan", changedApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("applies a change once, undoes it, and shows the saved weeks as they are", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const status = HtmlLocator.role("status");
        yield* play.expect(status).toHaveText("Saved");
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
        yield* play.expect(status).toHaveText("Saved");

        const [first] = yield* putBodies(changedApi);
        assert.isDefined(first);
        expect(first.baseRevision).toBe(4);
        expect(first.goalRace).toStrictEqual(samplePlan.goalRace);
        expect(Arr.map(first.blockWeeks, (week) => week.loadBudget)).toStrictEqual([
          300, 320, 340, 360, 114, 340, 420, 440, 460, 480, 500, 520,
        ]);
        expect(first.adaptations).toMatchObject([
          { kind: "vacation", startDate: "2027-01-11", endDate: "2027-01-17", capacityPct: 30 },
        ]);
        expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 5Remove"]);

        yield* play.click(HtmlLocator.role("button", { name: "Undo 1 change" }));
        yield* play.expect(HtmlLocator.role("list", { name: "Applied changes" })).toBeAbsent();
        yield* play.expect(status).toHaveText("Saved");
        const [, second] = yield* putBodies(changedApi);
        expect(second).toStrictEqual({
          goalRace: first.goalRace,
          blockWeeks: weeks,
          adaptations: [],
          baseRevision: 5,
        });

        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
        yield* play.expect(status).toHaveText("Saved");
        const bodies = yield* putBodies(changedApi);
        expect(bodies).toHaveLength(3);
        expect(bodies[2]).toStrictEqual({ ...first, baseRevision: 6 });

        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.Runs.href());
        yield* play.expect(HtmlLocator.role("list", { name: "12-week season" })).toBeAbsent();
        yield* router.navigate(AppRoute.Plan.href());
        yield* play.expect(status).toHaveText("Saved");
        expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 5"]);
        yield* play.expect(seasonWeek("Week 5, Build, budget 114")).toExist();
      }),
    );
  });

  const illServer = planServer([]);
  illServer.plan = { ...samplePlan, blockWeeks: weeks, adaptations: [] };
  const illApi = apiRoutes({ ...workoutRoutes, ...illServer.routes });

  layer(appTest("/plan", illApi.layer), { buildPerTest: true })("/plan of an ill runner", (it) => {
    it.effect("offers this week for an illness only, which then starts today", () =>
      Effect.gen(function* () {
        // The Wednesday of week 2.
        yield* TestClock.setTime(Date.UTC(2026, 11, 23, 10));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const card = HtmlLocator.role("region", { name: "Adapt plan" });
        const from = Locator.inside(card, Locator.tag("select"));
        const weeksOf = () => textsOf(play.root.all(Locator.inside(card, Locator.tag("option"))));
        yield* play.expect(from).toExist();
        expect(weeksOf()[0]).toBe("Week 3");
        yield* play.click(HtmlLocator.role("button", { name: "Illness" }));
        expect(weeksOf().slice(0, 2)).toStrictEqual(["Week 2", "Week 3"]);
        yield* play.change(from, "2");
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        const [body] = yield* putBodies(illApi);
        expect(body?.adaptations).toMatchObject([
          { kind: "illness", startDate: "2026-12-23", endDate: "2026-12-27", capacityPct: 40 },
        ]);
        expect(
          Arr.map(body?.blockWeeks ?? [], (week) => week.loadBudget).slice(0, 5),
        ).toStrictEqual([300, 183, 238, 324, 380]);

        // A later choice of another kind does not keep the week that is not on offer.
        yield* play.click(HtmlLocator.role("button", { name: "Vacation" }));
        expect(weeksOf()[0]).toBe("Week 3");
      }),
    );
  });

  const savedApi = apiRoutes({
    ...workoutRoutes,
    "/plan": planOk(samplePlan),
    "PUT /plan": planOk(samplePlan),
  });

  layer(appTest("/plan", savedApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("shows the saved weeks without the adaptations again and saves a new goal", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const goal = HtmlLocator.label("Target time");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        expect(HtmlLocator.value(play.root.get(goal))).toBe("1:40:00");
        expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 3"]);
        yield* play.expect(seasonWeek("Week 3, Base, budget 320")).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Remove Vacation, week 3" }))
          .toBeAbsent();

        yield* play.click(HtmlLocator.role("button", { name: "10 km" }));
        yield* play.type(goal, "45:00");
        yield* play.click(HtmlLocator.role("button", { name: "Save goal" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");

        const bodies = yield* putBodies(savedApi);
        expect(bodies).toStrictEqual([
          {
            goalRace: {
              name: "Half marathon",
              date: "2027-03-07",
              distanceKm: 10,
              targetMinSec: 2700,
              targetMaxSec: 2700,
            },
            blockWeeks: samplePlan.blockWeeks,
            adaptations: samplePlan.adaptations,
            baseRevision: 4,
          },
        ]);
      }),
    );
  });

  const fixtureApi = apiRoutes({
    ...workoutRoutes,
    "/plan": planOk(apiFixturePlan),
    "PUT /plan": planOk(apiFixturePlan),
  });

  layer(appTest("/plan", fixtureApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect(
      "keeps the long runs, the race week, the race and the vacation of a saved plan on a goal edit",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const goal = HtmlLocator.label("Target time");
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
          yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
          expect(HtmlLocator.value(play.root.get(goal))).toBe("2:52:30");
          yield* play.expect(seasonWeek("Week 1, Base, budget 320")).toExist();
          yield* play.expect(seasonWeek("Week 12, Race, budget 180")).toExist();
          expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 3"]);

          yield* play.type(goal, "2:48:00");
          yield* play.click(HtmlLocator.role("button", { name: "Save goal" }));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");

          const bodies = yield* putBodies(fixtureApi);
          expect(bodies).toStrictEqual([
            {
              goalRace: {
                name: "Rotterdam Marathon",
                date: "2027-04-11",
                distanceKm: 42.195,
                targetMinSec: 9930,
                targetMaxSec: 10_230,
              },
              blockWeeks: apiFixturePlan.blockWeeks,
              adaptations: apiFixturePlan.adaptations,
              baseRevision: 3,
            },
          ]);
        }),
    );
  });

  const invalidGoalApi = apiRoutes({ ...workoutRoutes, ...planServer([]).routes });

  layer(appTest("/plan", invalidGoalApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("sends no goal while the goal time does not parse, and keeps the plan changes", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const goal = HtmlLocator.label("Target time");
        const status = HtmlLocator.role("status");
        const store = HtmlLocator.role("button", { name: "Save goal" });
        yield* play.expect(status).toHaveText("Saved");
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
        yield* play.expect(status).toHaveText("Saved");

        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        yield* play.expect(store).toHaveAttribute("disabled", "");
        yield* play.type(goal, "xx");
        yield* play.expect(Locator.text("Use h:mm:ss")).toExist();
        yield* play.expect(goal).toHaveAttribute("aria-invalid", "true");
        yield* play.expect(store).toHaveAttribute("disabled", "");
        expect(yield* putBodies(invalidGoalApi)).toHaveLength(1);
        yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));

        yield* play.click(HtmlLocator.role("button", { name: "Remove Vacation, week 5" }));
        yield* play.expect(status).toHaveText("Saved");
        const bodies = yield* putBodies(invalidGoalApi);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toStrictEqual({
          goalRace: samplePlan.goalRace,
          blockWeeks: samplePlan.blockWeeks,
          adaptations: samplePlan.adaptations,
          baseRevision: 5,
        });
      }),
    );
  });

  /** The save state in the page head after a failure. */
  const failed = Locator.attr("data-save", "failed");

  const failingApi = apiRoutes({
    ...workoutRoutes,
    "GET /plan": [planOk(samplePlan), serverError, planOk(samplePlan)],
    "PUT /plan": [serverError, planOk(samplePlan)],
  });

  layer(appTest("/plan", failingApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect(
      "keeps the editor and the draft after a failed save, and saves it again on Retry",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
          yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
          yield* play.click(HtmlLocator.role("button", { name: "Apply plan change" }));
          yield* play
            .expect(Locator.inside(failed, HtmlLocator.role("alert")))
            .toHaveText("Plan not saved. Leveret does not answer.");
          yield* play.expect(HtmlLocator.role("list", { name: "12-week season" })).toExist();
          expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual([
            "Vacation, week 3",
            "Vacation, week 5Remove",
          ]);

          yield* play.click(Locator.inside(failed, HtmlLocator.role("button", { name: "Retry" })));
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
          yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
          const bodies = yield* putBodies(failingApi);
          expect(bodies).toHaveLength(2);
          expect(bodies[1]).toStrictEqual(bodies[0]);
          expect(bodies[0]?.adaptations).toHaveLength(2);
        }),
    );
  });

  it("finds the Monday of the week of an instant", () => {
    expect(mondayOf(Date.UTC(2026, 11, 17, 10))).toBe("2026-12-14");
    expect(mondayOf(Date.UTC(2026, 11, 14))).toBe("2026-12-14");
    expect(mondayOf(Date.UTC(2026, 11, 20, 23, 59))).toBe("2026-12-14");
    expect(mondayOf(0)).toBe("1969-12-29");
    expect(mondayOf(Date.UTC(1969, 11, 25))).toBe("1969-12-22");
  });

  /** Four build weeks from 2026-12-14, the block of the iPhone model tests. */
  const block: ReadonlyArray<PlanBlockWeek> = Arr.makeBy(4, (index) => ({
    weekNumber: index + 1,
    startDate: ["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04"][index] ?? "",
    phase: "build" as const,
    loadBudget: 400,
    longRunKm: 20,
    isDeload: false,
    isBRace: false,
  }));

  /** An adaptation for the block tests. */
  const adaptation = (
    kind: PlanAdaptation["kind"],
    startDate: string,
    endDate: string,
    capacityPct: number,
  ): PlanAdaptation => ({ id: kind, kind, startDate, endDate, capacityPct });

  /** The weeks of the block after one adaptation. */
  const applied = (change: PlanAdaptation): ReadonlyArray<PlanBlockWeek> =>
    withAdaptation({ weeks: block, adaptations: [] }, change).weeks;

  it("applies an adaptation as the iPhone does", () => {
    const vacation = applied(adaptation("vacation", "2026-12-21", "2026-12-27", 30));
    expect(vacation[0]).toStrictEqual(block[0]);
    expect(vacation[1]).toMatchObject({ loadBudget: 120, longRunKm: 6 });
    expect(vacation[2]).toMatchObject({ loadBudget: 340, longRunKm: 17 });
    expect(vacation[3]).toStrictEqual(block[3]);

    const illness = applied(adaptation("illness", "2026-12-14", "2026-12-17", 30));
    expect(Arr.map(illness, (week) => week.loadBudget)).toStrictEqual([240, 280, 360, 400]);

    const race = applied(adaptation("b_race", "2026-12-30", "2026-12-30", 85));
    expect(Arr.map(race, (week) => week.isBRace)).toStrictEqual([false, false, true, false]);

    const later = adaptation("missed_week", "2027-06-01", "2027-06-07", 0);
    expect(applied(later)).toStrictEqual(block);
    const reversed = adaptation("vacation", "2026-12-27", "2026-12-21", 0);
    expect(applied(reversed)).toStrictEqual(block);
  });

  it("removes an adaptation of this visit and applies the later ones again", () => {
    const held = adaptation("vacation", "2026-12-21", "2026-12-27", 60);
    const start: PlanBlock = { weeks: block, adaptations: [held] };
    const illness = adaptation("illness", "2026-12-28", "2027-01-03", 50);
    const race = adaptation("b_race", "2027-01-06", "2027-01-06", 85);
    const afterIllness = withAdaptation(start, illness);
    const afterRace = withAdaptation(afterIllness, race);
    const edit = { block: afterRace, history: [start, afterIllness] };

    expect(withoutAdaptation(edit, 0)).toBeNull();
    expect(withoutAdaptation(edit, 2)).toStrictEqual({ block: afterIllness, history: [start] });
    expect(withoutAdaptation(edit, 1)).toStrictEqual({
      block: withAdaptation(start, race),
      history: [start],
    });
  });

  it("keeps the race, the date and the target width of a goal race for a new goal time", () => {
    const race = apiFixturePlan.goalRace;
    const form = goalFormOf(race, "km");
    expect(goalRaceOf(form, race, null, "km")).toStrictEqual(race);
    expect(goalRaceOf({ ...form, time: "2:45:00" }, race, null, "km")).toStrictEqual({
      ...race,
      targetMinSec: 9750,
      targetMaxSec: 10_050,
    });
    expect(
      goalRaceOf({ ...form, distance: "half", time: "1:30:00" }, race, null, "km"),
    ).toStrictEqual({
      name: "Rotterdam Marathon",
      date: "2027-04-11",
      distanceKm: 21.0975,
      targetMinSec: 5400,
      targetMaxSec: 5400,
    });
    expect(goalRaceOf(form, race, "2027-04-12", "km")).toBeNull();
    expect(goalRaceOf({ ...form, distance: "other", length: "x" }, race, null, "km")).toBeNull();
  });

  it("opens a goal below one hour as a time that the form accepts", () => {
    const tenMiles = {
      name: "Ten miles",
      date: "2027-04-11",
      distanceKm: 16.09,
      targetMinSec: 3500,
      targetMaxSec: 3500,
    };
    // The form rounds the length of this race up to 15 km, where a goal time needs its hours.
    const almost15 = { ...tenMiles, distanceKm: 14.999 };
    const tenKm = { ...tenMiles, distanceKm: 10 };
    expect(goalFormOf(tenMiles, "km").time).toBe("0:58:20");
    expect(goalFormOf(tenKm, "km").time).toBe("58:20");
    for (const race of [tenMiles, almost15, tenKm]) {
      expect(goalRaceOf(goalFormOf(race, "km"), race, null, "km")).toStrictEqual(race);
      expect(goalRaceOf(goalFormOf(race, "mi"), race, null, "mi")).toStrictEqual(race);
    }
  });
});

describe("the account card of the settings", () => {
  const sessionsApi = apiRoutes({
    ...prepareRoutes,
    "/account/sessions": [
      { status: 200, body: { version: 1, sessions: sampleSessions } },
      {
        status: 200,
        body: {
          version: 1,
          sessions: Arr.filter(sampleSessions, (session) => session.id !== "session_phone"),
        },
      },
    ],
    "DELETE /account/sessions/session_phone": {
      status: 200,
      body: { version: 1, revokedSessionId: "session_phone" },
    },
  });

  layer(appTest("/settings", sessionsApi.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("lists the sessions with this device first and revokes another device", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        const revokePhone = HtmlLocator.role("button", { name: "Sign out iPhone" });
        yield* play.expect(revokePhone).toExist();
        expect(textsOf(play.root.all(Locator.className("rr-set-session")))).toStrictEqual([
          "Web browserThis deviceFull access Added 3 Oct 2026Current",
          "iPhoneFull access Added 21 Sep 2026Sign out",
          "Apple WatchWatch access Added 10 Sep 2026Unpair",
        ]);
        yield* play
          .expect(HtmlLocator.role("button", { name: "Sign out Web browser" }))
          .toBeAbsent();

        yield* play.click(revokePhone);
        yield* play.expect(revokePhone).toBeAbsent();
        expect(urlsOf(sent(sessionsApi, "DELETE"))).toStrictEqual([
          "http://api.test/account/sessions/session_phone",
        ]);
        expect(textsOf(play.root.all(Locator.className("rr-set-session")))).toHaveLength(2);
      }),
    );

    it.effect("downloads all data as a JSON archive", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        for (const name of [/^Export data/u, "Download"]) {
          const link = HtmlLocator.role("link", { name });
          yield* play.expect(link).toHaveAttribute("href", "/api/account/export?page-user=user-1");
          yield* play.expect(link).toHaveAttribute("download", "leveret-export.json");
        }
      }),
    );

    it.effect("links each archive of the recordings with its size", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.expect(Locator.className("rr-set-archives")).toExist();
        const links = play.root.all(
          Locator.inside(Locator.className("rr-set-archives"), HtmlLocator.role("link")),
        );
        expect(textsOf(links)).toStrictEqual([
          "Recordings 1 of 384 MB",
          "Recordings 2 of 31.0 GB",
          "Recordings 3 of 3312 KB",
        ]);
        expect(Arr.map(links, (link) => link.attrs?.["href"])).toStrictEqual(
          Arr.makeBy(3, (index) => `/api/account/export/files?archive=${index}&page-user=user-1`),
        );
      }),
    );
  });

  layer(
    appTest(
      "/settings",
      apiRoutes({
        ...prepareRoutes,
        "/account/export/archives": {
          status: 200,
          body: { ...sampleArchives, oversizedRuns: [{ runId: "run-1", bytes: 5_200_000_000 }] },
        },
      }).layer,
    ),
  )("/settings with a run above the limit of an archive", (it) => {
    it.effect("shows the count and the size of the runs that no archive holds", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.expect(Locator.text("Too large to download")).toExist();
        yield* play.expect(Locator.text("1\u00A0run, 5.2 GB")).toExist();
      }),
    );
  });

  const banners = Locator.inside(
    Locator.className("rr-set-account"),
    Locator.className("rr-banner"),
  );

  layer(
    appTest(
      "/settings",
      apiRoutes({
        ...prepareRoutes,
        "/account/sessions": serverError,
        "/account/deletion": serverError,
        "/account/export/archives": serverError,
      }).layer,
    ),
    { buildPerTest: true },
  )("/settings without an answer for the account", (it) => {
    it.effect("shows one banner for each part that did not load", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.expect(HtmlLocator.role("region", { name: "Privacy & data" })).toExist();
        yield* play.expect(Locator.text("No public profile, no social feed, no ads")).toBeAbsent();
        expect(textsOf(play.root.all(banners))).toStrictEqual(
          Arr.makeBy(3, () => "Leveret does not answer.Try again"),
        );
      }),
    );
  });

  layer(
    appTest(
      "/settings",
      apiRoutes({
        ...prepareRoutes,
        "/account/sessions": [
          { status: 200, body: { version: 1, sessions: sampleSessions } },
          serverError,
        ],
        "GET /account/deletion": [{ status: 200, body: sampleDeletion }, serverError],
        "/account/export/archives": [{ status: 200, body: sampleArchives }, serverError],
        "DELETE /account/sessions/session_phone": {
          status: 200,
          body: { version: 1, revokedSessionId: "session_phone" },
        },
      }).layer,
    ),
    { buildPerTest: true },
  )("/settings with an old account", (it) => {
    it.effect("marks each part that shows old values", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        yield* play.click(HtmlLocator.role("button", { name: "Sign out iPhone" }));
        yield* play.expect(Locator.attr("data-counts")).toExist();
        expect(textsOf(play.root.all(banners))).toStrictEqual([
          "Not refreshedRetry",
          "Not refreshedRetry",
        ]);
      }),
    );
  });

  const scheduled = { ...sampleDeletion, scheduledFor: "2026-12-31T08:00:00.000Z" };
  const deletionRoutes = {
    ...prepareRoutes,
    "GET /account/deletion": [
      { status: 200, body: sampleDeletion },
      { status: 200, body: scheduled },
      { status: 200, body: sampleDeletion },
    ],
    "POST /account/deletion": { status: 200, body: scheduled },
    "DELETE /account/deletion": { status: 200, body: sampleDeletion },
  };
  const deletionApi = apiRoutes(deletionRoutes);

  layer(appTest("/settings", deletionApi.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("schedules the deletion after two steps and cancels it", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.UTC(2026, 11, 17, 10));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        const ask = HtmlLocator.role("button", { name: "Delete account" });
        const confirm = HtmlLocator.role("group", { name: "Delete account" });
        yield* play
          .expect(Locator.attr("data-counts"))
          .toHaveText(
            "12 runs, 1 route, 3 workouts, 1 scheduled run, 1 stretch, 2 shoes, 3 sessions",
          );

        yield* play.click(ask);
        yield* play.expect(confirm).toHaveText(/Estimated deletion31 Dec 2026/u);
        yield* play.click(HtmlLocator.role("button", { name: "Keep account" }));
        yield* play.expect(confirm).toBeAbsent();
        expect(sent(deletionApi, "POST")).toHaveLength(0);

        yield* play.click(ask);
        yield* play.click(HtmlLocator.role("button", { name: "Schedule deletion" }));
        yield* play
          .expect(Locator.text("Deletion scheduled for 31 Dec 2026"))
          .toHaveAttribute("role", "status");
        yield* play.expect(ask).toBeAbsent();
        expect(urlsOf(sent(deletionApi, "POST"))).toStrictEqual([
          "http://api.test/account/deletion",
        ]);

        yield* play.click(HtmlLocator.role("button", { name: "Cancel deletion" }));
        yield* play.expect(ask).toExist();
        yield* play.expect(Locator.text("Deletion scheduled for 31 Dec 2026")).toBeAbsent();
        expect(urlsOf(sent(deletionApi, "DELETE"))).toStrictEqual([
          "http://api.test/account/deletion",
        ]);
      }),
    );
  });

  layer(appTest("/settings", apiRoutes(deletionRoutes).layer), { buildPerTest: true })(
    "/settings beside another tab",
    (it) => {
      it.effect("tells the other tabs to check the session at each change of the deletion", () =>
        Effect.gen(function* () {
          const markers: Array<string> = [];
          const setItem = (_: string, value: string) => {
            markers.push(value);
          };
          vi.stubGlobal("localStorage", { getItem: () => markers.at(-1) ?? null, setItem });
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          expect(markers).toHaveLength(1);
          yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
          yield* play.click(HtmlLocator.role("button", { name: "Delete account" }));
          yield* play.click(HtmlLocator.role("button", { name: "Schedule deletion" }));
          expect(markers).toHaveLength(2);
          yield* play.click(HtmlLocator.role("button", { name: "Cancel deletion" }));
          expect(markers).toHaveLength(3);
          expect(new Set(markers).size).toBe(3);
          // The tab that changes the deletion keeps its page.
          yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toExist();
        }).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals()))),
      );
    },
  );

  it("names the counts of a deletion in the singular and the plural", () => {
    expect(
      deletionCountsText({
        runs: 1,
        routes: 0,
        stretches: 2,
        shoes: 1,
        workouts: 1,
        scheduledRuns: 2,
        sessions: 1,
      }),
    ).toBe(
      "1\u00A0run, 0\u00A0routes, 1\u00A0workout, 2\u00A0scheduled runs, 2\u00A0stretches, 1\u00A0shoe, 1\u00A0session",
    );
  });
});

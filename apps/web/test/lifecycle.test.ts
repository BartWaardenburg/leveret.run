import { assert, describe, expect, it, layer } from "@effect/vitest";
import { PutTrainingPlanRequest, type TrainingPlan } from "@leveret/contract/Plan";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { trimRequest } from "../src/app/pages/RunReviewPage.ts";
import { deletionCountsText } from "../src/app/pages/settings/AccountCard.ts";
import { mondayOf, planRequest, planState, seasonFromPlan, seasonWeeks } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  bodiesOf,
  prepareRoutes,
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
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), api, TestFiles.layer).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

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
        yield* play.expect(link).toHaveAttribute("href", `/api/runs/${workoutRun.id}/export`);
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
        yield* play.type(HtmlLocator.label("Start"), "100");
        yield* play.type(HtmlLocator.label("End"), "400");
        yield* play.expect(strip).toHaveAttribute("data-range", "100-400");

        yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
        yield* play.expect(confirm).toHaveText(/^Duration 1:02:05 → to 5:00/u);
        yield* play
          .expect(Locator.inside(confirm, Locator.text("Original recording is kept.")))
          .toExist();
        expect(sent(api, "POST")).toHaveLength(0);

        yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
        yield* play.expect(badge).toHaveText("Trimmed (1:40–6:40)");
        yield* play.expect(strip).toBeAbsent();
        const trims = sent(api, "POST");
        expect(urlsOf(trims)).toStrictEqual([`http://api.test${detailPath}/trim`]);
        expect(yield* bodiesOf(trims)).toStrictEqual([{ startSec: 100, endSec: 400 }]);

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
        yield* play.type(HtmlLocator.label("Start"), "100");
        yield* play.type(HtmlLocator.label("End"), "400");
        yield* play.click(trim);
        yield* play.expect(confirm).toExist();
        yield* play.click(Locator.inside(confirm, HtmlLocator.role("button", { name: "Cancel" })));
        yield* play.expect(confirm).toBeAbsent();

        yield* play.type(HtmlLocator.label("End"), "109");
        yield* play
          .expect(HtmlLocator.role("region", { name: "Selected range" }))
          .toHaveAttribute("data-range", "100-109");
        yield* play.expect(trim).toHaveAttribute("disabled", "");
        expect(sent(cancelApi, "POST")).toHaveLength(0);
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
        message: "Trimmed run must keep at least 10 seconds.",
      },
    },
  });

  layer(appTest(detailPath, failingApi.layer), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("keeps the confirmation open and shows the reason of a refused trim", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(HtmlLocator.label("Start"), "100");
        yield* play.type(HtmlLocator.label("End"), "400");
        yield* play.click(HtmlLocator.role("button", { name: "Trim to selection" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply trim" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Trimmed run must keep at least 10 seconds.");
        yield* play.expect(HtmlLocator.role("group", { name: "Trim run" })).toExist();
        yield* play.expect(Locator.className("rr-trim-badge")).toBeAbsent();
      }),
    );
  });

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

/** The saved plan that the API sends back for a draft with a vacation in week 5. */
const savedVacationPlan: TrainingPlan = {
  ...planRequest({
    distance: "half",
    goalSec: 6300,
    startDate: "2026-12-14",
    raceDate: null,
    weeks: seasonWeeks(41.5),
    changes: [{ kind: "vacation", week: 5 }],
  }),
  updatedAt: 1_797_000_000_000,
  changeSeq: 1,
};

/** The `PUT /plan` bodies that a fake API received, decoded by the contract schema. */
const putBodies = (api: ReturnType<typeof apiRoutes>) =>
  Effect.flatMap(bodiesOf(sent(api, "PUT")), (bodies) =>
    Effect.forEach(bodies, (body) => Schema.decodeUnknownEffect(PutTrainingPlanRequest)(body)),
  );

/** The epoch milliseconds of a `YYYY-MM-DD` date at 00:00 UTC. */
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00.000Z`);

/** The days from `from` to each date, or `NaN` without a start. */
const daysAfter = (from: string | undefined, dates: ReadonlyArray<string>): ReadonlyArray<number> =>
  Arr.map(dates, (date) => (dayMs(date) - dayMs(from ?? "")) / 86_400_000);

const planOk = (plan: TrainingPlan | null) => ({ status: 200, body: { version: 1, plan } });

/** The text of each element. */
const textsOf = (nodes: ReadonlyArray<Locator.Node>): ReadonlyArray<string> =>
  Arr.map(nodes, (node) => Locator.textOf(node));

/** The entries of the applied changes list. */
const APPLIED_CHANGE = Locator.inside(
  HtmlLocator.role("list", { name: "Applied changes" }),
  HtmlLocator.role("listitem"),
);

describe("the persisted plan", () => {
  const starterApi = apiRoutes({
    ...workoutRoutes,
    "GET /plan": [planOk(null), planOk(savedVacationPlan)],
    "PUT /plan": [planOk(savedVacationPlan), planOk({ ...savedVacationPlan, adaptations: [] })],
  });

  layer(appTest("/plan", starterApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect(
      "saves the starter plan with a change, keeps it after navigation, and undoes it",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const status = HtmlLocator.role("status");
          yield* play.expect(status).toHaveText("Starter plan");
          yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
          yield* play.click(HtmlLocator.role("button", { name: "Apply change" }));
          yield* play.expect(status).toHaveText("Saved");

          const [first] = yield* putBodies(starterApi);
          assert.isDefined(first);
          expect(first.goalRace).toMatchObject({
            name: "Half marathon",
            distanceKm: 21.0975,
            targetMinSec: 6300,
            targetMaxSec: 6300,
          });
          expect(Arr.map(first.blockWeeks, (week) => week.weekNumber)).toStrictEqual(
            Arr.range(1, 12),
          );
          const starts = Arr.map(first.blockWeeks, (week) => week.startDate);
          expect(Arr.map(starts, (start) => mondayOf(dayMs(start)))).toStrictEqual(starts);
          expect(daysAfter(starts[0], starts)).toStrictEqual(Arr.makeBy(12, (week) => week * 7));
          expect(
            Arr.map(first.adaptations, (change) => [change.kind, change.capacityPct]),
          ).toStrictEqual([["vacation", 30]]);
          expect(Arr.map(first.adaptations, (change) => change.startDate)).toStrictEqual([
            starts[4],
          ]);
          expect(
            Arr.map(first.adaptations, (change) => daysAfter(change.startDate, [change.endDate])),
          ).toStrictEqual([[13]]);
          expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 5Remove"]);

          const router = yield* Router.Router;
          yield* router.navigate(AppRoute.Runs.href());
          yield* play.expect(HtmlLocator.role("list", { name: "12-week season" })).toBeAbsent();
          yield* router.navigate(AppRoute.Plan.href());
          yield* play.expect(status).toHaveText("Saved");
          expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 5Remove"]);

          yield* play.click(HtmlLocator.role("button", { name: "Undo 1 change" }));
          yield* play.expect(HtmlLocator.role("list", { name: "Applied changes" })).toBeAbsent();
          yield* play.expect(status).toHaveText("Saved");
          const bodies = yield* putBodies(starterApi);
          expect(bodies).toHaveLength(2);
          const [, second] = bodies;
          assert.isDefined(second);
          expect(second.adaptations).toStrictEqual([]);
          expect(Arr.map(second.blockWeeks, (week) => week.startDate)).toStrictEqual(
            Arr.map(savedVacationPlan.blockWeeks, (week) => week.startDate),
          );
        }),
    );
  });

  const savedApi = apiRoutes({
    ...workoutRoutes,
    "/plan": planOk(samplePlan),
    "PUT /plan": planOk({ ...samplePlan, adaptations: [] }),
  });

  layer(appTest("/plan", savedApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("loads the saved plan, removes its change, and saves a new race and goal", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const goal = HtmlLocator.label("Goal time");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(HtmlLocator.value(play.root.get(goal))).toBe("1:40:00");
        expect(textsOf(play.root.all(APPLIED_CHANGE))).toStrictEqual(["Vacation, week 3Remove"]);
        const season = HtmlLocator.role("list", { name: "12-week season" });
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", "Week 3, Base, load 96")))
          .toExist();

        yield* play.click(HtmlLocator.role("button", { name: "Remove Vacation, week 3" }));
        yield* play
          .expect(Locator.inside(season, Locator.attr("aria-label", "Week 3, Base, load 320")))
          .toExist();
        yield* play.change(HtmlLocator.role("combobox", { name: "Distance" }), "10k");
        yield* play.type(goal, "45:00");
        yield* play.change(goal, "45:00");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");

        const bodies = yield* putBodies(savedApi);
        expect(bodies).toHaveLength(3);
        expect(bodies[0]?.adaptations).toStrictEqual([]);
        expect(bodies[0]?.blockWeeks[0]?.startDate).toBe("2026-12-14");
        expect(bodies[0]?.goalRace).toStrictEqual(samplePlan.goalRace);
        expect(bodies[1]?.goalRace).toMatchObject({
          name: "10 km",
          distanceKm: 10,
          targetMinSec: 2760,
          date: "2027-03-07",
        });
        expect(bodies[2]?.goalRace?.targetMinSec).toBe(2700);
      }),
    );
  });

  const failingApi = apiRoutes({
    ...workoutRoutes,
    "PUT /plan": [serverError, planOk(savedVacationPlan)],
  });

  layer(appTest("/plan", failingApi.layer), { buildPerTest: true })("/plan", (it) => {
    it.effect("shows a failed save and saves the same plan again on Retry", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Preview change" }));
        yield* play.click(HtmlLocator.role("button", { name: "Apply change" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Plan not saved. The API does not answer.");
        yield* play.click(HtmlLocator.role("button", { name: "Retry" }));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        const bodies = yield* putBodies(failingApi);
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toStrictEqual(bodies[0]);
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

  it("reads a saved plan back as the same race, goal and changes", () => {
    expect(planState(samplePlan)).toStrictEqual({
      distance: "half",
      goalSec: 6000,
      changes: [{ kind: "vacation", week: 3 }],
    });
    const changes = [
      { kind: "missed_week" as const, week: 2 },
      { kind: "b_race" as const, week: 7 },
    ];
    const request = planRequest({
      distance: "marathon",
      goalSec: 13_500,
      startDate: "2026-12-14",
      raceDate: null,
      weeks: seasonWeeks(50),
      changes,
    });
    expect(request.goalRace?.date).toBe("2027-03-07");
    expect(request.adaptations[0]).toMatchObject({
      kind: "missed_week",
      startDate: "2026-12-21",
      endDate: "2027-01-03",
      capacityPct: 0,
    });
    expect(Arr.map(request.blockWeeks, (week) => week.isBRace)).toStrictEqual(
      Arr.map(Arr.range(1, 12), (week) => week === 7),
    );
    expect(Arr.map(request.blockWeeks, (week) => week.isDeload)).toStrictEqual(
      Arr.map(Arr.range(1, 12), (week) => week === 4 || week === 8),
    );
    const saved = { ...request, updatedAt: 1, changeSeq: 1 };
    expect(planState(saved)).toStrictEqual({ distance: "marathon", goalSec: 13_500, changes });
    expect(seasonFromPlan(saved)).toStrictEqual(seasonWeeks(50));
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
        const revokePhone = HtmlLocator.role("button", { name: "Revoke iPhone" });
        yield* play.expect(revokePhone).toExist();
        expect(textsOf(play.root.all(Locator.className("rr-session")))).toStrictEqual([
          "Web browserFullThis deviceAdded 3 Oct 2026",
          "iPhoneFullAdded 21 Sep 2026Revoke",
          "Apple WatchWatchAdded 10 Sep 2026Revoke",
        ]);
        yield* play.expect(HtmlLocator.role("button", { name: "Revoke Web browser" })).toBeAbsent();

        yield* play.click(revokePhone);
        yield* play.expect(revokePhone).toBeAbsent();
        expect(urlsOf(sent(sessionsApi, "DELETE"))).toStrictEqual([
          "http://api.test/account/sessions/session_phone",
        ]);
        expect(textsOf(play.root.all(Locator.className("rr-session")))).toHaveLength(2);
      }),
    );

    it.effect("downloads all data as a JSON archive", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        for (const name of ["Export all data", "Export first"]) {
          const link = HtmlLocator.role("link", { name });
          yield* play.expect(link).toHaveAttribute("href", "/api/account/export");
          yield* play.expect(link).toHaveAttribute("download", "leveret-export.json");
        }
      }),
    );
  });

  const scheduled = { ...sampleDeletion, scheduledFor: "2026-12-31T08:00:00.000Z" };
  const deletionApi = apiRoutes({
    ...prepareRoutes,
    "GET /account/deletion": [
      { status: 200, body: sampleDeletion },
      { status: 200, body: scheduled },
      { status: 200, body: sampleDeletion },
    ],
    "POST /account/deletion": { status: 200, body: scheduled },
    "DELETE /account/deletion": { status: 200, body: sampleDeletion },
  });

  layer(appTest("/settings", deletionApi.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("schedules the deletion after two steps and cancels it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const ask = HtmlLocator.role("button", { name: "Delete account" });
        const confirm = HtmlLocator.role("group", { name: "Delete account" });
        yield* play
          .expect(Locator.attr("data-counts"))
          .toHaveText("12 runs · 1 route · 1 stretch · 2 shoes · 3 sessions");

        yield* play.click(ask);
        yield* play.expect(confirm).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Keep account" }));
        yield* play.expect(confirm).toBeAbsent();
        expect(sent(deletionApi, "POST")).toHaveLength(0);

        yield* play.click(ask);
        yield* play.click(HtmlLocator.role("button", { name: "Schedule deletion (14-day grace)" }));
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

  it("names the counts of a deletion in the singular and the plural", () => {
    expect(deletionCountsText({ runs: 1, routes: 0, stretches: 2, shoes: 1, sessions: 1 })).toBe(
      "1 run · 0 routes · 2 stretches · 1 shoe · 1 session",
    );
  });
});

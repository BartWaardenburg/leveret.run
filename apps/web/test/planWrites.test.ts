/** The writes of the plan page while another device changes the plan, or while the server gives no answer. */
import { describe, expect, layer } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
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
import { clockText } from "../src/app/format.ts";
import { goalSeconds } from "../src/app/plan.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, bodiesOf, prepareRoutes, samplePlan, sent } from "./apiFake.ts";
import { type PlanServer, planServer } from "./planFake.ts";
import { goToPage } from "./support/pageMoves.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const time = HtmlLocator.label("Target time");
const status = HtmlLocator.role("status");
const conflict = HtmlLocator.role("region", { name: "Changed elsewhere" });
const failed = Locator.attr("data-save", "failed");
/** The goal race in the header of the race page, and the time to it. */
const headerGoal = Locator.className("rr-workspace-detail");
const headerRaceIn = Locator.className("rr-workspace-note");
const headerValue = (cell: string) =>
  Locator.inside(Locator.attr("data-cell", cell), Locator.tag("dd"));
const noTime = TestClock.adjust("30 seconds");

/** The plan after a change on another device: a new race name and a lighter week 1. */
const newerPlan: TrainingPlan = {
  ...samplePlan,
  revision: 5,
  goalRace:
    samplePlan.goalRace === null ? null : { ...samplePlan.goalRace, name: "Phone half marathon" },
  blockWeeks: Arr.map(samplePlan.blockWeeks, (week) =>
    week.weekNumber === 1 ? { ...week, loadBudget: 200 } : week,
  ),
};

/** The target time of the stored plan, which the header shows during a conflict. */
const storedTarget = clockText(newerPlan.goalRace === null ? 0 : goalSeconds(newerPlan.goalRace));

const openPlan = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("heading", { name: "Training plan" })).toExist();
  return play;
});

type Play = Effect.Success<typeof openPlan>;

/** Opens the goal form on the race page, types a goal time and sends it. `before` runs while the form is open. */
const storeGoal = (play: Play, text: string, before: () => void = () => undefined) =>
  Effect.gen(function* () {
    yield* goToPage("/plan/race");
    yield* play.click(button("Edit goal"));
    yield* play.type(time, text);
    before();
    yield* play.click(button("Save goal"));
  });

const adapt = (play: Play) =>
  Effect.gen(function* () {
    yield* play.click(button("Preview change"));
    yield* play.click(button("Apply plan change"));
  });

const planTest = <E>(
  name: string,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
  plan: TrainingPlan | null = samplePlan,
): void => {
  const server = planServer([]);
  server.plan = plan;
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

/** The base revisions of the plan writes, in order. */
const baseRevisions = (api: ApiFake) =>
  Effect.map(bodiesOf(sent(api, "PUT")), (bodies) =>
    Arr.map(bodies, (body) =>
      typeof body === "object" && body !== null && "baseRevision" in body
        ? body.baseRevision
        : "none",
    ),
  );

describe("a plan that another device changed first", () => {
  planTest("stays as it is, and the runner can use it", (play, server, api) =>
    Effect.gen(function* () {
      yield* storeGoal(play, "1:35:00", () => {
        server.plan = newerPlan;
      });
      yield* play.expect(conflict).toExist();
      yield* play.expect(conflict).toBeFocused();
      expect(server.plan).toStrictEqual(newerPlan);
      expect(yield* baseRevisions(api)).toStrictEqual([4]);
      yield* play.expect(conflict).toHaveText(/Phone half marathon/u);
      yield* play.expect(conflict).toHaveText(/1:35:00/u);
      yield* play.expect(headerGoal).toHaveText("Phone half marathon");
      yield* play.expect(headerRaceIn).toHaveText("in 10 weeks");
      yield* play.expect(headerValue("target")).toHaveText(storedTarget);

      yield* play.click(button("Use newer plan"));
      yield* play.expect(conflict).toBeAbsent();
      yield* play.expect(status).toHaveText("Saved");
      expect(server.plan).toStrictEqual(newerPlan);
      yield* play.expect(HtmlLocator.role("region", { name: "Race goal" })).toHaveText(/Phone/u);
    }),
  );

  planTest("takes the goal of the runner and keeps its own weeks", (play, server, api) =>
    Effect.gen(function* () {
      yield* storeGoal(play, "1:35:00", () => {
        server.plan = newerPlan;
      });
      yield* play.click(button("Use my change"));
      yield* play.expect(status).toHaveText("Saved");
      yield* play.expect(conflict).toBeAbsent();
      expect(yield* baseRevisions(api)).toStrictEqual([4, 5]);
      expect(server.plan?.goalRace).toMatchObject({ targetMinSec: 5700, targetMaxSec: 5700 });
      expect(server.plan?.blockWeeks).toStrictEqual(newerPlan.blockWeeks);
    }),
  );

  planTest("gets the change of a week on top of its own weeks", (play, server) =>
    Effect.gen(function* () {
      server.plan = newerPlan;
      yield* adapt(play);
      yield* play.click(button("Use my change"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.plan?.goalRace?.name).toBe("Phone half marathon");
      expect(server.plan?.blockWeeks[0]?.loadBudget).toBe(200);
      expect(server.plan?.adaptations).toHaveLength(2);
    }),
  );

  planTest("asks again when it changes once more", (play, server) =>
    Effect.gen(function* () {
      yield* storeGoal(play, "1:35:00", () => {
        server.plan = newerPlan;
      });
      const third = { ...newerPlan, revision: 6, updatedAt: 1 };
      server.plan = third;
      yield* play.click(button("Use my change"));
      yield* play.expect(conflict).toExist();
      expect(server.plan).toStrictEqual(third);
    }),
  );

  planTest(
    "is a conflict for a first plan too",
    (play, server) =>
      Effect.gen(function* () {
        yield* goToPage("/plan/race");
        yield* play.click(button("Add goal"));
        yield* play.type(time, "1:35:00");
        yield* play.change(HtmlLocator.label("Race date"), "2027-03-07");
        server.plan = newerPlan;
        yield* play.click(button("Save goal"));
        yield* play.expect(conflict).toExist();
        expect(server.plan).toStrictEqual(newerPlan);
      }),
    null,
  );
});

describe("a plan write without an answer", () => {
  planTest("ends with a failure, keeps the goal, and Retry stores it", (play, server) =>
    Effect.gen(function* () {
      server.next = "never arrives";
      yield* storeGoal(play, "1:35:00");
      yield* play.expect(status).toHaveText("Saving");
      yield* noTime;
      yield* play.expect(HtmlLocator.role("alert")).toHaveText("Leveret does not answer.");
      expect(HtmlLocator.value(play.root.get(time))).toBe("1:35:00");
      yield* play.click(button("Retry"));
      yield* play.expect(status).toHaveText("Saved");
      yield* play.expect(time).toBeAbsent();
      expect(server.plan?.goalRace?.targetMinSec).toBe(5700);
    }),
  );

  planTest("settles by itself when the server has the change", (play, server, api) =>
    Effect.gen(function* () {
      server.next = "loses the answer";
      yield* adapt(play);
      yield* play.expect(status).toHaveText("Saved");
      yield* play.expect(failed).toBeAbsent();
      expect(sent(api, "PUT")).toHaveLength(1);
      expect(server.plan?.revision).toBe(5);
      yield* play.click(button("Undo 1 change"));
      yield* play.expect(status).toHaveText("Saved");
      expect(server.plan?.blockWeeks).toStrictEqual(samplePlan.blockWeeks);
    }),
  );

  planTest("does not wait after Back, and Discard drops it", (play, server) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      server.next = "never arrives";
      yield* adapt(play);
      yield* router.navigate(AppRoute.Watch.href());
      yield* play.click(button("Leave"));
      yield* TestHost.settle;
      yield* router.back;
      yield* TestHost.settle;
      yield* play.expect(Locator.inside(failed, HtmlLocator.role("alert"))).toExist();
      yield* play.click(button("Discard"));
      yield* play.expect(failed).toBeAbsent();
      yield* play.expect(status).toHaveText("Saved");
      expect(server.plan).toStrictEqual(samplePlan);
    }),
  );
});

describe("the goal of the header", () => {
  planTest(
    "is absent as on the page, and appears with the first goal",
    (play, server) =>
      Effect.gen(function* () {
        yield* play.expect(headerGoal).toBeAbsent();
        yield* play.expect(HtmlLocator.role("heading", { name: "No goal" })).toExist();
        yield* play.expect(button("Build plan")).toBeAbsent();
        yield* play.expect(button("Preview change")).toBeAbsent();

        yield* goToPage("/plan/race");
        yield* play.expect(HtmlLocator.role("table", { name: "Predictions" })).toExist();
        yield* play.click(button("Add goal"));
        yield* play.type(time, "1:35:00");
        yield* play.change(HtmlLocator.label("Race date"), "2027-03-07");
        yield* play.click(button("Save goal"));
        yield* play.expect(status).toHaveText("Saved");
        yield* play.expect(headerGoal).toHaveText("Half marathon");
        yield* play.expect(headerRaceIn).toHaveText("in 10 weeks");
        yield* play.expect(headerValue("target")).toHaveText("1:35:00");
        expect(server.plan?.goalRace?.name).toBe("Half marathon");
        yield* goToPage("/plan");
        yield* play.expect(button("Build plan")).toExist();
      }),
    null,
  );

  planTest("goes away with a deleted goal", (play, server) =>
    Effect.gen(function* () {
      yield* goToPage("/plan/race");
      yield* play.click(button("Edit goal"));
      yield* play.click(button("Delete goal"));
      yield* play.expect(headerGoal).toBeAbsent();
      expect(server.plan?.goalRace).toBeNull();
      expect(server.plan?.blockWeeks).toStrictEqual(samplePlan.blockWeeks);
    }),
  );
});

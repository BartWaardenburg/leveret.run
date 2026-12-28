/** The race page and the row of the goal race on the plan page. */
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
import { currentLink, pageTitle } from "../src/app/navigation.ts";
import { AppRoute } from "../src/app/routes.ts";
import { type ApiFake, apiRoutes, bodiesOf, prepareRoutes, samplePlan, sent } from "./apiFake.ts";
import { type PlanServer, planServer } from "./planFake.ts";
import { goToPage } from "./support/pageMoves.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const heading = (name: string) =>
  HtmlLocator.role("heading", { name: new RegExp(`^${name}$`, "u") });
const pagesNav = HtmlLocator.role("navigation", { name: "Plan pages" });
const inRow = (target: Locator.Locator) => Locator.inside(region("A race"), target);

const open = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 11, 22, 10));
  return yield* HtmlPlay.make(App, Router.props(AppRoute));
});

type Play = Effect.Success<typeof open>;

const pageTest = <E>(
  name: string,
  url: string,
  plan: TrainingPlan | null,
  test: (
    play: Play,
    server: PlanServer,
    api: ApiFake,
  ) => Effect.Effect<void, E, TestHost.TestHost | Router.Router>,
): void => {
  const server = planServer([]);
  server.plan = plan;
  const api = apiRoutes({ ...prepareRoutes, ...server.routes });
  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api.layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));
  layer(services, { buildPerTest: true })((it) => {
    it.effect(name, () => Effect.flatMap(open, (play) => test(play, server, api)));
  });
};

/** The address of the link that the head marks as the current page. */
const currentPage = (play: Play): ReadonlyArray<string | undefined> =>
  Arr.map(play.root.all(Locator.inside(pagesNav, Locator.attr("aria-current", "page"))), (link) =>
    link.attrs?.["href"]?.toString(),
  );

describe("the pages of the plan", () => {
  pageTest("have links to each other, and one is the current page", "/plan", samplePlan, (play) =>
    Effect.gen(function* () {
      yield* play.expect(heading("Training plan")).toExist();
      expect(currentPage(play)).toStrictEqual(["/plan"]);
      yield* play.expect(region("Race goal")).toBeAbsent();
      yield* play.expect(region("Race power plan")).toBeAbsent();
      const links = play.root.all(Locator.inside(pagesNav, HtmlLocator.role("link")));
      expect(Arr.map(links, (link) => link.attrs?.["href"])).toStrictEqual(["/plan", "/plan/race"]);
    }),
  );

  pageTest("show the goal and the race plan on the race page", "/plan/race", samplePlan, (play) =>
    Effect.gen(function* () {
      yield* play.expect(heading("Race")).toExist();
      expect(currentPage(play)).toStrictEqual(["/plan/race"]);
      yield* play.expect(region("Race goal")).toExist();
      yield* play.expect(region("Race power plan")).toExist();
      yield* play.expect(region("Season")).toBeAbsent();
      yield* play.expect(region("Today")).toBeAbsent();
    }),
  );

  pageTest("belong to the plan link of the rail", "/plan/race", samplePlan, () =>
    Effect.sync(() => {
      expect(currentLink(AppRoute.Race())).toBe("/plan");
      expect(pageTitle(AppRoute.Race())).toBe("Race");
    }),
  );
});

describe("the row of the goal race", () => {
  pageTest("has the days to go, the goal and the range", "/plan", samplePlan, (play) =>
    Effect.gen(function* () {
      yield* play
        .expect(region("A race"))
        .toHaveText(/To go75 daysGoal1:40:00Finish range1:38:37 to 1:44:43/u);
      const link = play.root.get(inRow(HtmlLocator.role("link", { name: "Race plan" })));
      expect(link.attrs?.["href"]).toBe("/plan/race");
    }),
  );

  pageTest("offers a goal to a runner without one", "/plan", null, (play) =>
    Effect.gen(function* () {
      yield* play.expect(region("A race")).toHaveText("No goalAdd goal");
      const link = play.root.get(inRow(HtmlLocator.role("link", { name: "Add goal" })));
      expect(link.attrs?.["href"]).toBe("/plan/race");
    }),
  );
});

describe("the goal on the race page", () => {
  pageTest("shows on the plan page after an edit", "/plan/race", samplePlan, (play, server, api) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      yield* play.click(button("Edit goal"));
      yield* play.type(HtmlLocator.label("Target time"), "1:35:00");
      yield* play.click(button("Save goal"));
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
      yield* play.expect(region("Race goal")).toHaveText(/Goal1:35:00Predicted/u);
      expect(sent(api, "PUT")).toHaveLength(1);
      expect(server.plan?.blockWeeks).toStrictEqual(samplePlan.blockWeeks);
      yield* router.navigate(AppRoute.Plan.href());
      yield* play.expect(region("A race")).toHaveText(/Goal1:35:00/u);
    }),
  );

  pageTest(
    "is not sent while its time does not parse, and the changes of the plan stay",
    "/plan",
    samplePlan,
    (play, server, api) =>
      Effect.gen(function* () {
        const goal = HtmlLocator.label("Target time");
        const store = button("Save goal");
        yield* play.click(button("Preview change"));
        yield* play.click(button("Apply plan change"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        const changed = server.plan;
        expect(changed?.adaptations).toHaveLength(samplePlan.adaptations.length + 1);

        yield* goToPage("/plan/race");
        yield* play.click(button("Edit goal"));
        yield* play.expect(store).toHaveAttribute("disabled", "");
        yield* play.type(goal, "xx");
        yield* play.expect(Locator.text("Use h:mm:ss")).toExist();
        yield* play.expect(goal).toHaveAttribute("aria-invalid", "true");
        yield* play.expect(store).toHaveAttribute("disabled", "");
        yield* play.click(button("Cancel"));
        yield* goToPage("/plan");
        yield* play.expect(button("Preview change")).toExist();
        expect(server.plan).toStrictEqual(changed);
        expect(sent(api, "PUT")).toHaveLength(1);
      }),
  );

  pageTest(
    "takes back a change of the plan with the weeks and the goal of the runner",
    "/plan",
    samplePlan,
    (play, _server, api) =>
      Effect.gen(function* () {
        yield* play.click(button("Preview change"));
        yield* play.click(button("Apply plan change"));
        yield* play.click(button("Remove Vacation, week 5"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        const bodies = yield* bodiesOf(sent(api, "PUT"));
        expect(bodies).toHaveLength(2);
        expect(bodies[1]).toStrictEqual({
          goalRace: samplePlan.goalRace,
          blockWeeks: samplePlan.blockWeeks,
          adaptations: samplePlan.adaptations,
          baseRevision: 5,
        });
      }),
  );

  pageTest("starts from the predictions without a goal", "/plan/race", null, (play) =>
    Effect.gen(function* () {
      yield* play.expect(heading("No goal")).toExist();
      yield* play.expect(HtmlLocator.role("table", { name: "Predictions" })).toExist();
      yield* play.expect(region("Race power plan")).toBeAbsent();
      yield* play.click(button("Add goal"));
      yield* play.expect(HtmlLocator.role("form", { name: "Race goal" })).toExist();
    }),
  );
});

describe("a plan that another device changed first", () => {
  pageTest(
    "gives the choice on the plan page, then the focus to the race link",
    "/plan",
    samplePlan,
    (play, server) =>
      Effect.gen(function* () {
        server.plan = {
          ...samplePlan,
          revision: (samplePlan.revision ?? 0) + 1,
          blockWeeks: Arr.drop(samplePlan.blockWeeks, 1),
        };
        yield* play.click(button("Preview change"));
        yield* play.click(button("Apply plan change"));
        yield* play.expect(region("Changed elsewhere")).toExist();
        yield* play.click(button("Use newer plan"));
        yield* play.expect(region("Changed elsewhere")).toBeAbsent();
        yield* play.expect(inRow(HtmlLocator.role("link", { name: "Race plan" }))).toBeFocused();
      }),
  );
});

/** The question before a runner leaves a page with unsaved changes: each form that has one. */
import { describe, expect, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, emptyWeek, pending, prepareRoutes, samplePlan, sampleRun } from "./apiFake.ts";
import { planServer } from "./planFake.ts";

/** `flush` is the moment of a render. A browser can render after all other work, as with `last`. */
const appTest = (
  url: string,
  api: Layer.Layer<HttpClient.HttpClient>,
  flush: TestHost.Flush = "queued",
) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer({ flush })),
  );

const button = (name: string) => HtmlLocator.role("button", { name });
const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
const fitness = HtmlLocator.role("heading", { name: "Fitness and critical power" });
const open = HtmlPlay.make(App, Router.props(AppRoute));
type Play = Effect.Success<typeof open>;

const toFitness = Effect.gen(function* () {
  const router = yield* Router.Router;
  yield* router.navigate(AppRoute.Fitness.href());
});

/** The page stays on a first `Stay`, and one `Leave` opens the other page. */
const staysThenLeaves = (play: Play) =>
  Effect.gen(function* () {
    yield* toFitness;
    yield* play.click(Locator.inside(question, button("Stay")));
    yield* play.expect(question).toBeAbsent();
    yield* play.expect(fitness).toBeAbsent();
    yield* toFitness;
    yield* play.click(Locator.inside(question, button("Leave")));
    yield* play.expect(question).toBeAbsent();
    yield* play.expect(fitness).toExist();
  });

const routes = {
  ...prepareRoutes,
  ...emptyWeek,
  "/account/mcp-tokens": { status: 200, body: { version: 1, tokens: [], audit: [] } },
  "/plan": { status: 200, body: { version: 1, plan: samplePlan } },
};

describe("the settings with unsaved changes", () => {
  const api = apiRoutes(routes);
  layer(appTest("/settings", api.layer), { buildPerTest: true })("forms", (it) => {
    it.effect("asks nothing without a change", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Add shoe"));
        yield* toFitness;
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(fitness).toExist();
      }),
    );

    it.effect("asks for a new shoe", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Add shoe"));
        yield* play.type(HtmlLocator.label("Brand"), "Saucony");
        yield* staysThenLeaves(play);
      }),
    );

    it.effect("asks for a typed token name", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* staysThenLeaves(play);
      }),
    );

    it.effect("asks for changed zone boundaries until the runner discards them", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.type(HtmlLocator.label("Z2 to Z3"), "75");
        yield* toFitness;
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* play.click(button("Discard"));
        yield* toFitness;
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(fitness).toExist();
      }),
    );

    it.effect("asks one time for two changed forms", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* play.click(button("Add shoe"));
        yield* play.type(HtmlLocator.label("Brand"), "Saucony");
        yield* staysThenLeaves(play);
      }),
    );

    it.effect("asks again on the next visit", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const router = yield* Router.Router;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* staysThenLeaves(play);
        yield* router.navigate(AppRoute.Settings.href());
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* staysThenLeaves(play);
      }),
    );
  });
});

describe("the other pages with unsaved changes", () => {
  const review = apiRoutes(routes);
  layer(appTest(`/runs/${sampleRun.id}`, review.layer), { buildPerTest: true })("review", (it) => {
    it.effect("asks for an edited run", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Edit run"));
        yield* play.type(HtmlLocator.label("Title"), "Hill reps");
        yield* staysThenLeaves(play);
      }),
    );
  });

  const stretches = apiRoutes(routes);
  layer(appTest("/prepare", stretches.layer), { buildPerTest: true })("stretches", (it) => {
    it.effect("asks for a new stretch", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
        yield* play.click(button("New stretch"));
        yield* play.type(HtmlLocator.label("Name"), "Dike");
        yield* staysThenLeaves(play);
      }),
    );
  });

  const builder = apiRoutes(routes);
  layer(appTest("/prepare/routes/new", builder.layer), { buildPerTest: true })("builder", (it) => {
    it.effect("asks for a drawn route", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.keydown(HtmlLocator.role("application", { name: "Route map" }), "Enter");
        yield* staysThenLeaves(play);
      }),
    );
  });

  const plan = apiRoutes({ ...routes, "PUT /plan": pending });
  layer(appTest("/plan", plan.layer), { buildPerTest: true })("plan", (it) => {
    it.effect("asks for a goal time that is not stored, and not for the stored one", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const goal = HtmlLocator.label("Target time");
        yield* play.expect(HtmlLocator.role("heading", { name: "Training plan" })).toExist();
        yield* play.click(button("Edit goal"));
        const router = yield* Router.Router;
        yield* play.type(goal, "1:29:00");
        yield* router.navigate(AppRoute.Fitness.href());
        yield* play.click(Locator.inside(question, button("Leave")));
        yield* play.expect(fitness).toExist();
        yield* router.navigate(AppRoute.Plan.href());
        yield* play.expect(HtmlLocator.role("heading", { name: "Training plan" })).toExist();
        yield* toFitness;
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(fitness).toExist();
      }),
    );
  });
});

describe("the guard after Leave", () => {
  const api = apiRoutes(routes);
  layer(appTest("/settings", api.layer), { buildPerTest: true })("to the same page", (it) => {
    it.effect("asks again for the changes that are still there", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const router = yield* Router.Router;
        yield* play.type(HtmlLocator.label("Token name"), "Desk");
        yield* router.navigate(AppRoute.Settings.href());
        yield* play.click(Locator.inside(question, button("Leave")));
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(HtmlLocator.label("Token name")).toHaveValue("Desk");
        yield* staysThenLeaves(play);
      }),
    );
  });
});

describe("the prepare page with unsaved changes", () => {
  const name = HtmlLocator.label("Name");
  const tab = (text: string) => HtmlLocator.role("tab", { name: text });

  const stretch = apiRoutes(routes);
  layer(appTest("/prepare", stretch.layer), { buildPerTest: true })("a new stretch", (it) => {
    it.effect("is there after a visit to another tab", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(tab("Stretches"));
        yield* play.click(button("New stretch"));
        yield* play.type(name, "Dike");
        yield* play.click(tab("Routes"));
        yield* toFitness;
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* play.click(tab("Stretches"));
        yield* play.expect(name).toHaveValue("Dike");
      }),
    );
  });

  const server = planServer([]);
  const plan = apiRoutes({ ...routes, ...server.routes });
  const schedule = HtmlLocator.role("dialog", { name: "Schedule" });
  layer(appTest("/prepare", plan.layer), { buildPerTest: true })("the Schedule sheet", (it) => {
    it.effect("asks for a chosen day", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(tab("Workouts"));
        yield* play.click(button("Schedule"));
        yield* play.change(HtmlLocator.label("Date"), "1970-01-05");
        yield* staysThenLeaves(play);
      }),
    );

    it.effect("asks while the plan is on its way", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(tab("Workouts"));
        yield* play.click(button("Schedule"));
        server.next = "waits";
        yield* play.click(Locator.inside(schedule, button("Add to week")));
        yield* toFitness;
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* TestClock.adjust("1 second");
        yield* play.expect(schedule).toBeAbsent();
        yield* toFitness;
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(fitness).toExist();
      }),
    );
  });
});

describe("a sign-out with unsaved changes", () => {
  const signOut = apiRoutes({
    ...routes,
    "/auth/logout": { status: 200, body: { ok: true } },
  });
  const loggedOut = () =>
    Arr.filter(signOut.requests, ({ url }) => Str.endsWith("/auth/logout")(url)).length;
  layer(appTest("/settings", signOut.layer), { buildPerTest: true })("/settings", (it) => {
    it.effect("asks before the request, and Leave signs out", () =>
      Effect.gen(function* () {
        const play = yield* open;
        const token = HtmlLocator.label("Token name");
        yield* play.type(token, "Desk");
        yield* play.click(button("Sign out"));
        yield* play.click(Locator.inside(question, button("Stay")));
        yield* play.expect(token).toHaveValue("Desk");
        expect(loggedOut()).toBe(0);

        yield* play.click(button("Sign out"));
        yield* play.click(Locator.inside(question, button("Leave")));
        yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
        yield* play.expect(question).toBeAbsent();
        const router = yield* Router.Router;
        expect(router.location().route._tag).toBe("SignIn");
        expect(loggedOut()).toBe(1);
      }),
    );

    it.effect("asks nothing without a change", () =>
      Effect.gen(function* () {
        const play = yield* open;
        yield* play.click(button("Sign out"));
        yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
      }),
    );
  });

  for (const flush of ["queued", "first", "last", { seed: 1 }, { seed: 2 }] as const) {
    const render = typeof flush === "string" ? flush : `at seed ${flush.seed}`;
    const services = appTest("/settings", signOut.layer, flush);
    layer(services, { buildPerTest: true })(`/settings, with the render ${render}`, (it) => {
      it.effect("goes to the sign-in page after Leave", () =>
        Effect.gen(function* () {
          const play = yield* open;
          yield* play.type(HtmlLocator.label("Token name"), "Desk");
          yield* play.click(button("Sign out"));
          yield* play.click(Locator.inside(question, button("Leave")));
          yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
          const router = yield* Router.Router;
          expect(router.location().route._tag).toBe("SignIn");
        }),
      );
    });
  }
});

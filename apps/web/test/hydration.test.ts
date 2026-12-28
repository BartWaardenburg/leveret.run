// @vitest-environment happy-dom
import { assert, describe, expect, it as vitestIt, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlHydrate, HtmlScheduler, HtmlServer } from "effect/ui/html";
import { ssr } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { decodeHydrationState } from "../src/app/hydrationState.ts";
import { EndedInRender } from "../src/app/pageUser.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  posted,
  prepareRoutes,
  samplePlan,
  sampleRun,
  signedInRoutes,
  signedOutRoutes,
  urlsOf,
  workoutRoutes,
  workoutRun,
} from "./apiFake.ts";

/** What both entry modules provide: the Router at `url` and the API client. */
const platform = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api);

/**
 * Each page, the instance path of its page component, a text that it
 * renders, and the answers of the API. A page with user data has the user
 * id in its key, and the key of its frame.
 */
const PAGES: ReadonlyArray<readonly [string, string, string, Parameters<typeof apiRoutes>[0]?]> = [
  ["/", "/App/AppShell[]/[content]/PageFrame[user-1/]/[page]/RunsPage[user-1/]", "Tempo"],
  [
    `/runs/${sampleRun.id}`,
    `/App/AppShell[]/[content]/PageFrame[user-1/runs/${sampleRun.id}]/[page]/RunReviewPage[user-1/runs/${sampleRun.id}]`,
    "Avg power",
  ],
  [
    "/import",
    "/App/AppShell[]/[content]/PageFrame[user-1/import]/[page]/ImportPage[user-1/import]",
    "FIT files",
  ],
  [
    "/fitness",
    "/App/AppShell[]/[content]/PageFrame[user-1/fitness]/[page]/FitnessPage[user-1/fitness]",
    "Critical power",
  ],
  [
    `/runs/${workoutRun.id}`,
    `/App/AppShell[]/[content]/PageFrame[user-1/runs/${workoutRun.id}]/[page]/RunReviewPage[user-1/runs/${workoutRun.id}]`,
    "Work total",
    workoutRoutes,
  ],
  [
    "/watch",
    "/App/AppShell[]/[content]/PageFrame[user-1/watch]/[page]/WatchPage[user-1/watch]",
    "Pairing code",
  ],
  [
    "/plan/race",
    "/App/AppShell[]/[content]/PageFrame[user-1/plan/race]/[page]/RacePage[user-1/plan/race]",
    "Race power plan",
    { ...prepareRoutes, "/plan": { status: 200, body: { version: 1, plan: samplePlan } } },
  ],
  ["/signin", "/App/SignInPage[/signin]", "Go to runs"],
  ["/nowhere", "/App", "Page not found."],
];

describe("the hydration of each page", () => {
  for (const [url, path, text, routes] of PAGES) {
    const api = apiRoutes(routes ?? signedInRoutes);
    layer(platform(url, api.layer).pipe(Layer.provideMerge(TestHost.layer())), {
      buildPerTest: true,
    })(url, (it) => {
      it.effect("adopts the server render and its query results with no refetch", () =>
        Effect.gen(function* () {
          // `ssr` fails when the client does not adopt the server's nodes, Models and query results.
          const page = yield* ssr(App, Router.props(AppRoute));
          assert.include(page.html, text);
          assert.notInclude(page.html, "NaN");
          assert.include(page.adopted, "/App");
          assert.include(page.adopted, path);
          assert.deepStrictEqual(page.root.fetches(), []);
        }).pipe(Effect.scoped),
      );
    });
  }
});

/**
 * The pages with a component that reads an Atom, and the class of that
 * component. Without a ready Atom registry the client drops the component.
 */
const ATOM_READERS: ReadonlyArray<readonly [string, string]> = [
  ["/plan", "rr-workspace-header"],
  ["/settings", "rr-set-zone-table"],
];

describe("the hydration on a slow device", () => {
  vitestIt.live.each(ATOM_READERS)("keeps each component of %s", ([url, className]) =>
    Effect.gen(function* () {
      const services = platform(url, apiRoutes(prepareRoutes).layer);
      const rendered = yield* HtmlServer.renderToHtml(App, Router.props(AppRoute)).pipe(
        Effect.provide(services),
      );
      const container = document.createElement("div");
      container.innerHTML = rendered.html;
      assert.strictEqual(container.getElementsByClassName(className).length, 1);
      // Without a time budget each fiber yields at each step, as it does on a slow device.
      yield* Layer.build(
        HtmlHydrate.hydrate(App, Router.props(AppRoute), container, rendered.state).pipe(
          Layer.provide(services),
          Layer.provide(HtmlScheduler.layer({ budget: 0 })),
        ),
      );
      yield* Effect.sleep("100 millis");
      assert.strictEqual(container.getElementsByClassName(className).length, 1);
    }).pipe(Effect.scoped),
  );
});

describe("a page whose session ended during the server render", () => {
  vitestIt.live("signs in on the page after the hydration", () =>
    Effect.gen(function* () {
      const api = apiRoutes(signedOutRoutes);
      const services = platform("/plan", api.layer);
      const rendered = yield* HtmlServer.renderToHtml(App, Router.props(AppRoute)).pipe(
        Effect.provide(services),
        Effect.provideService(EndedInRender, true),
      );
      const container = document.createElement("div");
      container.innerHTML = rendered.html;
      yield* Layer.build(
        HtmlHydrate.hydrate(App, Router.props(AppRoute), container, rendered.state).pipe(
          Layer.provide(services),
        ),
      );
      yield* Effect.sleep("25 millis");
      const [button] = container.querySelectorAll("[data-state=signed-out] button");
      assert.strictEqual(button?.textContent, "Sign in with passkey");
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      yield* Effect.sleep("25 millis");
      expect(urlsOf(posted(api))).toStrictEqual(["http://api.test/auth/passkey/login/options"]);
    }).pipe(Effect.scoped),
  );
});

describe("hydration state recovery", () => {
  const verifyRecovery = (rawState: string | null) =>
    Effect.gen(function* () {
      const api = apiRoutes(signedOutRoutes);
      const services = platform("/signin", api.layer);
      const rendered = yield* HtmlServer.renderToHtml(App, Router.props(AppRoute)).pipe(
        Effect.provide(services),
      );
      const state = yield* decodeHydrationState(rawState);
      assert.deepStrictEqual(state, {});

      const container = document.createElement("div");
      container.innerHTML = rendered.html;
      yield* Layer.build(
        HtmlHydrate.hydrate(App, Router.props(AppRoute), container, state).pipe(
          Layer.provide(services),
        ),
      );
      yield* Effect.sleep("25 millis");

      const button = Arr.findFirst(
        Arr.fromIterable(container.querySelectorAll("button")),
        (candidate) => candidate.textContent === "Create account with passkey",
      );
      assert.isTrue(Option.isSome(button));
      Option.map(button, (element) => element.click());
      yield* Effect.sleep("25 millis");

      expect(urlsOf(posted(api))).toStrictEqual(["http://api.test/auth/passkey/register/options"]);
    }).pipe(Effect.scoped);

  vitestIt.live("keeps the buttons interactive when the hydration state is missing", () =>
    verifyRecovery(null),
  );

  vitestIt.live("keeps the buttons interactive when the hydration state is malformed", () =>
    verifyRecovery("{"),
  );
});

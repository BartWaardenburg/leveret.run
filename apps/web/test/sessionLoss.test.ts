import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { handleWebRequest } from "../src/app/webRoutes.ts";
import { apiRoutes, prepareRoutes, samplePlan, sampleRun, unauthorized } from "./apiFake.ts";

/** A marathon plan whose goal time is `goalSec`. */
const planWithGoal = (goalSec: number): TrainingPlan => ({
  ...samplePlan,
  goalRace: {
    name: "Slow marathon",
    date: "2027-03-07",
    distanceKm: 42.195,
    targetMinSec: goalSec,
    targetMaxSec: goalSec,
  },
});

/** One write that reached the API, with the user of the session that sent it. */
interface Write {
  readonly user: string;
  readonly path: string;
  readonly body: string;
}

/**
 * The session that all tabs of the browser share. A test changes `account`
 * as a second tab does. `passkey` is the account of the next sign-in.
 */
interface Browser {
  online: boolean;
  account: string | null;
  passkey: string;
  writes: ReadonlyArray<Write>;
}

const browser: Browser = { online: true, account: "user-1", passkey: "user-1", writes: [] };

const notFound = {
  status: 404,
  body: { _tag: "@leveret/contract/NotFoundError", message: "Not found." },
};

/** The answer of an endpoint that needs a session. */
const protectedAnswer = (user: string, method: string, path: string, body: string) => {
  if (method !== "GET") {
    browser.writes = [...browser.writes, { user, path, body }];
  }
  if (path === "/plan") {
    const plan = planWithGoal(user === "user-1" ? 19_800 : 14_400);
    return { status: 200, body: { version: 1, plan } };
  }
  const answer = prepareRoutes[`${method} ${path}`] ?? prepareRoutes[path] ?? notFound;
  return "status" in answer ? answer : (answer[0] ?? notFound);
};

const answerOf = (method: string, path: string, body: string) => {
  if (!browser.online) {
    return { status: 503, body: {} };
  }
  if (path === "/auth/passkey/login/options") {
    const options = { challenge: "AAEC", rpId: "localhost" };
    return { status: 200, body: { challengeId: "c1", options } };
  }
  if (path === "/auth/passkey/login/verify") {
    browser.account = browser.passkey;
  }
  const user = browser.account;
  if (user === null) {
    return unauthorized;
  }
  return Str.startsWith("/auth/")(path)
    ? { status: 200, body: { userId: user, deviceId: "d1", expiresAt: 1_900_000_000_000 } }
    : protectedAnswer(user, method, path, body);
};

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

/** The API behind the web Worker. */
const api = HttpClient.make((request, url) =>
  Effect.sync(() => {
    const { status, body } = answerOf(request.method, url.pathname, bodyText(request));
    return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
  }),
).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://api.test")));

/** The `HttpClient` of the browser entry: it calls the `/api` proxy of the web Worker. */
const tab = HttpClient.make((request, url) =>
  Effect.suspend(() => {
    const body = bodyText(request);
    const init = { method: request.method, headers: { ...request.headers } };
    const sent = new Request(url, body === "" ? init : { ...init, body });
    return Effect.map(
      Effect.promise(() => HttpEffect.toWebHandler(handleWebRequest(api))(sent)),
      (response) => HttpClientResponse.fromWeb(request, response),
    );
  }),
).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://localhost/api")));

const appTest = (url: string) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    Layer.succeed(HttpClient.HttpClient, tab),
    TestGlobalEvents.layer,
  ).pipe(Layer.provideMerge(TestHost.layer()));

class FakeAssertion {
  readonly clientDataJSON = new ArrayBuffer(1);
  readonly authenticatorData = new ArrayBuffer(1);
  readonly signature = new ArrayBuffer(1);
  readonly userHandle = null;
}

class FakeCredential {
  readonly id = "AAEC";
  readonly rawId = new ArrayBuffer(3);
  readonly authenticatorAttachment = "platform";
  readonly response = new FakeAssertion();
}

const signIn = HtmlLocator.role("button", { name: "Sign in with passkey" });
const signOut = HtmlLocator.role("button", { name: "Sign out" });
const retry = HtmlLocator.role("button", { name: "Retry" });
const goal = HtmlLocator.label("Goal time");

/** Opens the goal editor of the plan page and commits a goal of 5:20:00. */
const editGoal = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
  yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
  yield* play.type(goal, "5:20:00");
  return play;
});

describe("a session that ends while a page is open", () => {
  beforeEach(() => {
    Object.assign(browser, { online: true, account: "user-1", passkey: "user-1", writes: [] });
    vi.stubGlobal("PublicKeyCredential", FakeCredential);
    vi.stubGlobal("AuthenticatorAssertionResponse", FakeAssertion);
    vi.stubGlobal("navigator", {
      credentials: { get: () => Promise.resolve(new FakeCredential()) },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  layer(appTest("/plan"), { buildPerTest: true })("/plan", (it) => {
    it.effect("offers the sign-in and keeps the unsaved goal for the same user", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = null;
        yield* play.change(goal, "5:20:00");
        yield* play.expect(signIn).toExist();
        yield* play.expect(signOut).toBeAbsent();
        expect(browser.writes).toStrictEqual([]);

        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        yield* play.expect(signIn).toBeAbsent();
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");

        yield* play.click(retry);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(Arr.map(browser.writes, ({ user, path }) => [user, path])).toStrictEqual([
          ["user-1", "/plan"],
        ]);
        expect(browser.writes[0]?.body).toContain('"targetMinSec":19200');
      }),
    );

    it.effect("drops the unsaved goal when another user signs in", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = null;
        browser.passkey = "user-2";
        yield* play.change(goal, "5:20:00");
        yield* play.click(signIn);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.expect(retry).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
        expect(browser.writes).toStrictEqual([]);
      }),
    );

    it.effect("never saves the goal in the account that signed in from another tab", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = "user-2";
        yield* play.change(goal, "5:20:00");
        yield* play.expect(goal).toBeAbsent();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
        expect(browser.writes).toStrictEqual([]);
      }),
    );
  });

  /** Ways in which the runner comes back to the tab. */
  const RETURNS: ReadonlyArray<
    readonly [
      string,
      Effect.Effect<unknown, never, TestHost.TestHost | TestGlobalEvents.TestGlobalEvents>,
    ]
  > = [
    ["becomes visible", TestHost.setVisible(true)],
    ["gets the focus", TestGlobalEvents.fire("window", "focus")],
  ];

  layer(appTest("/plan"), { buildPerTest: true })("/plan in a background tab", (it) => {
    for (const [name, comeBack] of RETURNS) {
      it.effect(`drops the draft of the user before when the page ${name}`, () =>
        Effect.gen(function* () {
          const play = yield* editGoal;
          yield* TestHost.setVisible(false);
          browser.account = "user-2";
          yield* TestHost.settle;
          yield* play.expect(goal).toExist();

          yield* comeBack;
          yield* play.expect(goal).toBeAbsent();
          yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
          expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
          expect(browser.writes).toStrictEqual([]);
        }),
      );
    }

    it.effect("hides the page of a user who signed out in another tab", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* TestHost.setVisible(false);
        browser.account = null;
        yield* TestHost.setVisible(true);
        yield* play.expect(signIn).toExist();
        yield* play.expect(signOut).toBeAbsent();
      }),
    );

    it.effect("keeps the page when the check of the session gets no answer", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* TestHost.setVisible(false);
        browser.online = false;
        yield* TestHost.setVisible(true);
        yield* TestHost.settle;
        yield* play.expect(signOut).toExist();
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
      }),
    );

    it.effect("keeps the draft when the same user comes back", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* TestHost.setVisible(false);
        yield* TestHost.setVisible(true);
        yield* TestHost.settle;
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("/settings", (it) => {
    it.effect("keeps the typed shoe", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Clifton 9");
        browser.account = null;
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Brand")))).toBe("Hoka");
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Model")))).toBe("Clifton 9");
      }),
    );
  });

  layer(appTest(`/runs/${sampleRun.id}`), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("keeps the edited title of the run", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
        yield* play.type(HtmlLocator.label("Title"), "Hill reps");
        browser.account = null;
        yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Title")))).toBe("Hill reps");
      }),
    );
  });
});

describe("the reads of a page", () => {
  const api = apiRoutes(prepareRoutes);

  const host = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/runs" }),
    AtomRegistry.layer,
    api.layer,
  ).pipe(Layer.provideMerge(TestHost.layer()));

  layer(host)("/runs", (it) => {
    it.effect("name the user of the page, so the proxy can refuse another user", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.text("Pace /km")).toExist();
        const reads = Arr.filter(api.requests, ({ url }) => Str.endsWith("/runs")(url));
        expect(Arr.map(reads, ({ headers }) => headers["x-leveret-user"])).toStrictEqual([
          "user-1",
        ]);
      }),
    );
  });
});

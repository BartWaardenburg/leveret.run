import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import type { TrainingPlan } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { handleWebRequest } from "../src/app/webRoutes.ts";
import {
  apiRoutes,
  prepareRoutes,
  sampleDeletion,
  samplePlan,
  sampleRun,
  sampleSettings,
  unauthorized,
} from "./apiFake.ts";
import { chart, chartHost, chartKey } from "./chartInput.ts";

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
 * `session` tells how the API answers a check of the session, and `broken`
 * is a path that the API cannot read.
 */
interface Browser {
  online: boolean;
  session: "answers" | "fails" | "hangs";
  broken: string | null;
  /** The manual CP of the settings, in watts. */
  manualCp: number;
  account: string | null;
  passkey: string;
  writes: ReadonlyArray<Write>;
  /** The paths of the reads that need a session. */
  reads: ReadonlyArray<string>;
  /** The day of the scheduled deletion of the account. */
  deletion: string | null;
}

const freshBrowser: Browser = {
  online: true,
  session: "answers",
  broken: null,
  manualCp: 317,
  account: "user-1",
  passkey: "user-1",
  writes: [],
  reads: [],
  deletion: null,
};

const browser: Browser = { ...freshBrowser };

const notFound = {
  status: 404,
  body: { _tag: "@leveret/contract/NotFoundError", message: "Not found." },
};

/** The answer of an endpoint of the fake API that no test changes. */
const sampleAnswer = (method: string, path: string) => {
  const answer = prepareRoutes[`${method} ${path}`] ?? prepareRoutes[path] ?? notFound;
  return "status" in answer ? answer : (answer[0] ?? notFound);
};

/** The answer of an endpoint that needs a session. */
const protectedAnswer = (user: string, method: string, path: string) => {
  if (path === "/account/deletion") {
    return { status: 200, body: { ...sampleDeletion, scheduledFor: browser.deletion } };
  }
  if (path === "/plan") {
    const plan = planWithGoal(user === "user-1" ? 19_800 : 14_400);
    return { status: 200, body: { version: 1, plan } };
  }
  if (path === "/settings") {
    const settings = { ...sampleSettings, cpMode: "manual", manualCpWatts: browser.manualCp };
    return { status: 200, body: { version: 1, settings } };
  }
  return sampleAnswer(method, path);
};

/** Keeps each read, and each write with its user, for the assertions. */
const record = (user: string | null, method: string, path: string, body: string): void => {
  if (method === "GET") {
    browser.reads = [...browser.reads, path];
  } else if (user !== null) {
    browser.writes = [...browser.writes, { user, path, body }];
  }
};

/** The answer of an endpoint of the sign-in, or `null` for another path. */
const signInAnswer = (path: string) => {
  if (path === "/auth/logout") {
    browser.account = null;
    return { status: 200, body: { ok: true } };
  }
  if (path === "/auth/passkey/login/options") {
    const options = { challenge: "AAEC", rpId: "localhost" };
    return { status: 200, body: { challengeId: "c1", options } };
  }
  if (path === "/auth/passkey/login/verify") {
    browser.account = browser.passkey;
  }
  return Str.startsWith("/auth/")(path) ? sessionAnswer(browser.account) : null;
};

/** The answer of the session check for a user. */
const sessionAnswer = (user: string | null) =>
  user === null
    ? unauthorized
    : { status: 200, body: { userId: user, deviceId: "d1", expiresAt: 1_900_000_000_000 } };

const answerOf = (method: string, path: string, body: string) => {
  if (!browser.online || path === browser.broken) {
    return { status: 503, body: {} };
  }
  const signIn = signInAnswer(path);
  if (signIn !== null) {
    return signIn;
  }
  const user = browser.account;
  record(user, method, path, body);
  return user === null ? unauthorized : protectedAnswer(user, method, path);
};

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

/** The API behind the web Worker. */
const api = HttpClient.make((request, url) =>
  Effect.gen(function* () {
    if (url.pathname === "/auth/session" && browser.session !== "answers") {
      return browser.session === "hangs"
        ? yield* Effect.never
        : HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
    }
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
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

/** The `localStorage` that all tabs of the browser share. A full one takes no value. */
const storage = new Map<string, string>();
const full = { now: false };

const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (full.now) {
      Effect.runSync(Effect.die("QuotaExceededError"));
    }
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
};

const MARKER_KEY = "leveret.session-marker";

/** The number of session changes in other tabs. */
let changes = 0;

/** A sign-in or a sign-out in another tab: the session changes and the tab writes a new marker. */
const inOtherTab = (account: string | null) =>
  Effect.gen(function* () {
    browser.account = account;
    storage.set(MARKER_KEY, `${(changes += 1)}.${account}`);
    yield* TestGlobalEvents.fireCustomEvent("leveret:session-marker");
    yield* TestHost.settle;
  });

/** A sign-in in another tab that finds a full `localStorage`: the marker comes only as a message. */
const inOtherTabWithoutStorage = (account: string) =>
  Effect.gen(function* () {
    full.now = true;
    browser.account = account;
    storage.delete(MARKER_KEY);
    const now = yield* Clock.currentTimeMillis;
    yield* TestGlobalEvents.fireCustomEvent("leveret:session-marker", { detail: `${now}.7` });
    yield* TestHost.settle;
  });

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

/** The pages that the App keeps mounted and hidden. */
const hiddenPages = Locator.attr("hidden", "");

/** The part of a play that finds elements. */
interface Page {
  readonly root: { readonly all: (locator: Locator.Locator) => ReadonlyArray<unknown> };
}

/** Tells if the goal field is on the screen, and not only in a hidden page. */
const isShown = (play: Page): boolean =>
  play.root.all(goal).length > play.root.all(Locator.inside(hiddenPages, goal)).length;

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
    Object.assign(browser, freshBrowser);
    storage.clear();
    full.now = false;
    vi.stubGlobal("localStorage", localStorage);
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

  /** The ways in which the check of the session can stay without an answer. */
  const NO_ANSWERS = ["fails", "hangs"] as const;

  layer(appTest("/plan"), { buildPerTest: true })("/plan with a new session marker", (it) => {
    for (const mode of NO_ANSWERS) {
      it.effect(`hides the page of the user before while the check ${mode}`, () =>
        Effect.gen(function* () {
          const play = yield* editGoal;
          browser.session = mode;
          yield* inOtherTab("user-2");
          expect(isShown(play)).toBe(false);
          yield* play.expect(signOut).toBeAbsent();
          yield* play.expect(HtmlLocator.role("region", { name: "Plan telemetry" })).toBeAbsent();

          yield* TestClock.adjust("3 seconds");
          yield* TestHost.settle;
          expect(isShown(play)).toBe(false);
          browser.session = "answers";
          yield* play.click(retry);
          yield* play.expect(signOut).toExist();
          yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
          expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
        }),
      );
    }

    it.effect("shows the draft again after an answer for the same user", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.session = "hangs";
        yield* inOtherTab("user-1");
        expect(isShown(play)).toBe(false);
        browser.session = "answers";
        yield* TestClock.adjust("3 seconds");
        yield* play.click(retry);
        yield* play.expect(signOut).toExist();
        expect(isShown(play)).toBe(true);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
      }),
    );

    it.effect("hides the page during the check when the browser has no storage", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        vi.stubGlobal("localStorage", undefined);
        browser.session = "hangs";
        yield* TestGlobalEvents.fire("window", "focus");
        yield* TestHost.settle;
        expect(isShown(play)).toBe(false);
        browser.session = "answers";
        yield* TestClock.adjust("3 seconds");
        yield* play.click(retry);
        yield* TestHost.settle;
        expect(isShown(play)).toBe(true);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
      }),
    );

    it.effect("hides the page when the marker does not fit in a full storage", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.session = "fails";
        yield* inOtherTabWithoutStorage("user-2");
        expect(isShown(play)).toBe(false);
        yield* play.expect(signOut).toBeAbsent();
        yield* play.expect(retry).toExist();
        browser.session = "answers";
        yield* play.click(retry);
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
      }),
    );

    it.effect("hides the page at a return after a marker that no tab could keep or send", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        full.now = true;
        browser.session = "fails";
        browser.account = "user-2";
        storage.delete(MARKER_KEY);
        yield* TestGlobalEvents.fire("window", "focus");
        yield* TestHost.settle;
        expect(isShown(play)).toBe(false);
      }),
    );

    it.effect("writes a new marker at a sign-in and at a sign-out", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        const first = storage.get(MARKER_KEY);
        browser.account = null;
        yield* play.change(goal, "5:20:00");
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        const second = storage.get(MARKER_KEY);
        expect(second).not.toBe(first);
        yield* play.click(signOut);
        yield* play.expect(signOut).toBeAbsent();
        expect(storage.get(MARKER_KEY)).not.toBe(second);
        expect(storage.get(MARKER_KEY)).not.toContain("user");
      }),
    );
  });

  /** Goes to a page as a click on its link does. */
  const goTo = (route: AppRoute) =>
    Effect.gen(function* () {
      const router = yield* Router.Router;
      yield* router.push(route);
      yield* TestHost.settle;
    });

  layer(appTest("/plan"), { buildPerTest: true })("/plan and a navigation", (it) => {
    const plan = AppRoute.Plan();

    /** Ends the session with an unsaved goal, and goes through `routes`. */
    const leaveWithDraft = (routes: ReadonlyArray<AppRoute>) =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = null;
        yield* play.change(goal, "5:20:00");
        yield* play.expect(signIn).toExist();
        yield* Effect.forEach(routes, goTo);
        return play;
      });

    for (const [name, routes] of [
      ["the runs", [AppRoute.Runs(), plan]],
      ["the sign-in page", [AppRoute.SignIn(), plan]],
      [
        "an unknown page",
        [AppRoute.NotFound({ params: { "*": "nowhere" } }), AppRoute.Fitness(), plan],
      ],
    ] as const) {
      it.effect(`keeps the unsaved goal through ${name}`, () =>
        Effect.gen(function* () {
          const play = yield* leaveWithDraft(routes);
          yield* play.click(signIn);
          yield* play.expect(signOut).toExist();
          expect(isShown(play)).toBe(true);
          expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
          yield* play.expect(retry).toExist();
        }),
      );
    }

    it.effect("keeps the unsaved goal for a runner who signs in on another page", () =>
      Effect.gen(function* () {
        const play = yield* leaveWithDraft([AppRoute.Runs()]);
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        expect(isShown(play)).toBe(false);
        yield* goTo(AppRoute.Fitness());
        yield* goTo(plan);
        expect(isShown(play)).toBe(true);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
      }),
    );

    it.effect("drops the unsaved goal when another user signs in on another page", () =>
      Effect.gen(function* () {
        const play = yield* leaveWithDraft([AppRoute.Runs()]);
        browser.passkey = "user-2";
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        yield* play.expect(goal).toBeAbsent();
        yield* goTo(plan);
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        expect(HtmlLocator.value(play.root.get(goal))).toBe("4:00:00");
      }),
    );
  });

  layer(appTest("/prepare"), { buildPerTest: true })("/prepare and a session that ends", (it) => {
    const planTitle = HtmlLocator.role("heading", { name: "Training plan" });

    it.effect("opens the page of the last link after the sign-in in another tab", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* inOtherTab(null);
        browser.reads = [];
        yield* goTo(AppRoute.Plan());
        yield* goTo(AppRoute.Fitness());
        yield* goTo(AppRoute.Plan());
        yield* play.expect(signIn).toExist();
        yield* play.expect(planTitle).toBeAbsent();
        // A hidden page that read its data would get 401 and start a check of the session.
        expect(browser.reads).toStrictEqual([]);

        yield* inOtherTab("user-1");
        yield* play.expect(planTitle).toExist();
        yield* play.expect(signOut).toExist();
        yield* play.expect(Locator.text("Signed out")).toBeAbsent();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
      }),
    );
  });

  layer(appTest("/runs"), { buildPerTest: true })("/runs and a session that ends", (it) => {
    it.effect("reads the runs again after a read that failed for want of a session", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        browser.reads = [];
        yield* inOtherTab(null);
        expect(browser.reads).toStrictEqual([]);
        yield* inOtherTab("user-1");
        yield* play.expect(signOut).toExist();
        expect(browser.reads).toContain("/runs");
        expect(browser.reads).toContain("/fitness");
      }),
    );

    it.effect("stops the clock of a hidden page", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(sampleRun.startedAt);
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const thisWeek = Locator.text("This week");
        yield* play.expect(thisWeek).toExist();
        browser.session = "hangs";
        yield* inOtherTab("user-1");
        yield* TestClock.adjust("14 days");
        yield* TestHost.settle;
        yield* play.expect(thisWeek).toExist();
        browser.session = "answers";
        yield* play.click(retry);
        yield* play.expect(signOut).toExist();
        yield* play.expect(thisWeek).toBeAbsent();
      }),
    );
  });

  layer(appTest("/signin"), { buildPerTest: true })("/signin beside another tab", (it) => {
    const create = HtmlLocator.role("button", { name: "Create account with passkey" });

    it.effect("offers no second account after a registration in another tab", () =>
      Effect.gen(function* () {
        browser.account = null;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(create).toExist();
        browser.session = "hangs";
        yield* inOtherTab("user-2");
        yield* play.expect(create).toBeAbsent();
        yield* TestClock.adjust("3 seconds");
        browser.session = "answers";
        yield* play.click(retry);
        yield* play.expect(create).toBeAbsent();
        yield* play.expect(HtmlLocator.role("link", { name: "Go to runs" })).toExist();
      }),
    );

    it.effect("offers the account again when the other tab signs out", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(create).toBeAbsent();
        yield* inOtherTab(null);
        yield* play.expect(create).toExist();
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("/settings beside another tab", (it) => {
    it.effect("shows a deletion that another tab schedules and cancels", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
        const scheduled = Locator.text("Deletion scheduled for 31 Dec 2026");
        yield* play.expect(scheduled).toBeAbsent();
        browser.deletion = "2026-12-31T08:00:00.000Z";
        yield* inOtherTab("user-1");
        yield* play.expect(scheduled).toExist();
        browser.deletion = null;
        yield* inOtherTab("user-1");
        yield* play.expect(scheduled).toBeAbsent();
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("/settings", (it) => {
    it.effect("keeps the typed shoe when the settings do not load after the sign-in", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Clifton 9");
        browser.account = null;
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
        browser.broken = "/settings";
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        expect(HtmlLocator.value(play.root.get(HtmlLocator.label("Brand")))).toBe("Hoka");
      }),
    );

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

  /** Ends the session, and signs the same user in while the API cannot read `path`. */
  const signInWithout = (path: string) =>
    Effect.gen(function* () {
      yield* inOtherTab(null);
      browser.broken = path;
      yield* inOtherTab("user-1");
    });

  const notRefreshed = Locator.text("Not refreshed");

  /** The enabled state of a button. */
  const isDisabled = (play: Page, name: string): boolean =>
    play.root.all(Locator.and(HtmlLocator.role("button", { name }), Locator.attr("disabled")))
      .length > 0;

  layer(appTest("/settings"), { buildPerTest: true })("/settings with an old CP", (it) => {
    it.effect("keeps a boundary in watts and saves no zone from the old CP", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const boundary = HtmlLocator.label("Z1 to Z2");
        yield* play.click(HtmlLocator.role("button", { name: "W" }));
        yield* play.type(boundary, "235");
        expect(isDisabled(play, "Save zones")).toBe(false);
        yield* play.expect(notRefreshed).toBeAbsent();

        browser.manualCp = 258;
        yield* signInWithout("/settings");
        yield* play.expect(signOut).toExist();
        yield* play.expect(notRefreshed).toExist();
        expect(HtmlLocator.value(play.root.get(boundary))).toBe("235");
        expect(isDisabled(play, "Save zones")).toBe(true);

        browser.broken = null;
        yield* play.click(retry);
        yield* play.expect(notRefreshed).toBeAbsent();
        yield* play.expect(Locator.text("CP 258 W")).toExist();
        expect(isDisabled(play, "Save zones")).toBe(false);
      }),
    );
  });

  layer(appTest("/plan"), { buildPerTest: true })("/plan with an old plan", (it) => {
    it.effect("sends no plan that it computes from the old one, and keeps the new goal", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* signInWithout("/plan");
        yield* play.expect(notRefreshed).toExist();
        yield* play.change(goal, "5:20:00");
        expect(browser.writes).toStrictEqual([]);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
        yield* play.expect(Locator.text("Plan not saved.")).toExist();

        browser.broken = null;
        const banner = Locator.attr("data-tone", "offline");
        yield* play.click(Locator.inside(banner, retry));
        yield* play.expect(notRefreshed).toBeAbsent();
        yield* play.click(retry);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(browser.writes).toHaveLength(1);
        expect(browser.writes[0]?.body).toContain('"targetMinSec":19200');
      }),
    );
  });

  /** The pages that keep their values after a failed read, with the path of the read. */
  const OLD_PAGES = [
    ["/runs", "/runs"],
    ["/fitness", "/fitness"],
    ["/prepare", "/routes"],
    [`/runs/${sampleRun.id}`, `/runs/${sampleRun.id}`],
  ] as const;

  for (const [url, path] of OLD_PAGES) {
    layer(appTest(url), { buildPerTest: true })(`${url} after a failed read`, (it) => {
      it.effect("keeps its content and marks it as not refreshed", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const before = play.root.all(Locator.attr("data-cell")).length;
          const headings = play.root.all(HtmlLocator.role("heading")).length;
          yield* signInWithout(path);
          yield* play.expect(signOut).toExist();
          yield* play.expect(notRefreshed).toExist();
          expect(play.root.all(HtmlLocator.role("heading"))).toHaveLength(headings);
          expect(play.root.all(Locator.attr("data-cell"))).toHaveLength(before);
          browser.broken = null;
          yield* play.click(retry);
          yield* play.expect(notRefreshed).toBeAbsent();
        }),
      );
    });
  }

  layer(appTest(`/runs/${sampleRun.id}`), { buildPerTest: true })("an old run", (it) => {
    it.effect("selects a range of the shown run, and trims it only after a refresh", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const range = HtmlLocator.role("region", { name: "Selected range" });
        yield* signInWithout(`/runs/${sampleRun.id}`);
        yield* play.fire(chart, "keydown", chartKey("Home"));
        yield* play.fire(chart, "keydown", chartKey("End", true));
        yield* play.expect(range).toExist();
        expect(isDisabled(play, "Trim to selection")).toBe(true);
        expect(isDisabled(play, "Save as stretch")).toBe(true);
        expect(play.root.head().title).not.toBe("Run");

        browser.broken = null;
        yield* play.click(retry);
        yield* play.expect(range).toExist();
        expect(isDisabled(play, "Trim to selection")).toBe(false);
        expect(isDisabled(play, "Save as stretch")).toBe(false);
      }),
    );
  });

  layer(appTest(`/runs/${sampleRun.id}`), { buildPerTest: true })("/runs/:runId", (it) => {
    it.effect("gives no name of a hidden run to the document", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("button", { name: "Edit run" })).toExist();
        expect(play.root.head().title).not.toBe("Run");
        browser.session = "hangs";
        yield* inOtherTab("user-2");
        expect(play.root.head().title).toBe("Run");
      }),
    );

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

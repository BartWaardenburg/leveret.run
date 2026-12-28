import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import type { McpToken } from "@leveret/contract/Mcp";
import type { TrainingPlan } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestGlobalEvents } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  emptyWeek,
  prepareRoutes,
  sampleDeletion,
  samplePlan,
  sampleRoute,
  sampleRun,
  sampleSettings,
  unauthorized,
} from "./apiFake.ts";
import { chart, chartHost, chartKey } from "./chartInput.ts";
import { FakeAssertion, FakeCredential } from "./passkeyFake.ts";
import { webHandler } from "./support/render.ts";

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
  /** The paths that refuse a read for want of a session, while the session goes on. */
  refuses: ReadonlyArray<string>;
  /** The number of session checks that a tab sent. */
  checks: number;
  /** Holds each write of `/plan` until it completes. */
  holdsPlan: Deferred.Deferred<void> | null;
  /** Holds each read of the settings until it completes. */
  holdsSettings: Deferred.Deferred<void> | null;
  /** Holds each change of the settings until it completes. */
  holdsChange: Deferred.Deferred<void> | null;
  /** Holds each sign-out until it completes. */
  holdsSignOut: Deferred.Deferred<void> | null;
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
  refuses: [],
  checks: 0,
  holdsPlan: null,
  holdsSettings: null,
  holdsChange: null,
  holdsSignOut: null,
  deletion: null,
};

const browser: Browser = { ...freshBrowser };

const notFound = {
  status: 404,
  body: { _tag: "@leveret/contract/NotFoundError", message: "Not found." },
};

/** An MCP token of the user. */
const sampleToken: McpToken = {
  id: "mcp_desk",
  label: "Desk",
  prefix: "lvr_mcp_0123",
  scopes: ["read_runs"],
  createdAt: Date.UTC(2026, 11, 20, 9),
  lastUsedAt: null,
  revokedAt: null,
};

const samples: typeof prepareRoutes = {
  ...emptyWeek,
  ...prepareRoutes,
  "/account/mcp-tokens": { status: 200, body: { version: 1, tokens: [sampleToken], audit: [] } },
};

/** The answer of an endpoint of the fake API that no test changes. */
const sampleAnswer = (method: string, path: string) => {
  const answer = samples[`${method} ${path}`] ?? samples[path] ?? notFound;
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

/**
 * The number of reads of one path that the API refuses at most. A page that
 * reads without end then stops, so the test fails and does not hang.
 */
const REFUSED_READS = 12;

/** Tells if the API refuses a read of a path. */
const isRefused = (method: string, path: string): boolean =>
  method === "GET" && Arr.contains(browser.refuses, path) && readsOf(path) <= REFUSED_READS;

/** The number of reads of a path. */
const readsOf = (path: string): number => Arr.filter(browser.reads, (read) => read === path).length;

/** Keeps each read, and each write with its user, for the assertions. */
const record = (user: string | null, method: string, path: string, body: string): void => {
  // The suggestion for today is a read with a body.
  if (method === "GET" || path === "/workouts/today") {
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

const answerOf = (request: HttpClientRequest.HttpClientRequest, path: string) => {
  if (!browser.online || path === browser.broken) {
    return { status: 503, body: {} };
  }
  const signIn = signInAnswer(path);
  const user = browser.account;
  const pageUser = request.headers["x-leveret-user"];
  if (signIn !== null) return signIn;
  if (pageUser !== undefined && pageUser !== user) return unauthorized;
  record(user, request.method, path, bodyText(request));
  return user === null || isRefused(request.method, path)
    ? unauthorized
    : protectedAnswer(user, request.method, path);
};

const bodyText = (request: HttpClientRequest.HttpClientRequest): string =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";

/** What holds a request now, or `null` for a request that goes on. */
const holdOf = (method: string, path: string): Deferred.Deferred<void> | null =>
  path === "/auth/logout"
    ? browser.holdsSignOut
    : method === "PUT"
      ? browser.holdsPlan
      : path !== "/settings"
        ? null
        : method === "GET"
          ? browser.holdsSettings
          : browser.holdsChange;

/** The API behind the web Worker. */
const api = HttpClient.make((request, url) =>
  Effect.gen(function* () {
    if (url.pathname === "/auth/session" && browser.session !== "answers") {
      return browser.session === "hangs"
        ? yield* Effect.never
        : HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
    }
    const held = holdOf(request.method, url.pathname);
    if (held !== null) {
      yield* Deferred.await(held);
    }
    const { status, body } = answerOf(request, url.pathname);
    return HttpClientResponse.fromWeb(request, Response.json(body, { status }));
  }),
).pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("http://api.test")));

/** The `HttpClient` of the browser entry: it calls the `/api` proxy of the web Worker. */
const tab = HttpClient.make((request, url) =>
  Effect.suspend(() => {
    if (url.pathname === "/api/auth/session") {
      browser.checks += 1;
    }
    const body = bodyText(request);
    const init = { method: request.method, headers: { ...request.headers } };
    const sent = new Request(url, body === "" ? init : { ...init, body });
    return Effect.map(
      Effect.promise(() => webHandler(api, "300 millis")(sent)),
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
    Layer.succeed(DeviceTimeZone, "UTC"),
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

/** Lets the answers of the API reach the tab. The page draws them only at the next step of the test. */
const receiveAnswers = Effect.repeat(
  Effect.callback<void>((resume) => {
    setImmediate(() => resume(Effect.void));
  }),
  { times: 10 },
);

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

const signIn = HtmlLocator.role("button", { name: "Sign in with passkey" });
const signOut = HtmlLocator.role("button", { name: "Sign out" });
const retry = HtmlLocator.role("button", { name: "Retry" });
const goal = HtmlLocator.label("Target time");

/** The button that sends the goal form. */
const storeGoal = HtmlLocator.role("button", { name: "Save goal" });

/** The fields of a form that takes no input. */
const disabledFields = Locator.attr("disabled", "");

/** The pages that the App keeps mounted and hidden. */
const hiddenPages = Locator.attr("hidden", "");

/** The part of a play that finds elements. */
interface Page {
  readonly root: { readonly all: (locator: Locator.Locator) => ReadonlyArray<unknown> };
}

/** Tells if the goal field is on the screen, and not only in a hidden page. */
const isShown = (play: Page): boolean =>
  play.root.all(goal).length > play.root.all(Locator.inside(hiddenPages, goal)).length;

/** Opens the goal editor of the race page and commits a goal of 5:20:00. */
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

  layer(appTest("/plan/race"), { buildPerTest: true })("/plan/race", (it) => {
    it.effect("offers the sign-in and keeps the unsaved goal for the same user", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = null;
        yield* play.click(storeGoal);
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
        yield* play.click(storeGoal);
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
        yield* play.click(storeGoal);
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

  layer(appTest("/plan/race"), { buildPerTest: true })("/plan/race in a background tab", (it) => {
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

  layer(appTest("/plan"), { buildPerTest: true })("/plan with a run of today", (it) => {
    it.effect("closes the open sheet of the week with its page", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const title = Locator.inside(Locator.className("rr-dialog"), Locator.tag("h2"));
        yield* play.click(HtmlLocator.role("button", { name: "Add Fri 2" }));
        yield* play.expect(title).toHaveText("Plan a run");
        yield* inOtherTab(null);
        yield* play.expect(title).toBeAbsent();
        yield* inOtherTab("user-1");
        yield* play.expect(title).toHaveText("Plan a run");
      }),
    );

    it.effect("reads the result of the run again after the session came back", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(sampleRun.startedAt);
        yield* HtmlPlay.make(App, Router.props(AppRoute));
        const detail = `/runs/${sampleRun.id}`;
        expect(readsOf(detail)).toBe(1);
        yield* inOtherTab(null);
        yield* inOtherTab("user-1");
        expect(readsOf(detail)).toBe(2);
      }),
    );
  });

  layer(appTest("/plan/race"), { buildPerTest: true })("race with a new marker", (it) => {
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
        yield* play.click(storeGoal);
        yield* play.click(signIn);
        yield* play.expect(signOut).toExist();
        const second = storage.get(MARKER_KEY);
        expect(second).not.toBe(first);
        yield* play.click(signOut);
        yield* play.click(HtmlLocator.role("button", { name: "Leave" }));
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

  layer(appTest("/plan/race"), { buildPerTest: true })("/plan/race and a navigation", (it) => {
    const plan = AppRoute.Race();

    /** Ends the session with an unsaved goal, and goes through `routes`. */
    const leaveWithDraft = (routes: ReadonlyArray<AppRoute>) =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        browser.account = null;
        yield* play.click(storeGoal);
        yield* play.expect(signIn).toExist();
        yield* Effect.forEach(routes, goTo);
        return play;
      });

    for (const [name, routes] of [
      ["the runs", [AppRoute.Runs({ search: {} }), plan]],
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
        const play = yield* leaveWithDraft([AppRoute.Runs({ search: {} })]);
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
        const play = yield* leaveWithDraft([AppRoute.Runs({ search: {} })]);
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

    for (const refuses of [
      ["/runs", "/fitness"],
      ["/runs", "/fitness", "/shoes"],
    ]) {
      it.effect(`ends when ${refuses.length} endpoints refuse a session that goes on`, () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          browser.reads = [];
          browser.checks = 0;
          browser.refuses = refuses;
          yield* inOtherTab("user-1");
          yield* play.expect(signOut).toExist();
          // One read of the return, and one more after the check of the first refusals.
          expect(Arr.map(refuses, readsOf)).toStrictEqual(Arr.map(refuses, () => 2));
          // The check of the return, and one check for each round of refusals.
          expect(browser.checks).toBe(3);

          browser.refuses = [];
          yield* play.click(retry);
          yield* play.expect(Locator.text("Not refreshed")).toBeAbsent();
          // The paths answered in the meantime, so a new refusal is a first one.
          browser.reads = [];
          browser.refuses = ["/runs"];
          yield* TestClock.adjust("1 minute");
          yield* goTo(AppRoute.Plan());
          yield* TestHost.settle;
          expect(readsOf("/runs")).toBe(2);
        }),
      );
    }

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

  /** The paths of the reads of user data. The map manifest is public. */
  const userReads = (): ReadonlySet<string> =>
    new Set(Arr.filter(browser.reads, (path) => path !== "/map/manifest"));

  /** Each page of a user. */
  const PAGES = [
    AppRoute.Home(),
    AppRoute.Runs({ search: {} }),
    AppRoute.RunReview({ params: { runId: sampleRun.id } }),
    AppRoute.Import(),
    AppRoute.Fitness(),
    AppRoute.Prepare({ search: {} }),
    AppRoute.RouteBuilder(),
    AppRoute.RouteEditor({ params: { routeId: sampleRoute.id } }),
    AppRoute.Plan(),
    AppRoute.Settings(),
    AppRoute.Watch(),
  ];

  for (const page of PAGES) {
    const path = AppRoute.printPath(page);
    layer(appTest(path), { buildPerTest: true })(`${path} back in sight`, (it) => {
      it.effect("reads the same data as at its opening", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const opening = userReads();
          expect(opening.size).toBeGreaterThan(0);
          browser.reads = [];
          yield* inOtherTab(null);
          yield* inOtherTab("user-1");
          yield* play.expect(signOut).toExist();
          expect(userReads()).toStrictEqual(opening);
        }),
      );
    });
  }

  layer(appTest("/plan/race"), { buildPerTest: true })("race kept behind another page", (it) => {
    it.effect("reads its data when the runner opens it, and not before", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* inOtherTab(null);
        yield* goTo(AppRoute.Runs({ search: {} }));
        browser.reads = [];
        yield* inOtherTab("user-1");
        yield* play.expect(signOut).toExist();
        expect(browser.reads).toContain("/runs");
        expect(browser.reads).not.toContain("/plan");

        browser.reads = [];
        yield* goTo(AppRoute.Race());
        expect(readsOf("/plan")).toBe(1);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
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

  layer(appTest("/settings"), { buildPerTest: true })("a sign-out beside another tab", (it) => {
    const question = HtmlLocator.role("dialog", { name: "Unsaved changes" });
    const token = HtmlLocator.label("Token name");
    /** Types a token name and asks to sign out, so the page asks about the changes. */
    const askToSignOut = Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Account" }));
      yield* play.type(token, "Laptop");
      yield* play.click(signOut);
      yield* play.expect(question).toExist();
      return play;
    });

    const failure = Locator.text("Sign out failed. You are still signed in. Try again.");
    /** Asks to sign out, and gives the way to let that request fail. */
    const signOutThatWaits = Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      const goOn = yield* Deferred.make<void>();
      browser.holdsSignOut = goOn;
      yield* play.click(signOut);
      const fail = Effect.gen(function* () {
        browser.broken = "/auth/logout";
        yield* Deferred.succeed(goOn, undefined);
        yield* TestHost.settle;
      });
      return { play, fail };
    });

    it.effect("closes the question of the user before when another user signs in", () =>
      Effect.gen(function* () {
        const play = yield* askToSignOut;
        yield* inOtherTab("user-2");
        yield* play.expect(question).toBeAbsent();
        yield* play.expect(signOut).toBeDisabled(false);
        expect(browser.account).toBe("user-2");
      }),
    );

    it.effect("asks nothing after the session ended and the same user came back", () =>
      Effect.gen(function* () {
        const play = yield* askToSignOut;
        yield* inOtherTab(null);
        yield* play.expect(question).toBeAbsent();
        yield* play.click(signIn);
        yield* play.expect(token).toHaveValue("Laptop");
        yield* play.expect(question).toBeAbsent();
      }),
    );

    it.effect("keeps the question when the session of the same user goes on", () =>
      Effect.gen(function* () {
        const play = yield* askToSignOut;
        yield* inOtherTab("user-1");
        yield* play.expect(question).toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Stay" }));
        yield* play.expect(token).toHaveValue("Laptop");
      }),
    );

    it.effect(
      "shows the page again when only the check before a failed sign-out got no answer",
      () =>
        Effect.gen(function* () {
          const { play, fail } = yield* signOutThatWaits;
          browser.session = "fails";
          yield* inOtherTab("user-1");
          yield* play.expect(retry).toExist();
          browser.session = "answers";
          yield* fail;
          yield* play.expect(retry).toBeAbsent();
          yield* play.expect(failure).toExist();
        }),
    );

    it.effect("keeps a sign-out on its way for another user, who gets no failure of it", () =>
      Effect.gen(function* () {
        const { play, fail } = yield* signOutThatWaits;
        yield* inOtherTab("user-2");
        // The answer of the sign-out also removes the page of this user, so the page takes no input.
        yield* play.expect(signOut).toBeAbsent();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Sign out", hidden: true }))
          .toBeDisabled(true);
        yield* fail;
        yield* play.expect(signOut).toBeDisabled(false);
        yield* play.expect(signOut).toBeFocused(false);
        yield* play.expect(failure).toBeAbsent();
      }),
    );

    it.effect("shows no failure after the session ended and the same user came back", () =>
      Effect.gen(function* () {
        const { play, fail } = yield* signOutThatWaits;
        yield* inOtherTab(null);
        browser.session = "fails";
        yield* fail;
        browser.session = "answers";
        yield* inOtherTab("user-1");
        yield* play.expect(signOut).toBeDisabled(false);
        yield* play.expect(failure).toBeAbsent();
      }),
    );

    it.effect("shows no failure of the user before", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        browser.broken = "/auth/logout";
        yield* play.click(signOut);
        yield* play.expect(failure).toExist();
        yield* inOtherTab("user-2");
        yield* play.expect(signOut).toExist();
        yield* play.expect(failure).toBeAbsent();
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("a browser that loses its storage", (it) => {
    it.effect("hides the page, also when the page did not handle the last answer yet", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(signOut).toExist();
        storage.set(MARKER_KEY, "400.a");
        yield* TestGlobalEvents.fireCustomEvent("leveret:session-marker");
        yield* receiveAnswers;
        browser.account = "user-2";
        browser.session = "hangs";
        storage.clear();
        yield* TestGlobalEvents.fireCustomEvent("leveret:session-marker");
        yield* TestHost.settle;
        yield* play.expect(signOut).toBeAbsent();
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

  /** The buttons that write on a card of the settings, with the tab and the read of the card. */
  const OLD_WRITES = [
    { tab: "Shoes", path: "/shoes", before: [], button: "Retire Tempo pair" },
    { tab: "Shoes", path: "/shoes", before: ["Retire Tempo pair"], button: "Retire" },
    { tab: "Account", path: "/account/deletion", before: [], button: "Cancel deletion" },
    {
      tab: "Account",
      path: "/account/deletion",
      before: ["Delete account"],
      button: "Schedule deletion",
    },
    { tab: "Account", path: "/account/sessions", before: [], button: "Sign out iPhone" },
    { tab: "Account", path: "/account/mcp-tokens", before: [], button: "Revoke Desk" },
  ];

  for (const { tab, path, before, button } of OLD_WRITES) {
    layer(appTest("/settings"), { buildPerTest: true })(`/settings with an old ${path}`, (it) => {
      it.effect(`disables ${button} until the read succeeds`, () =>
        Effect.gen(function* () {
          browser.deletion = button === "Cancel deletion" ? "2026-12-31T08:00:00.000Z" : null;
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.click(HtmlLocator.role("tab", { name: tab }));
          for (const step of before) {
            yield* play.click(HtmlLocator.role("button", { name: step }));
          }
          expect(isDisabled(play, button)).toBe(false);
          yield* signInWithout(path);
          yield* play.expect(notRefreshed).toExist();
          expect(isDisabled(play, button)).toBe(true);
          browser.broken = null;
          yield* play.click(retry);
          yield* play.expect(notRefreshed).toBeAbsent();
          expect(isDisabled(play, button)).toBe(false);
        }),
      );
    });
  }

  layer(appTest("/plan/race"), { buildPerTest: true })("race with an old plan", (it) => {
    it.effect("sends no plan that it computes from the old one, and keeps the new goal", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        yield* signInWithout("/plan");
        yield* play.expect(notRefreshed).toExist();
        expect(isDisabled(play, "Save goal")).toBe(true);
        expect(browser.writes).toStrictEqual([]);
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");

        browser.broken = null;
        yield* play.click(Locator.inside(Locator.attr("data-tone", "offline"), retry));
        yield* play.expect(notRefreshed).toBeAbsent();
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");
        yield* play.click(storeGoal);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
        expect(browser.writes).toHaveLength(1);
        expect(browser.writes[0]?.body).toContain('"targetMinSec":19200');
      }),
    );

    it.effect("locks the form during a save, and closes it at the answer after a failed read", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        const held = yield* Deferred.make<void>();
        browser.holdsPlan = held;
        yield* play.click(storeGoal);
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saving");
        yield* play.expect(Locator.inside(disabledFields, goal)).toExist();
        yield* signInWithout("/plan");
        yield* play.expect(notRefreshed).toExist();
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:20:00");

        browser.broken = null;
        yield* Deferred.succeed(held, undefined);
        yield* TestHost.settle;
        expect(browser.writes).toHaveLength(1);
        expect(browser.writes[0]?.body).toContain('"targetMinSec":19200');
        yield* play.expect(goal).toBeAbsent();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Saved");
      }),
    );
  });

  layer(appTest("/plan/race"), { buildPerTest: true })("/plan/race after a new sign-in", (it) => {
    it.effect("keeps the draft of the new user when the answer of the earlier one arrives", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        const held = yield* Deferred.make<void>();
        browser.holdsPlan = held;
        yield* play.click(storeGoal);
        yield* inOtherTab("user-2");
        yield* play.click(HtmlLocator.role("button", { name: "Edit goal" }));
        yield* play.type(goal, "5:10:00");

        yield* Deferred.succeed(held, undefined);
        yield* TestHost.settle;
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:10:00");
        expect(isDisabled(play, "Save goal")).toBe(false);
      }),
    );

    it.effect("keeps a newer draft when an answer arrives after the time limit", () =>
      Effect.gen(function* () {
        const play = yield* editGoal;
        const held = yield* Deferred.make<void>();
        browser.holdsPlan = held;
        yield* play.click(storeGoal);
        yield* TestClock.adjust("30 seconds");
        yield* play.type(goal, "5:10:00");
        yield* Deferred.succeed(held, undefined);
        yield* TestHost.settle;
        expect(HtmlLocator.value(play.root.get(goal))).toBe("5:10:00");
        expect(isDisabled(play, "Save goal")).toBe(false);
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("a write that reads first", (it) => {
    it.effect("sends nothing after the session changed during its read", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(HtmlLocator.label("Z2 to Z3"), "88");
        const held = yield* Deferred.make<void>();
        browser.holdsSettings = held;
        yield* play.click(HtmlLocator.role("button", { name: "Save zones" }));
        yield* inOtherTab(null);
        yield* inOtherTab("user-1");
        yield* Deferred.succeed(held, undefined);
        yield* TestHost.settle;
        expect(browser.writes).toStrictEqual([]);
      }),
    );
  });

  layer(appTest("/settings"), { buildPerTest: true })("a choice that waits", (it) => {
    it.effect("goes nowhere after the session changed", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const held = yield* Deferred.make<void>();
        browser.holdsChange = held;
        yield* play.click(HtmlLocator.role("button", { name: "mi" }));
        yield* play.click(HtmlLocator.role("button", { name: "°F" }));
        yield* inOtherTab(null);
        yield* inOtherTab("user-1");
        yield* Deferred.succeed(held, undefined);
        yield* TestHost.settle;
        yield* play.expect(HtmlLocator.role("alert")).toHaveText("Signed out.");
        expect(Arr.map(browser.writes, ({ body }) => body)).toStrictEqual([
          expect.stringContaining('"distanceUnit":"mi"'),
        ]);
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

  /** The delete of a saved item: the button that asks, and the button that sends the write. */
  const OLD_DELETES = [
    {
      url: "/prepare",
      path: "/routes",
      ask: `Delete ${sampleRoute.name}`,
      question: HtmlLocator.role("group", { name: `Delete ${sampleRoute.name}` }),
      confirm: "Delete route",
    },
    {
      url: `/runs/${sampleRun.id}`,
      path: `/runs/${sampleRun.id}`,
      ask: "Delete run",
      question: HtmlLocator.role("dialog", { name: "Delete run" }),
      confirm: "Delete run",
    },
  ];

  for (const { url, path, ask, question, confirm } of OLD_DELETES) {
    layer(appTest(url), { buildPerTest: true })(`${url} with an old item`, (it) => {
      it.effect("deletes it only after a refresh", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.click(HtmlLocator.role("button", { name: ask }));
          const button = Locator.inside(
            question,
            Locator.and(HtmlLocator.role("button", { name: confirm }), Locator.attr("disabled")),
          );
          yield* play.expect(button).toBeAbsent();
          yield* signInWithout(path);
          yield* play.expect(notRefreshed).toExist();
          yield* play.expect(button).toExist();
          browser.broken = null;
          yield* play.click(retry);
          yield* play.expect(button).toBeAbsent();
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

    it.effect("sends only the edited title, so a note from another tab stays", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Edit run" }));
        yield* play.type(HtmlLocator.label("Title"), "Hill reps");
        yield* play.click(HtmlLocator.role("button", { name: "Save changes" }));
        expect(Arr.map(browser.writes, ({ path, body }) => [path, body])).toStrictEqual([
          [`/runs/${sampleRun.id}`, `{"title":"Hill reps","baseChangeSeq":${sampleRun.changeSeq}}`],
        ]);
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

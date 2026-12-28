/** The sign-in, a new account and the sign-out while the API or the runner takes long to answer. */
import { afterEach, beforeEach, describe, expect, it, layer, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import { setupStyle } from "../src/app/setupStyle.ts";
import {
  type Answer,
  type ApiFake,
  apiRoutes,
  pending,
  posted,
  prepareRoutes,
  sampleSettings,
  session,
  signedInRoutes,
  unauthorized,
} from "./apiFake.ts";
import { FakeAssertion, FakeAttestation, FakeCredential } from "./passkeyFake.ts";
import { plannedRun, planServer } from "./planFake.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const signIn = button("Sign in with passkey");
const register = button("Create account with passkey");
const signOut = button("Sign out");
const alert = HtmlLocator.role("alert");

const LOGIN_OPTIONS = "/auth/passkey/login/options";
const LOGIN_VERIFY = "/auth/passkey/login/verify";
const REGISTER_OPTIONS = "/auth/passkey/register/options";
const REGISTER_VERIFY = "/auth/passkey/register/verify";

const answers: Parameters<typeof apiRoutes>[0] = {
  ...signedInRoutes,
  "/auth/session": unauthorized,
  [LOGIN_OPTIONS]: {
    status: 200,
    body: { challengeId: "c1", options: { challenge: "AAEC", rpId: "localhost" } },
  },
  [LOGIN_VERIFY]: session,
  [REGISTER_OPTIONS]: {
    status: 200,
    body: {
      challengeId: "c1",
      options: {
        challenge: "AAEC",
        rp: { name: "Leveret", id: "localhost" },
        user: { id: "AAEC", name: "runner", displayName: "Leveret Runner" },
        pubKeyCredParams: [{ alg: -7, type: "public-key" }],
      },
    },
  },
  [REGISTER_VERIFY]: session,
};

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const appWith = (api: ApiFake, history: Router.History) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, history }),
    AtomRegistry.layer,
    api.layer,
    testProbe,
  ).pipe(Layer.provideMerge(TestHtmlHost.layer()), Layer.provideMerge(TestHost.layer()));

const appTest = (url: string, api: ApiFake) => appWith(api, Router.memoryHistory(url));

const openPage = HtmlPlay.make(App, Router.props(AppRoute));

const pathsOf = (api: ApiFake): ReadonlyArray<string> =>
  Arr.map(posted(api), ({ url }) => new URL(url).pathname);

/** The two passkey dialogs of the browser: what each one gives. */
const browser = {
  get: (): Promise<unknown> => Promise.resolve(new FakeCredential()),
  create: (): Promise<unknown> => Promise.resolve(new FakeCredential(new FakeAttestation())),
};

const NO_ANSWER = "Leveret does not answer.";

/** Each request of the two ceremonies, with the text for a request without an answer. */
const REQUESTS = [
  { path: LOGIN_OPTIONS, start: signIn, text: NO_ANSWER },
  { path: LOGIN_VERIFY, start: signIn, text: NO_ANSWER },
  { path: REGISTER_OPTIONS, start: register, text: NO_ANSWER },
  {
    path: REGISTER_VERIFY,
    start: register,
    text: `${NO_ANSWER} Try to sign in with the new passkey first.`,
  },
];

/** The two dialogs, each with the button that opens it and the status while it is open. */
const DIALOGS: ReadonlyArray<{
  readonly dialog: keyof typeof browser;
  readonly start: typeof signIn;
  readonly status: string;
  readonly credential: FakeCredential;
}> = [
  { dialog: "get", start: signIn, status: "Signing in", credential: new FakeCredential() },
  {
    dialog: "create",
    start: register,
    status: "Creating account",
    credential: new FakeCredential(new FakeAttestation()),
  },
];

/** The page of a signed-in runner: the runs, with the sign-out in the rail. */
const expectSignedIn = (play: Effect.Success<typeof openPage>) =>
  Effect.gen(function* () {
    yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
    yield* play.expect(signOut).toExist();
  });

describe("the sign-in page", () => {
  beforeEach(() => {
    browser.get = () => Promise.resolve(new FakeCredential());
    browser.create = () => Promise.resolve(new FakeCredential(new FakeAttestation()));
    vi.stubGlobal("PublicKeyCredential", FakeCredential);
    vi.stubGlobal("AuthenticatorAssertionResponse", FakeAssertion);
    vi.stubGlobal("AuthenticatorAttestationResponse", FakeAttestation);
    vi.stubGlobal("navigator", {
      credentials: { get: () => browser.get(), create: () => browser.create() },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const { path, start, text } of REQUESTS) {
    const silent = apiRoutes({ ...answers, [path]: pending });
    layer(appTest("/signin", silent), { buildPerTest: true })((it) => {
      it.effect(`gives the buttons back when ${path} gets no answer`, () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          yield* play.click(start);
          expect(pathsOf(silent).at(-1)).toBe(path);
          yield* TestClock.adjust("19 seconds");
          yield* play.expect(start).toBeDisabled();
          yield* TestClock.adjust("2 seconds");
          yield* play.expect(alert).toHaveText(text);
          yield* play.expect(signIn).toBeDisabled(false);
          yield* play.expect(register).toBeDisabled(false);
        }),
      );
    });

    const broken = apiRoutes({ ...answers, [path]: { status: 502, body: {} } });
    layer(appTest("/signin", broken), { buildPerTest: true })((it) => {
      it.effect(`gives the same text when the API fails at ${path}`, () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          yield* play.click(start);
          yield* play.expect(alert).toHaveText(text);
        }),
      );
    });
  }

  const refused = apiRoutes({ ...answers, [REGISTER_VERIFY]: unauthorized });
  layer(appTest("/signin", refused), { buildPerTest: true })((it) => {
    it.effect("tells that the API refused a new passkey", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        yield* play.click(register);
        yield* play.expect(alert).toHaveText("The passkey was not accepted.");
        // The reason stands above the buttons, so it is in view before the next try.
        const cards = Arr.map(play.root.all(Locator.className("rr-onb-card")), Locator.textOf);
        expect(Arr.join(cards, " ")).toMatch(
          /The passkey was not accepted\..*Sign in with passkey/u,
        );
      }),
    );
  });

  const signedIn = apiRoutes({
    ...answers,
    "/auth/session": [unauthorized, unauthorized, session],
    [LOGIN_VERIFY]: [pending, session],
  });
  layer(appTest("/signin", signedIn), { buildPerTest: true })((it) => {
    it.effect("signs in after a try without an answer", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        yield* play.click(signIn);
        yield* TestClock.adjust("21 seconds");
        yield* play.expect(alert).toHaveText(NO_ANSWER);
        yield* play.click(signIn);
        yield* expectSignedIn(play);
        expect(pathsOf(signedIn)).toStrictEqual([
          LOGIN_OPTIONS,
          LOGIN_VERIFY,
          LOGIN_OPTIONS,
          LOGIN_VERIFY,
        ]);
      }),
    );
  });

  for (const { dialog, start, status, credential } of DIALOGS) {
    const patient = apiRoutes({ ...answers, "/auth/session": [unauthorized, session] });
    layer(appTest("/signin", patient), { buildPerTest: true })((it) => {
      it.effect(`waits for the runner in the passkey dialog with "${status}"`, () =>
        Effect.gen(function* () {
          const confirmed = yield* Deferred.make<FakeCredential>();
          const services = yield* Effect.context<never>();
          browser[dialog] = () => Effect.runPromiseWith(services)(Deferred.await(confirmed));
          const play = yield* openPage;
          yield* play.click(start);
          yield* TestClock.adjust("4 minutes");
          yield* play.expect(HtmlLocator.role("status")).toHaveText(status);
          yield* Deferred.succeed(confirmed, credential);
          yield* TestHost.settle;
          yield* expectSignedIn(play);
        }),
      );
    });
  }

  for (const { path, start } of [
    { path: LOGIN_VERIFY, start: signIn },
    { path: REGISTER_VERIFY, start: register },
  ]) {
    const cookieOnly = apiRoutes({
      ...answers,
      "/auth/session": [unauthorized, session],
      [path]: pending,
    });
    layer(appTest("/signin", cookieOnly), { buildPerTest: true })((it) => {
      it.effect(`shows the session when only the cookie of ${path} arrived`, () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          yield* play.click(start);
          yield* TestClock.adjust("21 seconds");
          yield* play.expect(HtmlLocator.role("link", { name: "Go to runs" })).toExist();
          yield* play.expect(signOut).toExist();
          yield* play.expect(alert).toHaveCount(0);
          yield* play.expect(register).toHaveCount(0);
        }),
      );
    });
  }
});

describe("the sign-out", () => {
  const pages: Parameters<typeof apiRoutes>[0] = {
    ...signedInRoutes,
    ...prepareRoutes,
    "/routes/router": { status: 200, body: { version: 1, configured: true, state: "ready" } },
    "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
    "/account/mcp-tokens": { status: 200, body: { version: 1, tokens: [], audit: [] } },
  };
  /** The sign-out button while the page takes no input. */
  const blockedSignOut = HtmlLocator.role("button", { name: "Sign out", hidden: true });
  const failure = "Sign out failed. You are still signed in. Try again.";

  const silent = apiRoutes({
    ...pages,
    "/auth/logout": [pending, { status: 200, body: { ok: true } }],
  });
  layer(appTest("/", silent), { buildPerTest: true })((it) => {
    it.effect("offers a retry when the API does not answer", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        yield* play.click(signOut);
        yield* TestClock.adjust("19 seconds");
        yield* play.expect(blockedSignOut).toBeDisabled();
        yield* TestClock.adjust("2 seconds");
        yield* play.expect(alert).toHaveText(failure);
        yield* play.click(signOut);
        yield* play.expect(signIn).toExist();
      }),
    );
  });

  /** The roles of the controls that take a click or a key. */
  const CONTROLS = ["button", "link", "tab", "textbox", "spinbutton", "checkbox"] as const;
  /** The number of controls that the runner can use now. */
  const usable = (play: Effect.Success<typeof openPage>): number =>
    Arr.reduce(CONTROLS, 0, (count, role) => count + play.root.all(HtmlLocator.role(role)).length);
  const leaving = Locator.text("Signing out");
  const late = (answer: Answer): Answer => ({ ...answer, delay: 5000 });

  for (const url of ["/", "/settings", "/plan", "/prepare/routes/new", "/signin"]) {
    const slow = apiRoutes({ ...pages, "/auth/logout": late({ status: 200, body: { ok: true } }) });
    layer(appTest(url, slow), { buildPerTest: true })((it) => {
      it.effect(`takes no input at ${url} until the answer`, () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          expect(usable(play)).toBeGreaterThan(0);
          yield* play.expect(Locator.text("Page not found.")).toBeAbsent();
          yield* play.click(signOut);
          expect(usable(play)).toBe(0);
          yield* play.expect(HtmlLocator.role("status")).toHaveText("Signing out");
          // The note beside the button and the status for assistive technology.
          yield* play.expect(leaving).toHaveCount(2);
          yield* TestClock.adjust("5 seconds");
          yield* play.expect(signIn).toExist();
          yield* play.expect(leaving).toBeAbsent();
        }),
      );
    });

    const broken = apiRoutes({ ...pages, "/auth/logout": late({ status: 503, body: {} }) });
    layer(appTest(url, broken), { buildPerTest: true })((it) => {
      it.effect(`gives the page at ${url} back after a failure, with the focus on the button`, () =>
        Effect.gen(function* () {
          const play = yield* openPage;
          const before = usable(play);
          yield* play.click(signOut);
          yield* TestClock.adjust("5 seconds");
          yield* play.expect(alert).toHaveText(failure);
          yield* play.expect(signOut).toBeFocused();
          expect(usable(play)).toBe(before);
          yield* play.expect(leaving).toBeAbsent();
        }),
      );
    });
  }

  it("dims the sign-in page after a moment, as the other pages", () => {
    expect(setupStyle).toMatch(
      /\[inert\] > \.rr-onb-main, \[inert\] \.rr-onb-lockup \{ opacity: 0\.5; transition: opacity \d+ms ease 400ms; \}/u,
    );
  });

  it.effect("does not wait for the request of a document that is gone", () => {
    const hanging = apiRoutes({ ...pages, "/auth/logout": pending });
    const history = Router.memoryHistory("/settings");
    const visit = <A, E>(
      steps: Effect.Effect<A, E, Layer.Success<ReturnType<typeof appWith>> | Scope.Scope>,
    ) => steps.pipe(Effect.provide(appWith(hanging, history)), Effect.scoped);
    return Effect.gen(function* () {
      yield* visit(
        Effect.gen(function* () {
          const play = yield* openPage;
          yield* play.click(signOut);
          const router = yield* Router.Router;
          yield* router.navigate(AppRoute.Fitness.href());
          yield* router.back;
          yield* TestHost.settle;
          expect(usable(play)).toBe(0);
        }),
      );
      yield* visit(
        Effect.gen(function* () {
          const play = yield* openPage;
          yield* play.expect(signOut).toBeDisabled(false);
          yield* play.expect(leaving).toBeAbsent();
        }),
      );
    });
  });

  const unsaved = HtmlLocator.role("dialog", { name: "Unsaved changes" });
  const drawing = apiRoutes({
    ...pages,
    "POST /routes/snap": { status: 503, body: {} },
    "/auth/logout": late({ status: 503, body: {} }),
  });
  layer(appTest("/prepare/routes/new", drawing), { buildPerTest: true })((it) => {
    it.effect("takes no undo key of the route builder until the answer", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        const map = HtmlLocator.role("application", { name: "Route map" });
        const waypoint = HtmlLocator.role("button", { name: /^Remove waypoint/u, hidden: true });
        yield* play.keydown(map, "Enter");
        yield* play.keydown(map, "Enter");
        yield* play.click(signOut);
        yield* play.click(Locator.inside(unsaved, button("Leave")));
        // The keys belong to the document, which `inert` does not stop. Without a listener, `press` fails.
        yield* Effect.exit(play.press("z", { meta: true }));
        yield* play.expect(waypoint).toHaveCount(2);
        // The page stays on the screen.
        yield* play.expect(Locator.inside(Locator.attr("hidden", ""), waypoint)).toBeAbsent();
        yield* TestClock.adjust("5 seconds");
        yield* play.expect(alert).toHaveText(failure);
        yield* play.expect(waypoint).toHaveCount(2);
        yield* play.press("z", { meta: true });
        yield* play.expect(waypoint).toHaveCount(1);
      }),
    );

    it.effect("keeps the draft for a runner who goes back during the request", () => {
      const history = Router.memoryHistory("/runs");
      return Effect.gen(function* () {
        const play = yield* openPage;
        const router = yield* Router.Router;
        yield* router.navigate("/prepare/routes/new");
        yield* TestHost.settle;
        yield* play.keydown(HtmlLocator.role("application", { name: "Route map" }), "Enter");
        yield* play.click(signOut);
        yield* play.click(Locator.inside(unsaved, button("Leave")));
        yield* router.back;
        yield* TestHost.settle;
        yield* play.expect(unsaved).toBeAbsent();
        yield* TestClock.adjust("5 seconds");
        yield* play.expect(alert).toHaveText(failure);
        yield* router.forward;
        yield* TestHost.settle;
        yield* play.expect(button("Remove waypoint 1")).toExist();
      }).pipe(Effect.provide(appWith(drawing, history)), Effect.scoped);
    });
  });

  const week = planServer([plannedRun("a", "2026-12-22", "easy")]);
  const linked = apiRoutes({
    ...pages,
    ...week.routes,
    "/scheduled-runs": {
      status: 200,
      body: { version: 1, today: "2026-12-22", timeZone: "UTC", cpWatts: 288, runs: week.runs },
      delay: 1000,
    },
    "/auth/logout": late({ status: 503, body: {} }),
  });
  layer(appTest("/plan?workout=cp-test", linked), { buildPerTest: true })((it) => {
    it.effect("opens the sheet of a link after the answer, not during the request", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        const add = (hidden: boolean) =>
          HtmlLocator.role("button", { name: "Add to week", hidden });
        yield* play.expect(add(true)).toBeAbsent();
        yield* play.click(signOut);
        yield* TestClock.adjust("2 seconds");
        yield* play.expect(add(true)).toBeAbsent();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Signing out");
        yield* TestClock.adjust("3 seconds");
        yield* play.expect(add(false)).toExist();
      }),
    );
  });

  const refused = apiRoutes({ ...pages, "/auth/logout": late({ status: 503, body: {} }) });
  layer(appTest("/settings", refused), { buildPerTest: true })((it) => {
    it.effect("keeps the text that the runner chose to leave, after a failure", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        const token = HtmlLocator.label("Token name");
        yield* play.type(token, "Desk");
        yield* play.click(signOut);
        yield* play.expect(leaving).toBeAbsent();
        yield* play.click(Locator.inside(unsaved, button("Leave")));
        expect(usable(play)).toBe(0);
        yield* TestClock.adjust("5 seconds");
        yield* play.expect(alert).toHaveText(failure);
        yield* play.expect(token).toHaveValue("Desk");
        yield* play.type(token, "Desktop");
        yield* play.expect(token).toHaveValue("Desktop");
      }),
    );
  });
});

/** The sign-in, a new account and the sign-out while the API or the runner takes long to answer. */
import { afterEach, beforeEach, describe, expect, layer, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type ApiFake,
  apiRoutes,
  pending,
  posted,
  sampleSettings,
  session,
  signedInRoutes,
  unauthorized,
} from "./apiFake.ts";
import { FakeAssertion, FakeAttestation, FakeCredential } from "./passkeyFake.ts";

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

const appTest = (url: string, api: ApiFake) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api.layer).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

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
  const silent = apiRoutes({
    ...signedInRoutes,
    "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
    "/auth/logout": [pending, { status: 200, body: { ok: true } }],
  });
  layer(appTest("/", silent), { buildPerTest: true })((it) => {
    it.effect("offers a retry when the API does not answer", () =>
      Effect.gen(function* () {
        const play = yield* openPage;
        yield* play.click(signOut);
        yield* TestClock.adjust("19 seconds");
        yield* play.expect(signOut).toBeDisabled();
        yield* TestClock.adjust("2 seconds");
        yield* play
          .expect(alert)
          .toHaveText("Sign out failed. You are still signed in. Try again.");
        yield* play.click(signOut);
        yield* play.expect(signIn).toExist();
      }),
    );
  });
});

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

/** The passkey dialog of the browser: what it gives for a sign-in. */
const browser = {
  assertion: (): Promise<unknown> => Promise.resolve(new FakeCredential()),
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

describe("the sign-in page", () => {
  beforeEach(() => {
    browser.assertion = () => Promise.resolve(new FakeCredential());
    vi.stubGlobal("PublicKeyCredential", FakeCredential);
    vi.stubGlobal("AuthenticatorAssertionResponse", FakeAssertion);
    vi.stubGlobal("AuthenticatorAttestationResponse", FakeAttestation);
    vi.stubGlobal("navigator", {
      credentials: {
        get: () => browser.assertion(),
        create: () => Promise.resolve(new FakeCredential(new FakeAttestation())),
      },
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
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
        expect(pathsOf(signedIn)).toStrictEqual([
          LOGIN_OPTIONS,
          LOGIN_VERIFY,
          LOGIN_OPTIONS,
          LOGIN_VERIFY,
        ]);
      }),
    );
  });

  const patient = apiRoutes({ ...answers, "/auth/session": [unauthorized, session] });
  layer(appTest("/signin", patient), { buildPerTest: true })((it) => {
    it.effect("waits for the runner in the passkey dialog", () =>
      Effect.gen(function* () {
        const confirmed = yield* Deferred.make<FakeCredential>();
        const services = yield* Effect.context<never>();
        browser.assertion = () => Effect.runPromiseWith(services)(Deferred.await(confirmed));
        const play = yield* openPage;
        yield* play.click(signIn);
        yield* TestClock.adjust("4 minutes");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Signing in");
        yield* Deferred.succeed(confirmed, new FakeCredential());
        yield* TestHost.settle;
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
      }),
    );
  });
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

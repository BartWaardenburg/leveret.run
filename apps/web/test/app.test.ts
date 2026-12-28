import { assert, describe, expect, layer, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { bytesToBase64 } from "../src/app/base64.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { AppRoute } from "../src/app/routes.ts";
import { setupStyle } from "../src/app/setupStyle.ts";
import {
  apiRoutes,
  bodiesOf,
  posted,
  sampleRun,
  sampleSettings,
  sent,
  session,
  signedInRoutes,
  signedOutRoutes,
  unauthorized,
  watchCodeRateLimited,
  pending,
  runList,
  urlsOf,
} from "./apiFake.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

const signedIn = apiRoutes(signedInRoutes);

describe("the app on the test host", () => {
  layer(appTest("/", signedIn.layer), { buildPerTest: true })("the runs page", (it) => {
    it.effect("lists the runs of the user with a link to each review", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        assert.strictEqual(play.root.head().title, "Leveret: Runs");
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toExist();
        const link = play.root.get(HtmlLocator.role("link", { name: "Tempo" }));
        expect(link.attrs?.["href"]).toBe(`/runs/${sampleRun.id}`);
        yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toExist();
      }),
    );

    it.effect(
      "puts the sums of a week in the columns of its runs, with one sign for no value",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          expect(play.root.get(Locator.className("rr-week-head")).attrs?.["class"]).toContain(
            "rr-runs-grid",
          );
          const sums = play.root.all(
            Locator.inside(Locator.className("rr-week-sum"), Locator.tag("span")),
          );
          const columns = Arr.flatMap(sums, ({ attrs }) =>
            typeof attrs?.["data-col"] === "string" ? [attrs["data-col"]] : [],
          );
          expect(columns).toStrictEqual(["runs", "distance", "time", "load"]);
          expect(Locator.textOf(play.root.get(Locator.className("rr-runs")))).not.toMatch(
            /[\u2013\u2014]/u,
          );
        }),
    );
  });

  const incomplete = apiRoutes({
    ...signedInRoutes,
    "/runs": {
      status: 200,
      body: {
        version: 1,
        runs: [sampleRun, { ...sampleRun, id: "run-whole", title: "Whole" }],
        incompleteIds: [sampleRun.id],
      },
    },
  });

  layer(appTest("/", incomplete.layer), { buildPerTest: true })(
    "the runs page with a run that the server reads in part",
    (it) => {
      it.effect("labels only that run", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const names = Arr.map(play.root.all(Locator.attr("data-col", "run")), Locator.textOf);
          expect(names).toStrictEqual(["Run", "TempoIncomplete", "Whole"]);
        }),
      );
    },
  );

  layer(appTest("/runs", apiRoutes(signedOutRoutes).layer), { buildPerTest: true })(
    "the runs page without a session",
    (it) => {
      it.effect("shows the sign-in link in the page and in the sidebar", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(Locator.text("Signed out.", { exact: false })).toExist();
          const links = play.root.all(HtmlLocator.role("link", { name: "Sign in" }));
          expect(links.length).toBe(2);
          yield* play.expect(HtmlLocator.role("table", { name: "Runs" })).toBeAbsent();
        }),
      );
    },
  );

  const flakyApi = apiRoutes({
    ...signedInRoutes,
    "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
    "/auth/session": [{ status: 500, body: { message: "Down." } }, session],
  });

  layer(appTest("/runs", flakyApi.layer), { buildPerTest: true })(
    "the runs page when the API does not answer",
    (it) => {
      it.effect("shows the banner above the heading and retries the reads", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          const banner = HtmlLocator.role("alert");
          yield* play.expect(banner).toHaveText(/Leveret does not answer\./u);
          const page = play.root.get(Locator.className("rr-page"));
          expect(Locator.textOf(page)).toMatch(/^Leveret does not answer\..*Runs$/u);
          yield* play.expect(HtmlLocator.role("link", { name: "Sign in" })).toBeAbsent();
          yield* play.click(
            Locator.inside(banner, HtmlLocator.role("button", { name: "Try again" })),
          );
          yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toExist();
          yield* play.expect(banner).toBeAbsent();
        }),
      );
    },
  );

  layer(appTest(`/runs/${sampleRun.id}`, signedIn.layer), { buildPerTest: true })(
    "the run review",
    (it) => {
      it.effect("shows the readouts and the power, heart rate and pace lanes", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          assert.strictEqual(play.root.head().title, "Leveret: Tempo");
          yield* play
            .expect(HtmlLocator.role("group", { name: "Avg power" }))
            .toHaveText("Avg power281 W");
          yield* play
            .expect(HtmlLocator.role("group", { name: "Distance" }))
            .toHaveText("Distance12.35 km5:02 /km avg");
          yield* play
            .expect(HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" }))
            .toExist();
        }),
      );
    },
  );

  const missing = apiRoutes({
    ...signedInRoutes,
    "/runs/run_gone": {
      status: 404,
      body: { _tag: "@leveret/contract/NotFoundError", message: "Run run_gone not found." },
    },
  });

  layer(appTest("/runs/run_gone", missing.layer), { buildPerTest: true })(
    "the review of a missing run",
    (it) => {
      it.effect("says that the run is not found", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.role("alert")).toHaveText("Run not found.");
          yield* play.expect(HtmlLocator.role("heading", { name: "Run", level: 1 })).toExist();
        }),
      );
    },
  );

  layer(appTest("/fitness", signedIn.layer), { buildPerTest: true })("the fitness page", (it) => {
    it.effect("shows critical power, the CP history and the daily load", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("group", { name: "Critical power" }))
          .toHaveText("Critical power288W+7 W since 1 Oct");
        yield* play.expect(HtmlLocator.role("group", { name: "Form" })).toHaveText("Form\u221217");
        yield* play
          .expect(HtmlLocator.role("region", { name: "Training status" }))
          .toHaveText("FitnessCP288 W +7 W7-day distance0.0 km7-day load0");
        const history = play.root.get(HtmlLocator.role("table", { name: "Critical power" }));
        yield* play
          .expect(HtmlLocator.role("table", { name: "Prediction" }))
          .toHaveText("PredictionLowPredictedHighHalf marathon1:38:371:41:401:44:43");
        const inner = Locator.all(
          history,
          Locator.inside(Locator.className("rr-compare"), Locator.tag("tr")),
        );
        const rows = Arr.filter(
          Locator.all(history, Locator.tag("tr")),
          (row) => row.attrs?.["class"] !== "rr-fit-why" && !Arr.contains(inner, row),
        );
        expect(Arr.map(rows, (row) => Locator.textOf(row))).toStrictEqual([
          "DateType3 min W12 min WCP WCP 280\u2013290 WW\u2032 kJChange",
          "Thu 15 Oct 2026Auto288+7 W",
          "Thu 1 Oct 2026Unknown281",
        ]);
        yield* play
          .expect(
            Locator.inside(
              HtmlLocator.role("table", { name: "Critical power" }),
              Locator.text("Why 288 W · contributing efforts"),
            ),
          )
          .toBeAbsent();
        const daily = play.root.get(
          HtmlLocator.role("table", { name: "Fitness, fatigue and form" }),
        );
        expect(
          Arr.map(Locator.all(daily, Locator.tag("tr")), (row) => Locator.textOf(row)),
        ).toStrictEqual([
          "DateLoadFitnessFatigueForm",
          "2026-10-1595.341.558.7-17.2",
          "2026-10-140.040.250.1-9.9",
        ]);
      }),
    );
  });

  const importApi = apiRoutes({
    ...signedInRoutes,
    "/imports/fit": [
      { status: 200, body: { version: 1, runId: sampleRun.id, deduplicated: false, changeSeq: 1 } },
      { status: 200, body: { version: 1, runId: sampleRun.id, deduplicated: true, changeSeq: 1 } },
    ],
  });

  const importTest = Layer.merge(
    appTest("/import", importApi.layer),
    Layer.succeed(DeviceTimeZone, "Asia/Tokyo"),
  );

  layer(importTest, { buildPerTest: true })("the import page", (it) => {
    it.effect("reads each chosen file, posts it with the time zone and links the run", () =>
      Effect.gen(function* () {
        const bytes = new Uint8Array([14, 16, 0x6c, 0x08, 0xff, 0x00, 0x7f]);
        const first = new File([bytes], "tempo.fit");
        const again = new File([bytes], "tempo-copy.fit");
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(HtmlLocator.label("Stryd CP (W)"), "285");
        yield* play.change(HtmlLocator.label("FIT files"), { files: [first, again] });
        yield* play.expect(Locator.text("Imported")).toExist();
        yield* play.expect(Locator.text("Duplicate")).toExist();
        expect(yield* bodiesOf(posted(importApi))).toStrictEqual([
          {
            filename: "tempo.fit",
            fitBase64: bytesToBase64(bytes),
            strydCpWatts: 285,
            timeZone: "Asia/Tokyo",
          },
          {
            filename: "tempo-copy.fit",
            fitBase64: bytesToBase64(bytes),
            strydCpWatts: 285,
            timeZone: "Asia/Tokyo",
          },
        ]);
        const links = play.root.all(HtmlLocator.role("link", { name: "Open run" }));
        expect(Arr.map(links, (link) => link.attrs?.["href"])).toStrictEqual([
          `/runs/${sampleRun.id}`,
          `/runs/${sampleRun.id}`,
        ]);
      }),
    );

    it.effect("reads the runs again one time after a choice of many files", () =>
      Effect.gen(function* () {
        const reads = () =>
          Arr.filter(sent(importApi, "GET"), ({ url }) => Str.endsWith("/runs")(url)).length;
        const posts = posted(importApi).length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* TestHost.settle;
        const before = reads();
        yield* play.change(HtmlLocator.label("FIT files"), {
          files: Arr.makeBy(12, (index) => new File([new Uint8Array([index])], `${index}.fit`)),
        });
        yield* TestHost.settle;
        expect(posted(importApi).length - posts).toBe(12);
        expect(reads() - before).toBe(1);
      }),
    );

    it.effect("breaks a long file name inside its cell of the results", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const name = `${Str.repeat("long-run-", 20)}.fit`;
        yield* play.change(HtmlLocator.label("FIT files"), {
          files: [new File([new Uint8Array([1])], name)],
        });
        yield* play.expect(Locator.className("rr-imp-file")).toHaveText(name);
        expect(setupStyle).toMatch(
          /\.rr-imp-results \.rr-imp-file \{[^}]*white-space: normal; overflow-wrap: anywhere;/u,
        );
      }),
    );

    it.effect("refuses a Stryd CP that is not a positive number", () =>
      Effect.gen(function* () {
        const before = posted(importApi).length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.type(HtmlLocator.label("Stryd CP (W)"), "-5");
        yield* play.change(HtmlLocator.label("FIT files"), {
          files: [new File([new Uint8Array([1])], "bad.fit")],
        });
        yield* play
          .expect(
            Locator.text(
              "Failed: The Stryd CP is not a number above 0. Correct it or leave it empty.",
            ),
          )
          .toExist();
        const posts = Arr.drop(posted(importApi), before);
        expect(posts).toStrictEqual([]);
      }),
    );

    it.effect("refuses an empty file and a file over 12 MB before it reads them", () =>
      Effect.gen(function* () {
        const before = posted(importApi).length;
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.change(HtmlLocator.label("FIT files"), {
          files: [
            new File([], "empty.fit"),
            new File([new Uint8Array(12 * 1024 * 1024 + 1)], "huge.fit"),
          ],
        });
        yield* play.expect(Locator.text("Failed: The file is empty.")).toExist();
        yield* play
          .expect(
            Locator.text("Failed: The file is larger than 12 MB. Choose the file of one run."),
          )
          .toExist();
        expect(Arr.drop(posted(importApi), before)).toStrictEqual([]);
      }),
    );
  });

  const signInApi = apiRoutes({
    ...signedOutRoutes,
    "/auth/passkey/login/options": {
      status: 200,
      body: { challengeId: "c1", options: { challenge: "AAEC", rpId: "localhost" } },
    },
  });

  layer(appTest("/signin", signInApi.layer), { buildPerTest: true })("the sign-in page", (it) => {
    it.effect(
      "shows the onboarding without the rail and without controls that need a session",
      () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play
            .expect(HtmlLocator.role("heading", { name: "Welcome to Leveret", level: 1 }))
            .toExist();
          yield* play.expect(HtmlLocator.role("navigation", { name: "Main" })).toBeAbsent();
          yield* play.expect(HtmlLocator.role("link", { name: "Leveret" })).toExist();
          yield* play.expect(HtmlLocator.role("link", { name: "Upload .fit files" })).toBeAbsent();
          yield* play
            .expect(HtmlLocator.role("link", { name: "Enter the Watch code" }))
            .toBeAbsent();
          // The cards name each step and its action, without sentences.
          expect(
            Arr.map(play.root.all(Locator.tag("p")), (text) => Locator.textOf(text)),
          ).toStrictEqual([]);
          yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toBeAbsent();
        }),
    );

    it.effect("asks the API for options and reports a browser without passkeys", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play
          .expect(HtmlLocator.role("button", { name: "Create account with passkey" }))
          .toExist();
        yield* play.click(HtmlLocator.role("button", { name: "Sign in with passkey" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("This browser has no passkey support.");
        expect(urlsOf(posted(signInApi))).toStrictEqual([
          "http://api.test/auth/passkey/login/options",
        ]);
      }),
    );
  });

  const limitedApi = apiRoutes({
    ...signedOutRoutes,
    "/auth/passkey/login/options": watchCodeRateLimited,
  });

  layer(appTest("/signin", limitedApi.layer), { buildPerTest: true })("a sign-in limit", (it) => {
    it.effect("tells the runner to try again later", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Sign in with passkey" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Too many requests. Try again later.");
      }),
    );
  });

  const registerApi = apiRoutes({
    ...signedOutRoutes,
    "/auth/passkey/register/options": {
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
  });

  layer(appTest("/signin", registerApi.layer), { buildPerTest: true })("a new account", (it) => {
    it.effect("offers the sign-in again after Back during a passkey request", () =>
      Effect.gen(function* () {
        const register = HtmlLocator.role("button", { name: "Create account with passkey" });
        const working = Locator.text("Creating account");
        vi.stubGlobal("PublicKeyCredential", class {});
        vi.stubGlobal("navigator", { credentials: { create: () => Promise.race([]) } });
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(register);
        yield* play.expect(working).toExist();
        const router = yield* Router.Router;
        yield* router.navigate(AppRoute.Watch.href());
        yield* TestHost.settle;
        yield* play.expect(register).toBeAbsent();
        yield* router.back;
        yield* TestHost.settle;
        yield* play.expect(working).toBeAbsent();
        yield* play.click(register);
        yield* play.expect(working).toExist();
      }),
    );
  });

  const signOutApi = apiRoutes({
    ...signedInRoutes,
    "/auth/session": [session, unauthorized],
    "/auth/logout": { status: 200, body: { ok: true } },
  });

  layer(appTest("/", signOutApi.layer), { buildPerTest: true })("signing out", (it) => {
    it.effect("ends the session and goes to the sign-in page", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
        yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toBeAbsent();
        expect(urlsOf(posted(signOutApi))).toStrictEqual(["http://api.test/auth/logout"]);
      }),
    );
  });

  /** After the logout, every refetch stays in flight: only the cache can answer. */
  const slowRefetchApi = apiRoutes({
    ...signedInRoutes,
    "/auth/session": [session, pending],
    "/runs": [runList, pending],
    "/auth/logout": { status: 200, body: { ok: true } },
  });

  layer(appTest("/", slowRefetchApi.layer), { buildPerTest: true })(
    "the runs after a sign-out",
    (it) => {
      it.effect("are gone at once, before the session refetch answers", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toExist();
          yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
          yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
          const router = yield* Router.Router;
          yield* router.navigate(AppRoute.Home.href());
          yield* play.expect(Locator.className("rr-home")).toExist();
          yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toBeAbsent();
          yield* router.navigate(AppRoute.Runs.href());
          yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
          yield* play.expect(Locator.text("Signed out.", { exact: false })).toExist();
          yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toBeAbsent();
          yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toBeAbsent();
        }),
      );
    },
  );

  const failedSignOutApi = apiRoutes({
    ...signedInRoutes,
    "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
    "/auth/logout": [
      { status: 502, body: { message: "Bad gateway" } },
      { status: 200, body: { ok: true } },
    ],
  });

  layer(appTest("/", failedSignOutApi.layer), { buildPerTest: true })("a failed sign-out", (it) => {
    it.effect("keeps the session and the page, and offers a retry", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Sign out failed. You are still signed in. Try again.");
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "Tempo" })).toExist();
        yield* play
          .expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" }))
          .toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Sign out" }));
        yield* play.expect(HtmlLocator.role("heading", { name: "Welcome to Leveret" })).toExist();
        expect(urlsOf(posted(failedSignOutApi))).toStrictEqual([
          "http://api.test/auth/logout",
          "http://api.test/auth/logout",
        ]);
      }),
    );
  });

  layer(appTest("/signin", signedIn.layer), { buildPerTest: true })(
    "the sign-in page with an active session",
    (it) => {
      it.effect("offers no passkey ceremony and links the runs", () =>
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
          yield* play.expect(HtmlLocator.role("link", { name: "Go to runs" })).toExist();
          yield* play
            .expect(HtmlLocator.role("button", { name: "Create account with passkey" }))
            .toBeAbsent();
          yield* play
            .expect(HtmlLocator.role("button", { name: "Sign in with passkey" }))
            .toBeAbsent();
          yield* play.expect(HtmlLocator.role("button", { name: "Sign out" })).toExist();
          const upload = play.root.get(HtmlLocator.role("link", { name: "Upload .fit files" }));
          expect(upload.attrs?.["href"]).toBe("/import");
          const pair = play.root.get(HtmlLocator.role("link", { name: "Enter the Watch code" }));
          expect(pair.attrs?.["href"]).toBe("/watch");
        }),
      );
    },
  );
});

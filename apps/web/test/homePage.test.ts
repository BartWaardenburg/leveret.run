import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  type Answer,
  apiRoutes,
  pending,
  session,
  signedInRoutes,
  signedOutRoutes,
  unauthorized,
  urlsOf,
} from "./apiFake.ts";
import { webHandler } from "./support/render.ts";

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

/** The HTML that the web Worker answers for `/`. */
const serverHtml = (api: Layer.Layer<HttpClient.HttpClient>, budget?: Duration.Input) =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api);
    const response = yield* Effect.promise(() =>
      webHandler(
        client,
        budget,
      )(new Request("http://localhost/", { headers: { cookie: "leveret_session=token-1" } })),
    );
    return yield* Effect.promise(() => response.text());
  });

const HERO = "One workout";

describe("the homepage of a visitor", () => {
  const api = apiRoutes(signedOutRoutes);

  it.effect("is complete in the HTML of the server and reads only the session", () =>
    Effect.gen(function* () {
      const answers = apiRoutes(signedOutRoutes);
      const html = yield* serverHtml(answers.layer);
      expect(html).toContain(">Leveret: Training for running with power</title>");
      expect(html).toContain('data-page="home"');
      expect(html).toContain(HERO);
      expect(Str.split(html, /<h1[ >]/u)).toHaveLength(2);
      expect(html).not.toContain('rr-banner"');
      expect(html).not.toContain('aria-label="Main"');
      expect(new Set(urlsOf(answers.requests))).toStrictEqual(
        new Set(["http://api.test/auth/session"]),
      );
    }),
  );

  layer(appTest("/", api.layer), { buildPerTest: true })((it) => {
    it.effect("has one main heading, a heading for each section and links to the sign-in", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const plan = Locator.textOf(play.root.get(Locator.className("rr-home-plan")));
        expect(plan).toContain("93.5 to 98.4");
        expect(play.root.all(HtmlLocator.role("heading", { level: 1 }))).toHaveLength(1);
        const sections = play.root.all(HtmlLocator.role("heading", { level: 2 }));
        expect(Arr.map(sections, Locator.textOf).slice(0, 3)).toStrictEqual([
          "Prepare",
          "Run",
          "Review",
        ]);
        const links = play.root.all(HtmlLocator.role("link"));
        expect(
          Arr.filter(links, (link) => link.attrs?.["href"] === AppRoute.SignIn.href()).length,
        ).toBeGreaterThanOrEqual(3);
        yield* play.expect(HtmlLocator.role("navigation", { name: "Main" })).toBeAbsent();
        yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
        yield* play.expect(Locator.text("Signed out.", { exact: false })).toBeAbsent();
      }),
    );
  });

  layer(appTest("/", apiRoutes(signedInRoutes).layer), { buildPerTest: true })((it) => {
    it.effect("gives way to the runs of a signed-in runner", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
        yield* play.expect(Locator.className("rr-home")).toBeAbsent();
      }),
    );
  });

  /** The answers of a session check that takes longer than the server render waits. */
  const LATE_CHECKS: ReadonlyArray<readonly [string, Answer]> = [
    ["a visitor", { ...unauthorized, delay: 650 }],
    ["a runner", { ...session, delay: 650 }],
  ];

  it.effect.each(LATE_CHECKS)(
    "leaves the server render without a page while the check of %s runs",
    ([, answer]) =>
      Effect.gen(function* () {
        const late = apiRoutes({ ...signedInRoutes, "/auth/session": answer });
        const html = yield* serverHtml(late.layer, "50 millis");
        expect(html).toContain('data-page="loading"');
        expect(html).toContain('aria-busy="true"');
        expect(html).toContain(">Leveret</title>");
        expect(html).not.toContain('aria-label="Main"');
        expect(html).not.toContain(">Runs</h1>");
        expect(html).not.toContain(HERO);
      }),
  );

  const checking = apiRoutes({ ...signedInRoutes, "/auth/session": pending });
  layer(appTest("/", checking.layer), { buildPerTest: true })((it) => {
    it.effect("shows neither the homepage nor the runs while the session check runs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.text("Loading")).toExist();
        yield* play.expect(Locator.className("rr-home")).toBeAbsent();
        yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toBeAbsent();
        yield* play.expect(HtmlLocator.role("navigation", { name: "Main" })).toBeAbsent();
        yield* play.expect(HtmlLocator.role("link", { name: "Sign in" })).toBeAbsent();
      }),
    );
  });

  const ended = apiRoutes({ ...signedInRoutes, "/runs": unauthorized });
  layer(appTest("/", ended.layer), { buildPerTest: true })((it) => {
    it.effect("does not replace the page of a runner whose session ended", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.className("rr-home")).toBeAbsent();
      }),
    );
  });
});

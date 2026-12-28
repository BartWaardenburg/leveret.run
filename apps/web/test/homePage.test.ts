import { describe, expect, it, layer } from "@effect/vitest";
import * as Arr from "effect/Array";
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
  apiRoutes,
  pending,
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
const serverHtml = (api: Layer.Layer<HttpClient.HttpClient>) =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api);
    const response = yield* Effect.promise(() =>
      webHandler(client)(
        new Request("http://localhost/", { headers: { cookie: "leveret_session=token-1" } }),
      ),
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

  const checking = apiRoutes({ ...signedInRoutes, "/auth/session": pending });
  layer(appTest("/", checking.layer), { buildPerTest: true })((it) => {
    it.effect("does not show while the session check runs", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(Locator.className("rr-home")).toBeAbsent();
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

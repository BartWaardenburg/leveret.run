import { layer } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { buildZip } from "../../../packages/ingest/test/stravaFixtures.ts";
import { App } from "../src/app/App.ts";
import { FocusProbe } from "../src/app/focus.ts";
import { AppRoute } from "../src/app/routes.ts";
import {
  apiRoutes,
  posted,
  prepareRoutes,
  sampleRoute,
  sampleRun,
  sampleSettings,
  sampleShoe,
  signedInRoutes,
} from "./apiFake.ts";

/** Reads the focus of the test host, which has no document. */
const testProbe = Layer.effect(
  FocusProbe,
  Effect.map(TestHtmlHost.TestHtmlHost, (host) =>
    Effect.sync(() => host.activeElement() === undefined),
  ),
);

const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api, testProbe).pipe(
    Layer.provideMerge(TestHtmlHost.layer()),
    Layer.provideMerge(TestHost.layer()),
  );

/** An export of 12 runs, which the browser sends in two requests. */
const runsExport = buildZip(
  Arr.makeBy(12, (index) => ({
    path: `activities/${index}.gpx`,
    bytes: new TextEncoder().encode(`<gpx>${index}</gpx>`),
    deflate: true,
  })),
);

/** Each write takes one second. */
const slow = (body: unknown) => ({ status: 200, delay: 1000, body });

const api = apiRoutes({
  ...signedInRoutes,
  ...prepareRoutes,
  "/routes": {
    status: 200,
    body: {
      version: 1,
      routes: [sampleRoute, { ...sampleRoute, id: "route_dike", name: "Dike loop" }],
    },
  },
  "/shoes": { status: 200, body: { version: 1, shoes: [sampleShoe] } },
  "/settings": { status: 200, body: { version: 1, settings: sampleSettings } },
  "DELETE /routes/route_river": slow({
    version: 1,
    deletedRouteId: "route_river",
    changeSeq: 9,
  }),
  "/imports/strava": slow({ version: 1, imported: 10, skipped: 0, failed: 0, results: [] }),
  "POST /shoes": slow({ version: 1, shoe: sampleShoe }),
  [`PATCH /runs/${sampleRun.id}`]: slow({ version: 1, run: sampleRun }),
});

const button = (name: string) => HtmlLocator.role("button", { name });
const RAIL_LINK = HtmlLocator.role("link", { name: "Fitness" });

layer(appTest("/prepare", api.layer), { buildPerTest: true })("a slow route delete", (it) => {
  it.effect("leaves the focus on the link that the runner went to", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(button("Delete River loop"));
      yield* play.click(button("Delete route"));
      yield* play.focus(RAIL_LINK);
      yield* TestClock.adjust("1 second");
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Route deleted.");
      yield* play.expect(RAIL_LINK).toBeFocused();
    }),
  );

  it.effect("keeps the question about another route open", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(button("Delete River loop"));
      yield* play.click(button("Delete route"));
      yield* play.click(button("Delete Dike loop"));
      yield* TestClock.adjust("1 second");
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Route deleted.");
      yield* play.expect(HtmlLocator.role("group", { name: "Delete Dike loop" })).toExist();
      yield* play.expect(button("Keep")).toBeFocused();
    }),
  );
});

layer(appTest("/settings", api.layer), { buildPerTest: true })("a slow shoe save", (it) => {
  it.effect("leaves the focus on the link that the runner went to", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
      yield* play.click(HtmlLocator.role("tab", { name: "Shoes" }));
      yield* play.click(button("Add shoe"));
      yield* play.type(HtmlLocator.label("Brand"), "Heath");
      yield* play.type(HtmlLocator.label("Model"), "Trail 2");
      yield* play.click(
        Locator.inside(HtmlLocator.role("form", { name: "Add shoe" }), button("Add shoe")),
      );
      yield* play.focus(RAIL_LINK);
      yield* TestClock.adjust("1 second");
      yield* play.expect(button("Add shoe")).toExist();
      yield* play.expect(RAIL_LINK).toBeFocused();
    }),
  );
});

layer(appTest(`/runs/${sampleRun.id}`, api.layer), { buildPerTest: true })(
  "a slow save of a run",
  (it) => {
    it.effect("leaves the focus on the link that the runner went to", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(button("Edit run"));
        yield* play.type(HtmlLocator.label("Title"), "Hill reps");
        yield* play.click(button("Save changes"));
        yield* play.focus(RAIL_LINK);
        yield* TestClock.adjust("1 second");
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Run saved.");
        yield* play.expect(RAIL_LINK).toBeFocused();
      }),
    );
  },
);

layer(appTest("/import", api.layer), { buildPerTest: true })("a cancelled import", (it) => {
  /** Starts an import, cancels it while its first request runs, and gives the place where the runner waits. */
  const cancelled = Effect.gen(function* () {
    const bytes = yield* runsExport;
    const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
    const before = posted(api).length;
    /** Waits in real time, because the import reads the file through Blob streams. */
    const waitFor = (isDone: () => boolean) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 200 && !isDone(); attempt += 1) {
          yield* TestClock.withLive(Effect.sleep("10 millis"));
          yield* TestHost.settle;
        }
      });
    yield* play.change(HtmlLocator.label("Strava export"), {
      files: [new File([new Uint8Array(bytes)], "small.zip")],
    });
    yield* waitFor(() => posted(api).length > before);
    yield* play.click(button("Cancel"));
    const result = Locator.text("Cancelled at 10 of 12");
    const answered = Effect.andThen(
      TestClock.adjust("1 second"),
      waitFor(() => play.root.all(result).length > 0),
    );
    return { play, result, answered };
  });

  it.effect("moves the focus from the Cancel button to the result", () =>
    Effect.gen(function* () {
      const { play, result, answered } = yield* cancelled;
      yield* answered;
      yield* play.expect(result).toBeFocused();
    }),
  );

  it.effect("leaves the focus in the field where the runner types", () =>
    Effect.gen(function* () {
      const { play, result, answered } = yield* cancelled;
      const cp = HtmlLocator.label("Stryd CP (W)");
      yield* play.focus(cp);
      yield* play.type(cp, "28");
      yield* answered;
      yield* play.expect(result).toExist();
      yield* play.expect(cp).toBeFocused();
    }),
  );
});

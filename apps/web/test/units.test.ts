import { describe, expect, it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpEffect from "effect/http/HttpEffect";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { AppRoute } from "../src/app/routes.ts";
import { distanceText, paceNumber, shortDistance } from "../src/app/units.ts";
import { handleWebRequest } from "../src/app/webRoutes.ts";
import {
  apiRoutes,
  bodiesOf,
  gpsDetail,
  gpsRun,
  posted,
  prepareRoutes,
  sampleRun,
  sampleSettings,
  sampleShoe,
  workoutRoutes,
  workoutRun,
} from "./apiFake.ts";

/** The answers of the API for a runner who chose miles. */
const mileRoutes = {
  ...prepareRoutes,
  ...workoutRoutes,
  "/settings": {
    status: 200,
    body: { version: 1, settings: { ...sampleSettings, distanceUnit: "mi" } },
  },
  [`/runs/${gpsRun.id}`]: { status: 200, body: gpsDetail },
};

/** The visible text and the attributes of a server render, without its scripts and styles. */
const markupOf = (path: string) =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(
      Effect.service(HttpClient.HttpClient),
      apiRoutes(mileRoutes).layer,
    );
    const handler = HttpEffect.toWebHandler(handleWebRequest(client));
    const response = yield* Effect.promise(() =>
      handler(
        new Request(`http://localhost${path}`, { headers: { cookie: "leveret_session=token-1" } }),
      ),
    );
    const body = yield* Effect.promise(() => response.text());
    const page = Str.replace(/<(script|style)\b[\s\S]*?<\/\1>/gu, "")(body);
    return Str.replace(/<!--[\s\S]*?-->/gu, "")(page);
  });

/** The tags of a page as spaces, so a number and its unit read as one text. */
const textOf = (markup: string): string =>
  Str.replace(/\s+/gu, " ")(Str.replace(/<[^>]*>/gu, " ")(markup));

describe("the unit of a distance", () => {
  it("shows a distance and a pace in kilometres or miles", () => {
    expect(distanceText(10_000, "km")).toBe("10.00 km");
    expect(distanceText(10_000, "mi")).toBe("6.21 mi");
    expect(distanceText(null, "mi")).toBe("- mi");
    expect(shortDistance(5000, "km")).toBe("5");
    expect(shortDistance(5000, "mi")).toBe("3.1");
    expect(paceNumber(300, "km")).toBe("5:00");
    expect(paceNumber(300, "mi")).toBe("8:03");
    expect(paceNumber(null, "mi")).toBe("-");
  });
});

describe("the pages of a runner who chose miles", () => {
  it.effect.each<readonly [string, ReadonlyArray<string>]>([
    ["/runs", ["Mi", "Pace /mi"]],
    [`/runs/${sampleRun.id}`, ["/mi avg", "PACE /MI"]],
    [`/runs/${workoutRun.id}`, ["Pace /mi", "/mi avg", "PACE /MI"]],
    [`/runs/${gpsRun.id}`, ["0.62 mi", "/mi avg", "MI"]],
    ["/prepare", ["Distance", "mi", "Mapped"]],
    ["/prepare/routes/new", ["Mi pin"]],
  ])("renders %s without a kilometre", ([path, texts]) =>
    Effect.gen(function* () {
      const markup = yield* markupOf(path);
      const text = textOf(markup);
      for (const expected of texts) {
        expect(text).toContain(expected);
      }
      expect(text).not.toMatch(/\bkm\b/iu);
      expect(markup).not.toMatch(/aria-label="[^"]*\bkm\b/iu);
    }),
  );

  it.effect("keeps the race names of the plan and shows its splits and paces in miles", () =>
    Effect.gen(function* () {
      const text = textOf(yield* markupOf("/plan"));
      expect(text).toContain("Est. pace /mi");
      expect(text).toMatch(/0 to 3\.1 mi/u);
      expect(text).toMatch(/mi to Finish/u);
      expect(text).toContain("Half marathon");
      expect(text).not.toMatch(/\bkm\b/iu);
    }),
  );

  it.effect("shows the shoe limits of the settings in miles", () =>
    Effect.gen(function* () {
      const markup = yield* markupOf("/settings");
      const text = textOf(markup);
      expect(text).toContain("Limit mi");
      expect(text).toContain("Left mi");
      expect(markup).toContain(`of ${Math.round((sampleShoe.limitKm ?? 0) / 1.609344)} mi"`);
    }),
  );
});

/** What the entry module provides: the Router at `url` and the API client. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Router.memory({ routes: AppRoute, url }), AtomRegistry.layer, api).pipe(
    Layer.provideMerge(TestHost.layer()),
  );

describe("the stretches of a runner who chose miles", () => {
  layer(appTest("/prepare", apiRoutes(mileRoutes).layer))("/prepare", (it) => {
    it.effect("show their distances and paces in miles", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
        yield* play.expect(HtmlLocator.role("columnheader", { name: "Pace /mi" })).toExist();
        const text = Locator.textOf(play.root.get(HtmlLocator.role("main")));
        expect(text).toContain(" mi, +");
        expect(text).not.toMatch(/\bkm\b/iu);
      }),
    );
  });
});

describe("a new shoe of a runner who chose miles", () => {
  const api = apiRoutes({
    ...mileRoutes,
    "POST /shoes": { status: 200, body: { version: 1, shoe: sampleShoe } },
  });

  layer(appTest("/settings", api.layer))("/settings", (it) => {
    it.effect("takes the distances in miles and stores them in kilometres", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("button", { name: "Add shoe" }));
        yield* play.type(HtmlLocator.label("Brand"), "Hoka");
        yield* play.type(HtmlLocator.label("Model"), "Mach 6");
        yield* play.expect(HtmlLocator.label("Retirement limit")).toHaveValue("400");
        yield* play.type(HtmlLocator.label("Starting mi"), "100");
        const form = HtmlLocator.role("form", { name: "Add shoe" });
        yield* play.click(Locator.inside(form, HtmlLocator.role("button", { name: "Add shoe" })));
        const [body] = yield* bodiesOf(posted(api));
        expect(body).toMatchObject({ startingKm: 160.934, limitKm: 643.738 });
      }),
    );
  });
});

/** The charts on each screen: 11 px text and a start at the newest day. */
import { describe, expect, it, layer } from "@effect/vitest";
import { reedRhythmStyle } from "@leveret/ui/styles";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { DeviceTimeZone } from "../src/app/days.ts";
import { mapCanvasStyle } from "../src/app/map/mapCss.ts";
import { fitnessStyle } from "../src/app/pages/fitness/styles.ts";
import { builderStyle } from "../src/app/pages/prepare/builderStyle.ts";
import { reviewStyle } from "../src/app/pages/review/reviewStyle.ts";
import { AppRoute } from "../src/app/routes.ts";
import { screenText } from "../src/app/screenText.ts";
import { apiRoutes, prepareRoutes } from "./apiFake.ts";

const fitnessPage = Layer.mergeAll(
  Router.memory({ routes: AppRoute, url: "/fitness" }),
  AtomRegistry.layer,
  apiRoutes(prepareRoutes).layer,
  Layer.succeed(DeviceTimeZone, "UTC"),
).pipe(Layer.provideMerge(TestHost.layer()));

/** The rules of a sheet that hold at each width of the screen. */
const atEachWidth = (sheet: string): string =>
  Arr.headNonEmpty(Str.split("@media (max-width")(sheet));

describe("the training load chart", () => {
  layer(fitnessPage)("/fitness", (it) => {
    it.effect("opens at the newest day, with an axis that stays in view", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-10-20T09:00:00Z"));
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        const scroll = HtmlLocator.role("region", { name: "Training load chart" });
        yield* play.expect(scroll).toHaveAttribute("data-open", "newest");
        yield* play
          .expect(Locator.inside(scroll, Locator.className("rr-fit-chart-axis")))
          .toHaveText(/LOAD.*FORM/u);
      }),
    );
  });

  it("starts at the right end of its scroll box", () => {
    expect(reedRhythmStyle).toContain('[data-open="newest"] { direction: rtl; }');
    expect(reedRhythmStyle).toContain('[data-open="newest"] > * { direction: ltr; }');
  });
});

describe("the efficiency chart of a stretch", () => {
  const preparePage = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: "/prepare" }),
    AtomRegistry.layer,
    apiRoutes(prepareRoutes).layer,
    Layer.succeed(DeviceTimeZone, "UTC"),
  ).pipe(Layer.provideMerge(TestHost.layer()));

  layer(preparePage)("/prepare", (it) => {
    it.effect("has a value axis that stays in view", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
        const scroll = HtmlLocator.role("region", { name: "Efficiency chart" });
        const axis = Locator.inside(scroll, Locator.className("rr-prep-eff-axis"));
        yield* play.expect(axis).toHaveText(/^\d\.\d\d/u);
        expect(reedRhythmStyle).toMatch(/\.rr-prep-eff-axis \{ position: sticky; left: 0;/u);
      }),
    );
  });
});

describe("the text of the load chart and of the streams", () => {
  it("is 11 px at each width, also when the chart is smaller or larger than its drawing", () => {
    const size = screenText(1296);
    expect(size).toBe("calc(11px * tan(atan2(1296px, 100cqi)))");
    expect(atEachWidth(fitnessStyle)).toContain(`.rr-fit-chart-frame text { font-size: ${size}; }`);
    expect(atEachWidth(reviewStyle)).toContain(`.rr-rv-streams-body text { font-size: ${size}; }`);
  });

  it("leaves out the labels that do not fit in a narrow chart", () => {
    expect(fitnessStyle).toContain(".rr-fit-chart-frame text[data-tight] { display: none; }");
    expect(reviewStyle).toContain(".rr-rv-streams-body text[data-tight] { display: none; }");
  });
});

describe("the text of the other charts and of the maps", () => {
  it("does not grow with a chart that is wider than its drawing", () => {
    expect(atEachWidth(fitnessStyle)).toContain(
      ".rr-fit-pd-chart text { font-size: calc(11px * tan(atan2(404px, 100cqi))); }",
    );
    // The elevation drawing stops at 360 px while its container goes on.
    expect(atEachWidth(reviewStyle)).toContain(
      ".rr-rv-elevation text { font-size: calc(11px * tan(atan2(360px, min(100cqi, 360px)))); }",
    );
    // The efficiency chart does not get smaller than its drawing: it scrolls.
    expect(reedRhythmStyle).toContain("calc(11px * tan(atan2(880px, max(100cqi, 880px))))");
    expect(reedRhythmStyle).toContain("calc(11px * tan(atan2(426px, max(100cqi, 426px))))");
  });

  it("is 11 px or more in the legends of the route builder and of the power history", () => {
    expect(builderStyle).toMatch(/\.rr-builder-grade-legend span \{[^}]*font: 500 11px/u);
    expect(builderStyle).toMatch(/\.rr-builder-bands \{[^}]*font: 500 11px/u);
    expect(fitnessStyle).toContain(".rr-fit-legend .rr-micro, .rr-fit-type { font-size: 11px; }");
    expect(fitnessStyle).toMatch(/\.rr-fit-legend-type \{[^}]*font-size: 11px;/u);
  });

  it("is 11 px or more at each width of the screen", () => {
    for (const [sheet, selector] of [
      [fitnessStyle, ".rr-fit-pd-chart text"],
      [reviewStyle, ".rr-rv-gauge text"],
      [reviewStyle, ".rr-rv-route-map text"],
      [reviewStyle, ".rr-rv-elevation text"],
    ] as const) {
      expect(atEachWidth(sheet)).toMatch(
        new RegExp(`\\${selector} \\{ font-size: (calc\\()?11px`, "u"),
      );
    }
    for (const [sheet, selector] of [
      [reedRhythmStyle, ".rr-prep-time"],
      [reedRhythmStyle, ".rr-prep-balance-y"],
      [reedRhythmStyle, ".rr-plan-range-tick small"],
      [builderStyle, ".rr-builder-plot"],
      [mapCanvasStyle, ".rr-map-scale"],
      [mapCanvasStyle, ".rr-map-attribution"],
      [mapCanvasStyle, '.rr-map-mark[data-kind="distance"]'],
    ] as const) {
      const [, rule = ""] = Str.split(`\n${selector} {`)(sheet);
      expect([selector, Str.split("}")(rule)[0]]).toStrictEqual([
        selector,
        expect.stringMatching(/font(-size)?: ([0-9]+ )?11px/u),
      ]);
    }
  });
});

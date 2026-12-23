/** The charts on a small screen: 11 px text and a start at the newest day. */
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
import { fitnessStyle } from "../src/app/pages/fitness/styles.ts";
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

describe("the text of the load chart and of the streams", () => {
  /** The rules of a sheet that hold at each width of the screen. */
  const atEachWidth = (sheet: string): string =>
    Arr.headNonEmpty(Str.split("@media (max-width")(sheet));

  it("is 11 px at each width, also when the chart is smaller than its drawing", () => {
    const size = screenText(1296);
    expect(size).toBe("calc(11px * max(1, tan(atan2(1296px, 100cqi))))");
    expect(atEachWidth(fitnessStyle)).toContain(`.rr-fit-chart-frame text { font-size: ${size}; }`);
    expect(atEachWidth(reviewStyle)).toContain(`.rr-rv-streams-body text { font-size: ${size}; }`);
  });

  it("leaves out the labels that do not fit in a narrow chart", () => {
    expect(fitnessStyle).toContain(".rr-fit-chart-frame text[data-tight] { display: none; }");
    expect(reviewStyle).toContain(".rr-rv-streams-body text[data-tight] { display: none; }");
  });
});

describe("the chart text on a phone", () => {
  it("is 11 px or more in each drawing of the fitness page and the review", () => {
    for (const [sheet, selector] of [
      [fitnessStyle, ".rr-fit-chart-frame text"],
      [fitnessStyle, ".rr-fit-pd-chart text"],
      [reviewStyle, ".rr-rv-streams-body text"],
      [reviewStyle, ".rr-rv-gauge text"],
      [reviewStyle, ".rr-rv-route-map text"],
      [reviewStyle, ".rr-rv-elevation text"],
    ] as const) {
      expect(sheet).toMatch(new RegExp(`\\${selector} \\{ font-size: (calc\\()?11px`, "u"));
    }
  });
});

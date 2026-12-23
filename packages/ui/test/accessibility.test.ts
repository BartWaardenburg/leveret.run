import { describe, expect, it, layer } from "@effect/vitest";
import { elevations, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { RunSignatureView } from "../src/components/RunSignatureView.ts";
import { TimeSeriesChartView } from "../src/components/TimeSeriesChartView.ts";
import { reedRhythmStyle } from "../src/styles.ts";

/** The relative luminance of a `#RRGGBB` colour (WCAG 2.2). */
const luminance = (hex: string): number => {
  const channel = (offset: number): number => {
    const value = Number.parseInt(Str.slice(offset, offset + 2)(hex), 16) / 255;
    return value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

const contrast = (a: string, b: string): number => {
  const [light = 0, dark = 0] = Arr.map(luminance(a) > luminance(b) ? [a, b] : [b, a], luminance);
  return (light + 0.05) / (dark + 0.05);
};

/** The declarations of each rule of the style sheet whose selector is `selector`. */
const rulesOf = (selector: string): string =>
  Arr.join(
    Arr.filter(Str.split(reedRhythmStyle, "\n"), (line) =>
      Str.startsWith(`${selector} {`)(Str.trim(line)),
    ),
    "\n",
  );

describe("the edge of a field (WCAG 2.2 AA, 1.4.11)", () => {
  it("has 3:1 on the grounds that hold a field", () => {
    const edge = /0 0 0 1px (#[0-9A-F]{6})$/u.exec(
      Option.getOrElse(Rec.get(elevations, "field"), () => ""),
    )?.[1];
    expect(edge).toBeDefined();
    for (const ground of [palette.surface, palette.ground, palette.paper]) {
      expect(contrast(edge ?? "", ground)).toBeGreaterThanOrEqual(3);
    }
  });

  it("is on each kind of field", () => {
    for (const field of [
      ".rr-input",
      ".rr-select",
      ".rr-select-field",
      ".rr-search",
      ".rr-code-input",
      ".rr-prep-field",
    ]) {
      expect(rulesOf(field), field).toContain("box-shadow: var(--shadow-field)");
    }
  });
});

describe("the focus (WCAG 2.2 AA, 2.4.7 and 2.4.11)", () => {
  it("stays clear of the sticky bars", () => {
    expect(rulesOf("html")).toMatch(/scroll-padding-top: \d+px/u);
  });

  it("has an outline in forced colours, which remove each shadow", () => {
    expect(reedRhythmStyle).toMatch(
      /@media \(forced-colors: active\) \{\s*:focus-visible \{ outline: 2px solid Highlight !important;/u,
    );
  });
});

const STRETCH_LIST_PADDING = 12;

it("fits the values of a stretch in a page of 320 px (WCAG 2.2 AA, 1.4.10)", () => {
  const narrow =
    /@media \(max-width: 400px\) \{[^@]*\.rr-prep-stretch-values \{ grid-template-columns: ([^;]+);/u.exec(
      reedRhythmStyle,
    )?.[1];
  const widths = Arr.map(Arr.fromIterable(Str.matchAll(/(\d+)px/gu)(narrow ?? "")), ([, width]) =>
    Number(width),
  );
  expect(widths).toHaveLength(5);
  expect(Arr.reduce(widths, 0, (sum, width) => sum + width)).toBeLessThanOrEqual(
    320 - 2 * 16 - 2 * STRETCH_LIST_PADDING,
  );
});

const key = (name: string, shift = false) => ({
  key: name,
  shift,
  mod: false,
  alt: false,
  repeat: false,
});

layer(TestHost.layer(), { buildPerTest: true })("the charts", (it) => {
  const props = {
    title: "Samples",
    lanes: [
      { kind: "power", values: [200, 210, null, 230] },
      { kind: "heartRate", values: [120, 121, 122, 123] },
      { kind: "pace", values: [300, 299, 298, 297] },
    ],
    steps: [{ name: "Rep 1", startSeconds: 0, endSeconds: 3 }],
  } as const;
  const chart = HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" });

  it.effect("tell the values at the time that the keys choose", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, props);
      yield* play.expect(chart).toHaveAttribute("aria-valuemin", "0");
      yield* play.expect(chart).toHaveAttribute("aria-valuemax", "3");
      yield* play.expect(chart).toHaveAttribute("aria-valuetext", "No time chosen");
      yield* play.focus(chart);
      yield* play.fire(chart, "keydown", key("End"));
      yield* play.expect(chart).toHaveAttribute("aria-valuenow", "3");
      yield* play
        .expect(chart)
        .toHaveAttribute(
          "aria-valuetext",
          "0:03, Rep 1, Power 230 W, Heart rate 123 bpm, Pace 4:57 /km",
        );
      yield* play.fire(chart, "keydown", key("ArrowLeft"));
      yield* play
        .expect(chart)
        .toHaveAttribute(
          "aria-valuetext",
          "0:02, Rep 1, Power no data, Heart rate 122 bpm, Pace 4:58 /km",
        );
    }),
  );

  it.effect("tell the selected range", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        ...props,
        selection: { startSeconds: 1, endSeconds: 3 },
      });
      yield* play
        .expect(chart)
        .toHaveAttribute("aria-valuetext", "No time chosen, selected 0:01 to 0:03");
    }),
  );

  it.effect("have a table of their values, and no live region that follows the pointer", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, props);
      const table = HtmlLocator.role("table", { name: "Samples" });
      yield* play.expect(table).toExist();
      const texts = (locator: Locator.Locator) =>
        Arr.map(play.root.all(Locator.inside(table, locator)), (node) => Locator.textOf(node));
      expect(texts(Locator.attr("scope", "col"))).toStrictEqual([
        "Time",
        "Power W",
        "Heart rate bpm",
        "Pace /km",
      ]);
      expect(texts(Locator.attr("scope", "row"))[0]).toBe("0:00");
      expect(Arr.take(texts(Locator.tag("td")), 3)).toStrictEqual(["200", "120", "5:00"]);
      expect(play.root.all(Locator.attr("aria-live"))).toStrictEqual([]);
    }),
  );

  it.effect("name a run signature by its facts", () =>
    Effect.gen(function* () {
      const label = "Signature: pace 5:00 to 5:35 per km, heart rate 140 to 149 bpm";
      const play = yield* HtmlPlay.make(RunSignatureView, { pace: [1], heartRate: [1], label });
      yield* play.expect(HtmlLocator.role("img", { name: label })).toExist();
    }),
  );
});

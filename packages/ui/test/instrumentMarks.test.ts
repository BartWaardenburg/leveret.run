import { describe, expect, it, layer } from "@effect/vitest";
import { palette } from "@leveret/tokens/tokens";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { breakdownBar, rangeBar, shoeGlyph } from "../src/components/InstrumentMarks.ts";
import { breakdownSegments, UNKNOWN_LABEL } from "../src/geometry/breakdown.ts";
import { rangeBarGeometry } from "../src/geometry/rangeBar.ts";

describe("breakdownSegments", () => {
  it("orders the shares largest first and leaves an unknown remainder", () => {
    expect(
      breakdownSegments([
        { label: "Gravel", pct: 30 },
        { label: "Asphalt", pct: 62 },
      ]),
    ).toStrictEqual([
      { label: "Asphalt", x: 0, width: 62, rank: 0 },
      { label: "Gravel", x: 62, width: 30, rank: 1 },
      { label: UNKNOWN_LABEL, x: 92, width: 8, rank: -1 },
    ]);
  });

  it("scales a total above 100 % down, so the bar never overflows", () => {
    const segments = breakdownSegments([
      { label: "Path", pct: 80 },
      { label: "Road", pct: 40 },
    ]);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.width).toBeCloseTo(66.67, 2);
    expect(segments[1]?.x).toBeCloseTo(66.67, 2);
    expect((segments[0]?.width ?? 0) + (segments[1]?.width ?? 0)).toBeCloseTo(100, 1);
  });

  it("drops shares that are zero, negative or not finite, and keeps ties in input order", () => {
    expect(
      breakdownSegments([
        { label: "A", pct: 50 },
        { label: "Bad", pct: Number.NaN },
        { label: "Neg", pct: -5 },
        { label: "B", pct: 50 },
      ]),
    ).toStrictEqual([
      { label: "A", x: 0, width: 50, rank: 0 },
      { label: "B", x: 50, width: 50, rank: 1 },
    ]);
    expect(breakdownSegments([])).toStrictEqual([
      { label: UNKNOWN_LABEL, x: 0, width: 100, rank: -1 },
    ]);
  });
});

describe("rangeBarGeometry", () => {
  it("places the band and the goal on the scale and swaps a reversed range", () => {
    expect(rangeBarGeometry({ min: 0, max: 100, low: 40, high: 20, goal: 30 }, 200)).toStrictEqual({
      bandX: 40,
      bandWidth: 40,
      goalX: 60,
      goalInRange: true,
    });
  });

  it("puts a goal outside the scale on the nearest end and marks it out of range", () => {
    expect(rangeBarGeometry({ min: 0, max: 100, low: 20, high: 40, goal: 150 }, 200)).toStrictEqual(
      { bandX: 40, bandWidth: 40, goalX: 200, goalInRange: false },
    );
    expect(
      rangeBarGeometry({ min: 0, max: 100, low: 20, high: 40, goal: null }, 200).goalX,
    ).toBeNull();
  });

  it("puts everything at the start of a scale without length", () => {
    expect(rangeBarGeometry({ min: 5, max: 5, low: 5, high: 5, goal: 5 }, 200)).toStrictEqual({
      bandX: 0,
      bandWidth: 0,
      goalX: 0,
      goalInRange: true,
    });
  });
});

/** A page with the three marks, as the prepare, plan and settings pages use them. */
const MarksPage = Html.component({
  name: "MarksPage",
  props: Schema.Struct({ empty: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div(
      breakdownBar(
        h,
        "Surface",
        h.props.empty
          ? []
          : [
              { label: "Asphalt", pct: 62 },
              { label: "Gravel", pct: 30 },
            ],
      ),
      rangeBar(h, { min: 0, max: 100, low: 20, high: 40, goal: 30 }, "Predicted 20 to 40"),
      shoeGlyph(h, true),
    ),
});

layer(TestHost.layer(), { buildPerTest: true })("the instrument marks", (it) => {
  it.effect("names the breakdown bar with every share and shows a legend", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MarksPage, { empty: false });
      yield* play
        .expect(HtmlLocator.role("img", { name: "Surface: Asphalt 62%, Gravel 30%, Unknown 8%" }))
        .toExist();
      yield* play.expect(Locator.text("Gravel 30%")).toExist();
    }),
  );

  it.effect("shows No data for a breakdown without shares", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MarksPage, { empty: true });
      yield* play.expect(HtmlLocator.role("img", { name: "Surface: no data" })).toExist();
      yield* play.expect(Locator.text("No data")).toExist();
    }),
  );

  it.effect("draws the range band in olive and the goal needle in ink", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MarksPage, { empty: false });
      const bar = play.root.get(HtmlLocator.role("img", { name: "Predicted 20 to 40" }));
      expect(bar.attrs?.["data-goal-in-range"]).toBe("true");
      const band = Locator.get(bar, Locator.attr("data-band"));
      expect(band.attrs?.["fill"]).toBe(palette.olive);
      expect(band.attrs?.["x"]).toBe("64");
      const goal = Locator.get(bar, Locator.attr("data-goal"));
      expect(goal.attrs?.["stroke"]).toBe(palette.ink);
      expect(goal.attrs?.["x1"]).toBe("96");
    }),
  );
});

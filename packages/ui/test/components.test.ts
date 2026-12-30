import { assert, describe, expect, it, layer } from "@effect/vitest";
import { palette, stepKindColors } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Html, HtmlServer } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { AppShell } from "../src/components/AppShell.ts";
import { MetricStatView, MISSING_VALUE } from "../src/components/MetricStatView.ts";
import { RunSignatureView } from "../src/components/RunSignatureView.ts";
import { ChartEvents, type ChartRange } from "../src/components/chartDrag.ts";
import {
  chartLayout,
  slotRange,
  TimeSeriesChartView,
} from "../src/components/TimeSeriesChartView.ts";
import { blockLines, WorkoutStripView } from "../src/components/WorkoutStripView.ts";
import { slotAfterKey } from "../src/geometry/slotKeys.ts";
import { reedRhythmStyle } from "../src/styles.ts";

/** The attribute values of every element under a node, flattened. */
const attributeValues = (node: Locator.Node): ReadonlyArray<string> => [
  ...Arr.filter(Rec.values(node.attrs ?? {}), (value) => value !== undefined),
  ...Arr.flatMap(node.children ?? [], attributeValues),
];

const attr = (node: Locator.Node | undefined, name: string): string | undefined =>
  node?.attrs?.[name];

/** A page that fills the content slot of the shell, as an application page does. */
const ShellPage = Html.component({
  name: "ShellPage",
  props: Schema.Struct({ current: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    AppShell(h, {
      props: {
        current: h.props.current,
        links: [
          { href: "/runs", label: "Runs", icon: "runs" },
          { href: "/workouts", label: "Workouts", icon: "fitness" },
          { href: "/routes", label: "Routes", icon: "routes" },
        ],
        footLinks: [{ href: "/settings", label: "Settings", icon: "watch" }],
      },
      slots: { content: h.h1("Runs") },
    }),
});

layer(TestHost.layer(), { buildPerTest: true })("the Effect UI views on the test host", (it) => {
  it.effect("AppShell shows the mark, the icon rail links and the page content", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ShellPage, { current: "/workouts" });
      yield* play.expect(HtmlLocator.role("heading", { name: "Runs" })).toExist();
      yield* play.expect(HtmlLocator.role("link", { name: "Leveret" })).toExist();
      const nav = play.root.get(HtmlLocator.role("navigation", { name: "Main" }));
      const links = Locator.all(nav, Locator.tag("a"));
      expect(Arr.map(links, (link) => Locator.textOf(link))).toStrictEqual([
        "Runs",
        "Workouts",
        "Routes",
      ]);
      expect(Arr.map(links, (link) => attr(link, "aria-current"))).toStrictEqual([
        undefined,
        "page",
        undefined,
      ]);
      expect(play.root.all(Locator.tag("main"))).toHaveLength(1);
      expect(
        Arr.map(play.root.all(Locator.attr("data-icon")), (node) => attr(node, "data-icon")),
      ).toStrictEqual(["runs", "fitness", "routes", "watch"]);
      expect(
        Arr.map(links, (link) =>
          Locator.textOf(Locator.get(link, Locator.className("rr-rail-tip"))),
        ),
      ).toStrictEqual(["Runs", "Workouts", "Routes"]);
      const brand = play.root.get(HtmlLocator.role("link", { name: "Leveret" }));
      expect(attr(Locator.get(brand, Locator.tag("svg")), "data-mark")).toBe("small");
    }),
  );

  it.effect("AppShell starts with a link that moves the focus to the content", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ShellPage, { current: "/runs" });
      const skip = HtmlLocator.role("link", { name: "Skip to content" });
      const [first] = play.root.all(Locator.tag("a"));
      expect(attr(first, "href")).toBe("#content");
      yield* play.click(skip);
      yield* play.expect(Locator.tag("main")).toBeFocused();
    }),
  );

  it.effect("WorkoutStripView names a wide block and leaves a narrow block plain", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkoutStripView, {
        steps: [
          { kind: "warmUp", seconds: 900, label: "Warm-up", detail: "268 W" },
          { kind: "recovery", seconds: 60, label: "Recovery" },
          { kind: "work", seconds: 600, label: "Rep 1", detail: "310 W" },
        ],
        width: 400,
        height: 44,
      });
      const svg = play.root.get(HtmlLocator.role("img"));
      expect(
        Arr.map(Locator.all(svg, Locator.tag("text")), (text) => Locator.textOf(text)),
      ).toStrictEqual(["Warm-up268 W", "Rep 1310 W"]);
      expect(Locator.all(svg, Locator.tag("rect"))).toHaveLength(3);
    }),
  );

  it.effect("TimeSeriesChartView draws the target band and the power over and under it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Workout",
        lanes: [{ kind: "power", values: [200, 200, 320, 300, 260, 200] }],
        targets: [{ startSeconds: 2, endSeconds: 5, min: 290, max: 310 }],
      });
      const svg = play.root.get(HtmlLocator.role("slider"));
      expect(
        Arr.map(Locator.all(svg, Locator.attr("data-target")), (band) => attr(band, "data-target")),
      ).toStrictEqual(["2"]);
      expect(
        Arr.map(Locator.all(svg, Locator.attr("data-side")), (path) => attr(path, "data-side")),
      ).toStrictEqual(["over", "under"]);
      expect(Arr.filter(attributeValues(svg), Str.includes("NaN"))).toStrictEqual([]);
    }),
  );

  it.effect("RunSignatureView draws olive pace bars and heather heart-rate bars", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RunSignatureView, {
        label: "Signature",
        pace: Arr.replicate(0.5, 64),
        heartRate: [0.2, null, 0.8],
      });
      const svg = play.root.get(HtmlLocator.role("img"));
      const pace = Locator.all(
        svg,
        Locator.inside(Locator.attr("data-series", "pace"), Locator.tag("rect")),
      );
      const heart = Locator.all(
        svg,
        Locator.inside(Locator.attr("data-series", "heartRate"), Locator.tag("rect")),
      );
      expect(pace).toHaveLength(64);
      expect(heart).toHaveLength(2);
      expect(new Set(Arr.map(pace, (rect) => attr(rect, "fill")))).toStrictEqual(
        new Set([palette.olive]),
      );
      expect(attr(heart[0], "fill")).toBe(palette.heather);
      expect(Arr.filter(attributeValues(svg), Str.includes("NaN"))).toStrictEqual([]);
    }),
  );

  it.effect("RunSignatureView draws only the line for an empty signature", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RunSignatureView, {
        label: "Signature",
        pace: [],
        heartRate: [],
      });
      expect(play.root.all(Locator.tag("rect"))).toHaveLength(0);
      expect(play.root.all(Locator.tag("line"))).toHaveLength(1);
    }),
  );

  it.effect("WorkoutStripView draws one block per step in the colour of its kind", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkoutStripView, {
        steps: [
          { kind: "warmUp", seconds: 1200 },
          { kind: "work", seconds: 600 },
          { kind: "recovery", seconds: 180 },
          { kind: "coolDown", seconds: 1200 },
        ],
      });
      const svg = play.root.get(HtmlLocator.role("img"));
      expect(attr(svg, "aria-label")).toBe("Workout strip: 4 steps, 53:00");
      const blocks = Locator.all(svg, Locator.tag("rect"));
      expect(Arr.map(blocks, (block) => attr(block, "fill"))).toStrictEqual([
        palette[stepKindColors.warmUp],
        palette[stepKindColors.work],
        palette[stepKindColors.recovery],
        palette[stepKindColors.coolDown],
      ]);
    }),
  );

  it.effect("WorkoutStripView draws an empty outline for a workout without steps", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(WorkoutStripView, { steps: [] });
      const rects = play.root.all(Locator.tag("rect"));
      expect(rects).toHaveLength(1);
      expect(attr(rects[0], "fill")).toBe("none");
    }),
  );

  it.effect(
    "TimeSeriesChartView shows the title, a lane per series with its unit, and the boundaries",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(TimeSeriesChartView, {
          title: "Intervals",
          lanes: [
            { kind: "power", values: Arr.makeBy(121, (second) => 200 + (second % 40)) },
            {
              kind: "heartRate",
              values: Arr.makeBy(121, (second) => 120 + Math.floor(second / 3)),
            },
            {
              kind: "pace",
              values: Arr.makeBy(121, (second) => (second > 60 && second < 70 ? null : 270)),
            },
          ],
          boundaries: [30, 90, 500],
        });
        yield* play.expect(Locator.text("Intervals")).toExist();
        yield* play.expect(Locator.text("POWER W")).toExist();
        yield* play.expect(Locator.text("HR BPM")).toExist();
        yield* play.expect(Locator.text("PACE /KM")).toExist();
        const svg = play.root.get(HtmlLocator.role("slider"));
        expect(attr(svg, "aria-label")).toBe("Intervals: Power, Heart rate, Pace");
        // One line per lane, and the light area under the heart rate line.
        expect(Locator.all(svg, Locator.tag("path"))).toHaveLength(4);
        expect(
          Arr.map(Locator.all(svg, Locator.attr("data-area")), (area) => attr(area, "data-area")),
        ).toStrictEqual(["heartRate"]);
        expect(
          Arr.map(Locator.all(svg, Locator.attr("data-boundary")), (line) =>
            attr(line, "data-boundary"),
          ),
        ).toStrictEqual(["30", "90"]);
        yield* play.expect(Locator.text("2:00")).toExist();
        expect(Arr.filter(attributeValues(svg), Str.includes("NaN"))).toStrictEqual([]);
      }),
  );

  it.effect("TimeSeriesChartView draws a constant value as a line and not as a block", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Flat",
        lanes: [
          { kind: "power", values: [250, 250, 250] },
          { kind: "heartRate", values: [140, null, 140] },
        ],
        targets: [{ startSeconds: 0, endSeconds: 2, min: 200, max: 300 }],
      });
      const power = Locator.attr("data-lane", "power");
      yield* play.expect(Locator.attr("data-area")).toHaveCount(0);
      const grid = play.root.all(Locator.inside(power, Locator.tag("text")));
      expect(Arr.map(grid, Locator.textOf)).toEqual(expect.arrayContaining(["200", "300"]));
    }).pipe(Effect.provide(TestHost.layer())),
  );

  it.effect("TimeSeriesChartView names miles in the pace lane and its readout", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Workout",
        lanes: [{ kind: "pace", values: [480, 470, 460, 450, 440] }],
        distanceUnit: "mi",
      });
      yield* play.expect(Locator.text("PACE /MI")).toExist();
      yield* play.fire(Locator.attr("data-slot", "0"), "pointerenter", {
        button: 0,
        x: 0,
        y: 0,
        pointerId: 1,
        pointerType: "mouse",
      });
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:00, 8:00 /mi");
      yield* play.expect(Locator.text("PACE /KM")).toBeAbsent();
    }),
  );

  it.effect("TimeSeriesChartView shows a crosshair and a readout for the hovered time", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Workout",
        lanes: [
          { kind: "power", values: [200, 210, 300, 310, 220] },
          { kind: "heartRate", values: [140, 145, 160, 166, 150] },
          { kind: "pace", values: [300, 290, 250, 245, null] },
        ],
        steps: [
          { name: "Warm-up", startSeconds: 0, endSeconds: 2 },
          { name: "Rep 1", startSeconds: 2, endSeconds: 4 },
        ],
        legend: [{ name: "Power", color: palette.olive, mark: "line" }],
      });
      const readout = Locator.attr("data-readout");
      yield* play.expect(readout).toHaveText("");
      expect(play.root.all(Locator.attr("data-crosshair"))).toHaveLength(0);
      const svg = play.root.get(HtmlLocator.role("slider"));
      const slots = Locator.all(
        svg,
        Locator.inside(Locator.attr("data-hover-slots"), Locator.tag("rect")),
      );
      // Five samples give five time slots, one for each sample.
      expect(slots).toHaveLength(5);
      yield* play.fire(Locator.attr("data-slot", "3"), "pointerenter", {
        button: 0,
        x: 0,
        y: 0,
        pointerId: 1,
        pointerType: "mouse",
      });
      yield* play.expect(readout).toHaveText("0:03, Rep 1, 310 W, 166 bpm, 4:05 /km");
      const cross = play.root.get(Locator.attr("data-crosshair"));
      expect(attr(cross, "data-crosshair")).toBe("3");
      expect(Locator.all(cross, Locator.tag("circle"))).toHaveLength(3);
      yield* play.fire(HtmlLocator.role("slider"), "pointerleave", {
        button: 0,
        x: 0,
        y: 0,
        pointerId: 1,
        pointerType: "mouse",
      });
      yield* play.expect(readout).toHaveText("");
      yield* play.expect(HtmlLocator.role("group", { name: "Legend" })).toHaveText("Power");
    }),
  );

  /** The rectangle of the chart on the screen: half its own size, 20 px from the left edge. */
  const halfSize = (plotWidth: number) =>
    TestHtmlHost.layer({
      measure: () => ({
        x: 20,
        y: 0,
        left: 20,
        top: 0,
        width: (plotWidth + chartLayout.left + chartLayout.right) / 2,
        height: 100,
        right: 20 + (plotWidth + chartLayout.left + chartLayout.right) / 2,
        bottom: 100,
      }),
    });

  /** A chart of `seconds` at 1 Hz with a plot of 1200 px, and the x of a second on the screen. */
  const dragChart = (seconds: number, selection: ChartRange | null = null) =>
    Effect.gen(function* () {
      const props = {
        title: "Drag",
        lanes: [{ kind: "power" as const, values: Arr.makeBy(seconds + 1, () => 200) }],
        width: 1200 + chartLayout.left + chartLayout.right,
      };
      const play = yield* HtmlPlay.make(TimeSeriesChartView, { ...props, selection });
      const xOf = (second: number) => 20 + chartLayout.left / 2 + (second / seconds) * 600;
      const at = (second: number, pointerType = "mouse") => ({
        button: 0,
        x: xOf(second),
        y: 0,
        pointerId: 1,
        pointerType,
      });
      return { play, props, at };
    });

  for (const pointerType of ["mouse", "pen", "touch"]) {
    it.effect(`TimeSeriesChartView selects the exact seconds of a ${pointerType} drag`, () =>
      Effect.gen(function* () {
        const { play, props, at } = yield* dragChart(3600);
        // The pressed slot captures the pointer, so it gets every event of the drag.
        const pressed = Locator.attr("data-slot", "13");
        yield* play.fire(pressed, "pointerdown", at(300, pointerType));
        expect(play.root.emitted).toStrictEqual([]);
        yield* play.fire(pressed, "pointermove", at(1800, pointerType));
        yield* play.fire(HtmlLocator.role("slider"), "pointerleave", at(1800, pointerType));
        yield* play.fire(pressed, "pointerup", at(3300, pointerType));
        // The release of the pointer capture enters the slot under the pointer.
        yield* play.fire(Locator.attr("data-slot", "146"), "pointerenter", at(3300, pointerType));
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1800 }),
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 3300 }),
          ChartEvents.FinishedRange(),
        ]);
        // The label reads the end of the range.
        yield* play.expect(Locator.attr("data-readout")).toHaveText("55:00, 200 W");
        yield* play.fire(Locator.attr("data-slot", "80"), "pointerenter", at(1820, pointerType));
        yield* play.expect(Locator.attr("data-readout")).toHaveText("30:11, 200 W");
        // The parent owns the selection: without it the chart draws no shade.
        expect(play.root.all(Locator.attr("data-selection"))).toHaveLength(0);
        play.root.setProps({ ...props, selection: { startSeconds: 300, endSeconds: 3300 } });
        yield* TestHost.settle;
        const shade = play.root.get(Locator.attr("data-selection"));
        expect(attr(shade, "data-selection")).toBe("300-3300");
        expect(Locator.all(shade, Locator.tag("line"))).toHaveLength(2);
      }).pipe(Effect.provide(halfSize(1200))),
    );
  }

  it.effect("TimeSeriesChartView leaves only the vertical scroll of a finger to the browser", () =>
    Effect.gen(function* () {
      const { play } = yield* dragChart(3600);
      // The browser reads `touch-action` from the root of a drawing, not from its parts.
      const root = play.root.get(HtmlLocator.role("slider"));
      expect(root.tag).toBe("svg");
      expect(root.attrs?.["class"]).toBe("rr-chart-select");
      expect(reedRhythmStyle).toContain(".rr-chart-select { touch-action: pan-y pinch-zoom; }");
    }).pipe(Effect.provide(halfSize(1200))),
  );

  it.effect("TimeSeriesChartView reads the ends of the run beside the plot", () =>
    Effect.gen(function* () {
      const { play, at } = yield* dragChart(3600);
      const pressed = Locator.attr("data-slot", "80");
      yield* play.fire(pressed, "pointerdown", at(1800));
      yield* play.fire(pressed, "pointermove", { ...at(0), x: 5000 });
      yield* play.fire(pressed, "pointerup", { ...at(0), x: -50 });
      expect(play.root.emitted).toStrictEqual([
        ChartEvents.SelectedRange({ startSeconds: 1800, endSeconds: 3600 }),
        ChartEvents.SelectedRange({ startSeconds: 0, endSeconds: 1800 }),
        ChartEvents.FinishedRange(),
      ]);
      // The release ends the drag, and a press with another button starts none.
      yield* play.fire(Locator.attr("data-slot", "9"), "pointerenter", at(200));
      yield* play.fire(pressed, "pointerdown", { ...at(1800), button: 2 });
      yield* play.expectIgnored();
      expect(play.root.emitted).toHaveLength(3);
    }).pipe(Effect.provide(halfSize(1200))),
  );

  it.effect("TimeSeriesChartView reads its place again when it changes its size in a drag", () => {
    const wide = (1200 + chartLayout.left + chartLayout.right) / 2;
    const box = { left: 20, width: wide };
    const host = TestHtmlHost.layer({
      measure: () => ({
        x: box.left,
        y: 0,
        left: box.left,
        top: 0,
        width: box.width,
        height: 100,
        right: box.left + box.width,
        bottom: 100,
      }),
    });
    return Effect.gen(function* () {
      const { play, at } = yield* dragChart(3600);
      const pressed = Locator.attr("data-slot", "13");
      yield* play.fire(pressed, "pointerdown", at(300));
      yield* play.fire(pressed, "pointermove", at(1800));
      // The chart is half as wide now and starts at another place.
      box.left = 100;
      box.width = wide / 2;
      const x = 100 + chartLayout.left / 4 + (3300 / 3600) * 300;
      yield* play.fire(pressed, "pointerup", { ...at(0), x });
      expect(
        Arr.filter(play.root.emitted, (event) => event._tag === "SelectedRange"),
      ).toStrictEqual([
        ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1800 }),
        ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 3300 }),
      ]);
    }).pipe(Effect.provide(host));
  });

  for (const before of [null, { startSeconds: 600, endSeconds: 900 }]) {
    const kept = before === null ? "no selection" : "the selection from before";
    const undone = before === null ? ChartEvents.ClearedRange() : ChartEvents.SelectedRange(before);

    it.effect(`TimeSeriesChartView gives ${kept} back when a second finger touches it`, () =>
      Effect.gen(function* () {
        const { play, at } = yield* dragChart(3600, before);
        const first = Locator.attr("data-slot", "13");
        const second = Locator.attr("data-slot", "106");
        const finger = (id: number, time: number) => ({ ...at(time, "touch"), pointerId: id });
        yield* play.fire(first, "pointerdown", finger(2, 300));
        yield* play.fire(first, "pointermove", finger(2, 1500));
        yield* play.fire(second, "pointerdown", finger(3, 2400));
        yield* play.fire(first, "pointerup", finger(2, 1500));
        yield* play.fire(second, "pointerup", finger(3, 2400));
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1500 }),
          undone,
        ]);
      }).pipe(Effect.provide(halfSize(1200))),
    );
  }

  for (const button of [0, 2]) {
    it.effect(`TimeSeriesChartView cancels a mouse drag at button ${button} of a pen`, () =>
      Effect.gen(function* () {
        const { play, at } = yield* dragChart(3600);
        const pressed = Locator.attr("data-slot", "13");
        const other = Locator.attr("data-slot", "106");
        const pen = { ...at(2400, "pen"), pointerId: 9, button };
        yield* play.fire(pressed, "pointerdown", at(300));
        yield* play.fire(pressed, "pointermove", at(1500));
        yield* play.fire(other, "pointerdown", pen);
        yield* play.fire(other, "pointerup", pen);
        yield* play.fire(pressed, "pointerup", at(1500));
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1500 }),
          ChartEvents.ClearedRange(),
        ]);
      }).pipe(Effect.provide(halfSize(1200))),
    );
  }

  for (const before of [null, { startSeconds: 600, endSeconds: 900 }]) {
    const kept = before === null ? "no selection" : "the selection from before";
    const undone = before === null ? ChartEvents.ClearedRange() : ChartEvents.SelectedRange(before);

    it.effect(`TimeSeriesChartView gives ${kept} back when a second finger touches the axis`, () =>
      Effect.gen(function* () {
        const { play, at } = yield* dragChart(3600, before);
        const pressed = Locator.attr("data-slot", "13");
        const finger = (id: number, time: number) => ({ ...at(time, "touch"), pointerId: id });
        yield* play.fire(pressed, "pointerdown", finger(2, 300));
        yield* play.fire(pressed, "pointermove", finger(2, 1500));
        yield* play.fire(Locator.attr("data-beside"), "pointerdown", finger(3, 2400));
        yield* play.fire(pressed, "pointerup", finger(2, 1500));
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1500 }),
          undone,
        ]);
      }).pipe(Effect.provide(halfSize(1200))),
    );

    it.effect(`TimeSeriesChartView gives ${kept} back after a cancelled drag`, () =>
      Effect.gen(function* () {
        const { play, at } = yield* dragChart(3600, before);
        const pressed = Locator.attr("data-slot", "13");
        yield* play.fire(pressed, "pointerdown", at(300, "touch"));
        yield* play.fire(pressed, "pointermove", at(1800, "touch"));
        yield* play.fire(pressed, "pointercancel", at(1800, "touch"));
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1800 }),
          undone,
        ]);
        yield* play.expect(Locator.attr("data-readout")).toHaveText("");
      }).pipe(Effect.provide(halfSize(1200))),
    );

    it.effect(`TimeSeriesChartView gives ${kept} back when a drag ends at its start`, () =>
      Effect.gen(function* () {
        const { play, at } = yield* dragChart(3600, before);
        const pressed = Locator.attr("data-slot", "13");
        yield* play.fire(pressed, "pointerdown", at(300));
        yield* play.fire(pressed, "pointermove", at(1800));
        yield* play.fire(pressed, "pointerup", { ...at(300), x: at(300).x + 2 });
        expect(play.root.emitted).toStrictEqual([
          ChartEvents.SelectedRange({ startSeconds: 300, endSeconds: 1800 }),
          undone,
        ]);
        // A click without a drag keeps the selection as it is.
        yield* play.fire(pressed, "pointerdown", at(300));
        yield* play.fire(pressed, "pointerup", at(300));
        expect(play.root.emitted).toHaveLength(2);
      }).pipe(Effect.provide(halfSize(1200))),
    );
  }

  it.effect("TimeSeriesChartView selects both ends of a range with the keyboard", () =>
    Effect.gen(function* () {
      const lanes = [{ kind: "power" as const, values: Arr.makeBy(11, (second) => 200 + second) }];
      const play = yield* HtmlPlay.make(TimeSeriesChartView, { title: "Keys", lanes });
      const key = (name: string, shift: boolean) => ({
        key: name,
        code: name,
        shift,
        ctrl: false,
        alt: false,
        meta: false,
        composing: false,
        repeat: false,
        editable: false,
      });
      const chart = HtmlLocator.role("slider");
      // Without Shift the keys only move the crosshair.
      yield* play.fire(chart, "keydown", key("ArrowRight", false));
      expect(play.root.emitted).toStrictEqual([]);
      // Shift with a move key holds the crosshair slot as one end and moves the other end.
      yield* play.fire(chart, "keydown", key("ArrowRight", true));
      yield* play.fire(chart, "keydown", key("ArrowRight", true));
      expect(play.root.emitted).toStrictEqual([
        ChartEvents.SelectedRange({ startSeconds: 1, endSeconds: 2 }),
        ChartEvents.SelectedRange({ startSeconds: 1, endSeconds: 3 }),
      ]);
      yield* play.fire(chart, "keydown", key("End", true));
      expect(play.root.emitted[2]).toStrictEqual(
        ChartEvents.SelectedRange({ startSeconds: 1, endSeconds: 10 }),
      );
      // A move without Shift ends the keyboard range: the next Shift move starts a new one.
      yield* play.fire(chart, "keydown", key("Home", false));
      yield* play.fire(chart, "keydown", key("ArrowRight", true));
      expect(play.root.emitted[3]).toStrictEqual(
        ChartEvents.SelectedRange({ startSeconds: 0, endSeconds: 1 }),
      );
      yield* play.fire(chart, "keydown", key("Escape", false));
      expect(play.root.emitted[4]).toStrictEqual(ChartEvents.ClearedRange());
    }),
  );

  it.effect("TimeSeriesChartView lets a pointer drag pass through the hover readout", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Readout",
        lanes: [{ kind: "power", values: [200, 210, 220, 230] }],
      });
      const mouse = { button: 0, x: 0, y: 0, pointerId: 1, pointerType: "mouse" };
      yield* play.fire(Locator.attr("data-slot", "1"), "pointerenter", mouse);
      const readout = play.root.get(Locator.attr("data-readout"));
      expect(attr(readout, "style")).toContain("pointer-events:none");
    }),
  );

  it.effect("TimeSeriesChartView keeps a tap as a hover and clears the range with Escape", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Tap",
        lanes: [{ kind: "power", values: [200, 210, 220, 230] }],
      });
      const touch = { button: 0, x: 0, y: 0, pointerId: 2, pointerType: "touch" };
      yield* play.fire(Locator.attr("data-slot", "0"), "pointerdown", touch);
      yield* play.fire(Locator.attr("data-slot", "2"), "pointerenter", touch);
      yield* play.fire(Locator.attr("data-slot", "2"), "pointerup", touch);
      expect(play.root.emitted).toStrictEqual([]);
      yield* play.fire(HtmlLocator.role("slider"), "keydown", {
        key: "Escape",
        code: "Escape",
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
        composing: false,
        repeat: false,
        editable: false,
      });
      expect(play.root.emitted).toStrictEqual([ChartEvents.ClearedRange()]);
    }),
  );

  it.effect("TimeSeriesChartView reaches the first and last sample of a long run", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Long",
        lanes: [{ kind: "power", values: Arr.makeBy(3601, (second) => 200 + (second % 30)) }],
      });
      const pointer = { button: 0, x: 0, y: 0, pointerId: 1, pointerType: "mouse" };
      expect(play.root.all(Locator.attr("data-slot"))).toHaveLength(160);
      yield* play.fire(Locator.attr("data-slot", "0"), "pointerenter", pointer);
      expect(attr(play.root.get(Locator.attr("data-crosshair")), "data-crosshair")).toBe("0");
      yield* play.fire(Locator.attr("data-slot", "159"), "pointerenter", pointer);
      expect(attr(play.root.get(Locator.attr("data-crosshair")), "data-crosshair")).toBe("3600");
      yield* play.expect(Locator.attr("data-readout")).toHaveText("1:00:00, 200 W");
    }),
  );

  it.effect("TimeSeriesChartView keeps a tapped sample when the finger lifts", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Tap",
        lanes: [{ kind: "power", values: [200, 210, 220] }],
      });
      const touch = { button: 0, x: 0, y: 0, pointerId: 2, pointerType: "touch" };
      yield* play.fire(Locator.attr("data-slot", "1"), "pointerdown", touch);
      yield* play.fire(HtmlLocator.role("slider"), "pointerleave", touch);
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:01, 210 W");
      yield* play.fire(HtmlLocator.role("slider"), "pointerleave", {
        ...touch,
        pointerType: "mouse",
      });
      yield* play.expect(Locator.attr("data-readout")).toHaveText("");
    }),
  );

  it.effect("TimeSeriesChartView moves the crosshair with the keyboard", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Keys",
        lanes: [{ kind: "power", values: [200, 210, 220, 230] }],
      });
      const svg = play.root.get(HtmlLocator.role("slider"));
      expect(attr(svg, "tabindex")).toBe("0");
      const key = (name: string) => ({
        key: name,
        code: name,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
        composing: false,
        repeat: false,
        editable: false,
      });
      yield* play.fire(HtmlLocator.role("slider"), "keydown", key("End"));
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:03, 230 W");
      yield* play.fire(HtmlLocator.role("slider"), "keydown", key("Home"));
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:00, 200 W");
      yield* play.fire(HtmlLocator.role("slider"), "keydown", key("ArrowRight"));
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:01, 210 W");
      yield* play.fire(HtmlLocator.role("slider"), "keydown", key("ArrowLeft"));
      yield* play.expect(Locator.attr("data-readout")).toHaveText("0:00, 200 W");
      yield* play.fire(HtmlLocator.role("slider"), "keydown", key("Escape"));
      yield* play.expect(Locator.attr("data-readout")).toHaveText("");
    }),
  );

  it.effect("TimeSeriesChartView prevents default scrolling on each key that moves it", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(TimeSeriesChartView, {
        title: "Power",
        lanes: [{ kind: "power", values: [200, 210, 220, 230] }],
      });
      const key = (name: string) => ({
        key: name,
        code: name,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
        composing: false,
        repeat: false,
        editable: false,
      });
      for (const name of [
        "Home",
        "End",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "PageUp",
        "PageDown",
      ]) {
        scene.fire(HtmlLocator.role("slider"), "keydown", key(name));
        expect(scene.defaultPrevented).toBe(true);
      }
      scene.fire(HtmlLocator.role("slider"), "keydown", key("Escape"));
      expect(scene.defaultPrevented).toBe(true);
      scene.emitted(ChartEvents.ClearedRange());
      scene.fire(HtmlLocator.role("slider"), "keydown", key("Tab"));
      expect(scene.defaultPrevented).toBe(false);
      scene.expectIgnored();
    }),
  );

  it.effect("TimeSeriesChartView shows No data for a lane without samples", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TimeSeriesChartView, {
        title: "Power",
        lanes: [{ kind: "power", values: [null, null] }],
      });
      yield* play.expect(Locator.text("No data")).toExist();
      expect(play.root.all(Locator.tag("path"))).toHaveLength(0);
    }),
  );

  it.effect("MetricStatView shows the name, the number with tabular figures and the unit", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MetricStatView, {
        label: "Average power",
        value: 251.46,
        unit: "W",
        decimals: 1,
      });
      const group = play.root.get(HtmlLocator.role("group", { name: "Average power" }));
      expect(Locator.textOf(group)).toBe("Average power251.5 W");
      expect(play.root.all(Locator.attr("data-icon"))).toHaveLength(0);
      const value = Locator.get(group, Locator.attr("data-metric-value"));
      expect(attr(value, "style")).toMatch(/font-variant-numeric:\s*tabular-nums/u);
    }),
  );

  it.effect("MetricStatView shows a pace as minutes and seconds", () =>
    Effect.gen(function* () {
      const pace = yield* HtmlPlay.make(MetricStatView, {
        label: "Pace",
        value: 272,
        unit: "/km",
        format: "clock",
      });
      assert.strictEqual(Locator.textOf(pace.root.get(Locator.attr("data-metric-value"))), "4:32");
    }),
  );

  it.effect("MetricStatView shows a missing value as a dash", () =>
    Effect.gen(function* () {
      const missing = yield* HtmlPlay.make(MetricStatView, {
        label: "Heart rate",
        value: null,
        unit: "bpm",
      });
      assert.strictEqual(
        Locator.textOf(missing.root.get(Locator.attr("data-metric-value"))),
        MISSING_VALUE,
      );
    }),
  );
});

describe("the lines of a strip block", () => {
  it("show the name and the detail when both fit, and nothing when the name does not fit", () => {
    expect(blockLines({ label: "Rep 1", detail: "310 W" }, 80, 44)).toStrictEqual([
      "Rep 1",
      "310 W",
    ]);
    expect(blockLines({ label: "Rep 1", detail: "310 W" }, 80, 20)).toStrictEqual(["Rep 1"]);
    expect(blockLines({ label: "Recovery" }, 30, 44)).toStrictEqual([]);
    expect(blockLines({}, 300, 44)).toStrictEqual([]);
  });
});

describe("the server render of the views", () => {
  it.live("writes no NaN into the HTML of a chart with broken input", () =>
    Effect.gen(function* () {
      const chart = yield* HtmlServer.renderToHtml(TimeSeriesChartView, {
        title: "Power",
        lanes: [
          { kind: "power", values: [] },
          { kind: "heartRate", values: [140] },
          { kind: "pace", values: [null, 280, null] },
        ],
        width: 1,
      });
      const signature = yield* HtmlServer.renderToHtml(RunSignatureView, {
        label: "Signature",
        pace: [null],
        heartRate: [],
        width: 0,
        height: 0,
      });
      const strip = yield* HtmlServer.renderToHtml(WorkoutStripView, {
        steps: [{ kind: "work", seconds: 0 }],
      });
      for (const page of [chart, signature, strip]) {
        expect(page.html).toContain("<svg");
        expect(page.html).not.toContain("NaN");
        expect(page.html).not.toContain("Infinity");
      }
    }),
  );
});

describe("the time range of a chart drag", () => {
  const frame = { slots: 5, duration: 40, sampleSeconds: 1, samples: 41 };

  it("reads the samples of the two slots in either direction", () => {
    expect(slotRange(1, 3, frame)).toStrictEqual({ startSeconds: 10, endSeconds: 30 });
    expect(slotRange(3, 1, frame)).toStrictEqual({ startSeconds: 10, endSeconds: 30 });
    expect(slotRange(0, 4, frame)).toStrictEqual({ startSeconds: 0, endSeconds: 40 });
  });

  it("gives no range for one slot or a slot outside the plot", () => {
    expect(slotRange(2, 2, frame)).toBeNull();
    expect(slotRange(2, 9, frame)).toBeNull();
    expect(slotRange(0, 1, { ...frame, samples: 0 })).toBeNull();
  });
});

describe("the slot after a key on the chart", () => {
  it("moves as a slider that starts at the first slot, and clears with Escape", () => {
    expect(slotAfterKey(null, "ArrowRight", 5)).toBe(1);
    expect(slotAfterKey(null, "ArrowLeft", 5)).toBe(0);
    expect(slotAfterKey(2, "ArrowUp", 5)).toBe(3);
    expect(slotAfterKey(2, "ArrowDown", 5)).toBe(1);
    expect(slotAfterKey(50, "PageUp", 100)).toBe(60);
    expect(slotAfterKey(50, "PageDown", 100)).toBe(40);
    expect(slotAfterKey(95, "PageUp", 100)).toBe(99);
    expect(slotAfterKey(4, "ArrowRight", 5)).toBe(4);
    expect(slotAfterKey(0, "ArrowLeft", 5)).toBe(0);
    expect(slotAfterKey(2, "Home", 5)).toBe(0);
    expect(slotAfterKey(2, "End", 5)).toBe(4);
    expect(slotAfterKey(2, "Escape", 5)).toBeNull();
    expect(slotAfterKey(2, "a", 5)).toBe(2);
    expect(slotAfterKey(2, "End", 0)).toBeNull();
  });
});

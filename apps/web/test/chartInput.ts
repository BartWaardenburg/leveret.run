/**
 * The pointer and key input of the streams chart for the page tests. The
 * review selects a range only on the chart: a mouse drag over its time
 * slots, or Shift with the arrow keys, Home and End on the focused chart.
 */
import { chartLayout } from "@leveret/ui/components/TimeSeriesChartView";
import * as Effect from "effect/Effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator, TestHtmlHost } from "effect/ui/html/testing";
import { Locator, type Play } from "effect/ui/testing";

/** A primary mouse button press. */
export const mouse = { button: 0, x: 0, y: 0, pointerId: 1, pointerType: "mouse" };

/** The details of a key event of the test host. */
interface KeyDetails {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
  readonly composing: boolean;
  readonly repeat: boolean;
  readonly editable: boolean;
}

/** A key on the focused chart, with or without Shift. */
export const chartKey = (key: string, shift = false): KeyDetails => ({
  key,
  code: key,
  shift,
  ctrl: false,
  alt: false,
  meta: false,
  composing: false,
  repeat: false,
  editable: false,
});

/** The streams chart of a run review. */
export const chart = HtmlLocator.role("slider", { name: "Samples: Power, Heart rate, Pace" });

/** The width of the review chart in its drawing, and on the screen of these tests, in pixels. */
const CHART_WIDTH = 1296;

/** The left edge of the chart on the screen, in pixels. */
const CHART_LEFT = 40;

/** The options of each scroll of an element into view, the last one at the end. */
export const scrolls: Array<Html.ScrollOptions> = [];

/** A host that measures the chart, so a drag can read the seconds under the pointer. */
export const chartHost = TestHtmlHost.layer({
  measure: () => ({
    x: CHART_LEFT,
    y: 0,
    left: CHART_LEFT,
    top: 0,
    width: CHART_WIDTH,
    height: 300,
    right: CHART_LEFT + CHART_WIDTH,
    bottom: 300,
  }),
  scrollIntoView: (_, options) => {
    scrolls.push(options);
  },
});

/** The part of a play that sends events to the page and counts its elements. */
interface Page {
  readonly fire: (
    locator: Locator.Locator,
    event: string,
    payload?: unknown,
  ) => Effect.Effect<void, Play.StepError>;
  readonly root: { readonly all: (locator: Locator.Locator) => ReadonlyArray<unknown> };
}

/** The pointer at a share of the plot, from 0 at the start of the run to 1 at its end. */
export const pointerAt = (share: number, pointerType = "mouse"): typeof mouse => {
  const plot = CHART_WIDTH - chartLayout.left - chartLayout.right;
  return { ...mouse, x: CHART_LEFT + chartLayout.left + share * plot, pointerType };
};

/**
 * A mouse drag over the chart from the time slot `from` to the time slot
 * `to`. The pressed slot captures the pointer, so it gets each event.
 */
export const dragSlots = (
  play: Page,
  from: number,
  to: number,
): Effect.Effect<void, Play.StepError> =>
  Effect.gen(function* () {
    const last = play.root.all(Locator.attr("data-slot")).length - 1;
    const pressed = Locator.attr("data-slot", String(from));
    yield* play.fire(pressed, "pointerdown", pointerAt(from / last));
    yield* play.fire(pressed, "pointermove", pointerAt(to / last));
    yield* play.fire(pressed, "pointerup", pointerAt(to / last));
  });

/**
 * The pointer and key input of the streams chart for the page tests. The
 * review selects a range only on the chart: a mouse drag over its time
 * slots, or Shift with the arrow keys, Home and End on the focused chart.
 */
import * as Effect from "effect/Effect";
import { HtmlLocator } from "effect/ui/html/testing";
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
export const chart = HtmlLocator.role("img", { name: "Samples: Power, Heart rate, Pace" });

/** The part of a play that sends events to the tree. */
interface Fires {
  readonly fire: (
    locator: Locator.Locator,
    event: string,
    payload?: unknown,
  ) => Effect.Effect<void, Play.StepError>;
}

/** A mouse drag over the chart from the time slot `from` to the time slot `to`. */
export const dragSlots = (
  play: Fires,
  from: number,
  to: number,
): Effect.Effect<void, Play.StepError> =>
  Effect.gen(function* () {
    yield* play.fire(Locator.attr("data-slot", String(from)), "pointerdown", mouse);
    yield* play.fire(Locator.attr("data-slot", String(to)), "pointerenter", mouse);
    yield* play.fire(Locator.attr("data-slot", String(to)), "pointerup", mouse);
  });

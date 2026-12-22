/** The predicted range of a race on a time axis, with the goal. */
import type { RacePrediction } from "@leveret/contract/Prediction";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText } from "../../format.ts";
import { rangeTextOf } from "../../prediction.ts";

/** The tick intervals of the range track, in seconds: 1, 2, 5, 10, 15, 20 and 30 minutes, and 1 hour. */
const TICK_STEPS: ReadonlyArray<number> = [60, 120, 300, 600, 900, 1200, 1800, 3600];

/** The most intervals between ticks on the range track. */
const MAX_TICK_INTERVALS = 12;

/** The most intervals between labelled ticks, for a narrow range track. */
const MAX_MAJOR_INTERVALS = 5;

/** The scale of the range track, in seconds. A major tick keeps its label on a narrow track. */
interface RangeScale {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly major: number;
}

/** The intervals of a step between `low` and `high`, on whole steps. */
const intervalsOf = (low: number, high: number, step: number): number =>
  Math.ceil(high / step) - Math.floor(low / step);

/** The first step whose intervals between `low` and `high` stay within `most`, or the longest step. */
const stepFor = (low: number, high: number, most: number, steps: ReadonlyArray<number>): number =>
  Option.getOrElse(
    Arr.findFirst(steps, (step) => intervalsOf(low, high, step) <= most),
    () => Option.getOrElse(Arr.last(steps), () => 3600),
  );

/**
 * The scale of the range track: whole steps around the range and the goal.
 * The step keeps the ticks to 13 or less. The major step is a multiple of
 * the step and keeps the labelled ticks of a narrow track to 6 or less.
 */
const rangeScale = (prediction: RacePrediction, goal: number | null): RangeScale => {
  const low = Math.min(prediction.lowSeconds, goal ?? prediction.lowSeconds) - 60;
  const high = Math.max(prediction.highSeconds, goal ?? prediction.highSeconds) + 60;
  const step = stepFor(low, high, MAX_TICK_INTERVALS, TICK_STEPS);
  const major = stepFor(
    low,
    high,
    MAX_MAJOR_INTERVALS,
    Arr.filter(TICK_STEPS, (candidate) => candidate % step === 0),
  );
  return { min: Math.floor(low / step) * step, max: Math.ceil(high / step) * step, step, major };
};

/** The ticks of a range scale, in seconds. */
const scaleTicks = (scale: RangeScale): ReadonlyArray<number> =>
  Arr.makeBy(
    Math.round((scale.max - scale.min) / scale.step) + 1,
    (index) => scale.min + index * scale.step,
  );

/** A tick label of the range track: whole minutes as `1:24` or `24`. */
const tickText = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}:${Str.padStart(2, "0")(String(rest))}` : String(rest);
};

/**
 * The predicted finish range on a time axis: bounded ticks, the range as
 * a band with olive ends, the likely time inside it, and the goal as an ink
 * line with its label.
 */
export const rangeTrack = <M>(
  h: Html.H<M>,
  prediction: RacePrediction,
  goal: number | null,
): View.Content<M> => {
  const scale = rangeScale(prediction, goal);
  const at = (seconds: number): string =>
    `${(((seconds - scale.min) / (scale.max - scale.min)) * 100).toFixed(2)}%`;
  const low = prediction.lowSeconds;
  const high = prediction.highSeconds;
  return h.div
    .class("rr-plan-range")
    .attrs({
      role: "img",
      "aria-label":
        goal === null
          ? `Predicted ${rangeTextOf(prediction)}`
          : `Predicted ${rangeTextOf(prediction)}, goal ${clockText(goal)}`,
    })
    .children(
      h.div.class("rr-plan-range-axis").children(
        h.span.class("rr-plan-range-base"),
        Arr.map(scaleTicks(scale), (tick) =>
          h.span
            .key(String(tick))
            .class("rr-plan-range-tick")
            .attr("data-major", String(tick % scale.major === 0))
            .style({ left: at(tick) })
            .children(h.small(tickText(tick))),
        ),
        h.span
          .class("rr-plan-range-band")
          .style({ left: at(low), width: `calc(${at(high)} - ${at(low)})` }),
        h.span.class("rr-plan-range-end").style({ left: at(low) }),
        h.span.class("rr-plan-range-end").style({ left: at(high) }),
        h.span.class("rr-plan-range-mid").style({ left: at(prediction.seconds) }),
        goal === null
          ? null
          : h.span
              .class("rr-plan-range-goal")
              .style({ left: at(goal) })
              .children(h.small(h.span("Goal"), clockText(goal))),
      ),
    );
};

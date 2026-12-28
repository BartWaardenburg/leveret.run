/**
 * The samples of the example run on the homepage: 5 x 4 min threshold at a
 * critical power of 305 W. A formula makes them, so no run of a person is in
 * this file.
 */
import type { StepKind } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";

/** The seconds between two samples. */
export const SAMPLE_SECONDS = 5;

/** The time of the run, in seconds. */
export const RUN_SECONDS = 2880;

/** The mean power of each rep of the example run, in watts. */
export const REP_POWERS: ReadonlyArray<number> = [292, 297, 294, 300, 290];

/** One step of the example run on the time axis: the values that the runner settles at. */
interface RunStep {
  readonly kind: StepKind;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly power: number;
  readonly speed: number;
  readonly heartRate: number;
}

/** The heart rate that each rep moves to, in beats per minute. */
const REP_HEART_RATES: ReadonlyArray<number> = [163, 166, 169, 175, 177.6];

/** The steps of the run: warm-up, five reps with an easy part between them, cool-down. */
export const RUN_STEPS: ReadonlyArray<RunStep> = [
  { kind: "warmUp", startSeconds: 0, endSeconds: 720, power: 167, speed: 2.77, heartRate: 134 },
  ...Arr.flatMap(REP_POWERS, (power, index): ReadonlyArray<RunStep> => {
    const startSeconds = 720 + index * 360;
    const work: RunStep = {
      kind: "work",
      startSeconds,
      endSeconds: startSeconds + 240,
      power: power + 0.71,
      speed: power / 60.4,
      heartRate: REP_HEART_RATES[index] ?? 0,
    };
    const easy: RunStep = {
      kind: "recovery",
      startSeconds: startSeconds + 240,
      endSeconds: startSeconds + 360,
      power: 152,
      speed: 2.64,
      heartRate: 135,
    };
    return index === REP_POWERS.length - 1 ? [work] : [work, easy];
  }),
  {
    kind: "coolDown",
    startSeconds: 2400,
    endSeconds: 2880,
    power: 160,
    speed: 2.72,
    heartRate: 135,
  },
];

/** The seconds in which a value covers 63% of the way to its new level. */
const LAG_SECONDS = { power: 2.69, speed: 6, heartRate: 38 };

/** The spread of the power around its level, in watts. */
const SPREAD_WATTS = 4.06;

/** A smooth wave without a visible period, between about -1.6 and 1.6. */
const wave = (seconds: number): number =>
  Math.sin(seconds / 5.2725 + 0.8367) + 0.62 * Math.sin(seconds / 13.6629 + 1.1825);

/** One sample of the run. */
interface Sample {
  readonly power: number;
  readonly speed: number;
  readonly heartRate: number;
}

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));

/** The next value on the way from `from` to `to`, one sample later. */
const settle = (from: number, to: number, lag: number): number =>
  to + (from - to) * Math.exp(-SAMPLE_SECONDS / lag);

/** The samples of the run, one for each `SAMPLE_SECONDS`. */
export const RUN_SAMPLES: ReadonlyArray<Sample> = Arr.map(
  Arr.drop(
    Arr.scan(
      Arr.makeBy(RUN_SECONDS / SAMPLE_SECONDS, (index) => index * SAMPLE_SECONDS),
      { seconds: -SAMPLE_SECONDS, power: 120, speed: 2.2, heartRate: 98 },
      (last, seconds) => {
        const step = Arr.findFirst(RUN_STEPS, (one) => seconds < one.endSeconds);
        const goal = step._tag === "Some" ? step.value : last;
        return {
          seconds,
          power: settle(last.power, goal.power, LAG_SECONDS.power),
          speed: settle(last.speed, goal.speed, LAG_SECONDS.speed),
          heartRate: settle(last.heartRate, goal.heartRate, LAG_SECONDS.heartRate),
        };
      },
    ),
    1,
  ),
  ({ seconds, power, speed, heartRate }) => ({
    power: rounded(power + SPREAD_WATTS * wave(seconds), 0),
    speed: rounded(speed * (1 + 0.012 * wave(seconds)), 2),
    heartRate: rounded(heartRate + 0.5 * wave(seconds / 2), 0),
  }),
);

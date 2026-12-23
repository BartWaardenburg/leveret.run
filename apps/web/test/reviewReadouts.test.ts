import { describe, expect, it } from "@effect/vitest";
import type { RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import {
  dayMonthText,
  normalisedPower,
  reviewReadouts,
  runReadouts,
  samePlan,
} from "../src/app/pages/review/readouts.ts";
import { planText } from "../src/app/pages/review/RunRibbon.ts";
import { targetShares } from "../src/app/pages/review/steps.ts";
import { IN_WATTS } from "../src/app/units.ts";
import { workoutDetail } from "./apiFake.ts";

/** A work step of `seconds` with a planned range of `min` to `max` watts. */
const rep = (
  stepIndex: number,
  seconds: number,
  min: number | null,
  max: number | null,
): RunStepResult => ({
  stepIndex,
  name: `Rep ${stepIndex}`,
  kind: "work",
  startedAtSec: stepIndex * seconds,
  endedAtSec: (stepIndex + 1) * seconds,
  actualDurationSec: seconds,
  actualDistanceM: 1000,
  averagePowerW: 290,
  averageHeartRateBpm: 160,
  averageSpeedMps: 4,
  plannedDurationSec: seconds,
  plannedDistanceM: null,
  plannedMinPowerW: min,
  plannedMaxPowerW: max,
  inTargetPct: 90,
});

const steps = workoutDetail.stepResults ?? [];

describe("the readouts of a run review", () => {
  it("splits the power samples of the steps under, in and over their target", () => {
    // The rep holds 200 samples of 300 W inside its 290-310 W target.
    expect(targetShares(workoutDetail, steps)).toStrictEqual({ under: 0, in: 100, over: 0 });
    // The warm-up has no target, so it has no shares.
    expect(targetShares(workoutDetail, Arr.take(steps, 1))).toBeNull();
  });

  it("reads the normalised power over a 30 second rolling mean", () => {
    const seconds = (count: number, from = 0) => Arr.makeBy(count, (index) => from + index);
    expect(
      normalisedPower(
        seconds(60),
        Arr.makeBy(60, () => 250),
      ),
    ).toBe(250);
    expect(
      normalisedPower(
        seconds(29),
        Arr.makeBy(29, () => 250),
      ),
    ).toBeNull();
    // A second without power is not part of any window.
    expect(normalisedPower(seconds(42), [...Arr.makeBy(40, () => 250), null, Number.NaN])).toBe(
      250,
    );
    // A run that switches between 100 W and 300 W has a normalised power above its 200 W mean.
    const surges = Arr.makeBy(240, (second) => (Math.floor(second / 60) % 2 === 0 ? 100 : 300));
    expect(normalisedPower(seconds(240), surges)).toBeGreaterThan(200);
  });

  it("reads no normalised power without 30 seconds of power in a row on the clock", () => {
    // 15 s at 200 W, a 90 s gap in the recording, and 15 s at 400 W: 30 samples, but no 30 s window.
    const elapsed = [
      ...Arr.makeBy(15, (index) => index),
      ...Arr.makeBy(15, (index) => 105 + index),
    ];
    const power = [...Arr.makeBy(15, () => 200), ...Arr.makeBy(15, () => 400)];
    expect(normalisedPower(elapsed, power)).toBeNull();
    // A second with a sample but no power breaks the window too.
    expect(
      normalisedPower(
        Arr.makeBy(40, (index) => index),
        Arr.makeBy(40, (index) => (index === 20 ? null : 250)),
      ),
    ).toBeNull();
  });

  it("reads the time in target from the stored share of each step, weighted by its time", () => {
    // The samples of the rep are all inside 290-310 W, but the API stored 60 %.
    const stored = Arr.map(steps, (step) =>
      step.kind === "work" ? { ...step, inTargetPct: 60 } : step,
    );
    const readouts = reviewReadouts({ ...workoutDetail, stepResults: stored }, stored);
    expect(readouts.inTargetPct).toBe(60);
    // Two reps of 240 s at 94 % and 120 s at 58 %: (94 x 240 + 58 x 120) / 360 = 82 %.
    const reps = [
      { ...rep(0, 240, 285, 300), inTargetPct: 94 },
      { ...rep(1, 120, 285, 300), startedAtSec: 240, endedAtSec: 360, inTargetPct: 58 },
    ];
    expect(reviewReadouts({ ...workoutDetail, stepResults: reps }, reps).inTargetPct).toBe(82);
    // The under and over shares fill the rest of the stored share, split as the samples split it.
    expect(readouts.shares?.in).toBe(60);
  });

  it("keeps the stored share of a step that the recorder scored on heart rate or pace", () => {
    // A rep without a power target still has the share that the recorder stored.
    const scored = [{ ...rep(0, 240, null, null), inTargetPct: 75 }];
    expect(reviewReadouts({ ...workoutDetail, stepResults: scored }, scored).inTargetPct).toBe(75);
  });

  it("reads no reps and no plan from the laps of a run without a plan", () => {
    const laps = Arr.makeBy(2, (index) => ({ ...rep(index, 100, null, null), isLap: true }));
    const readouts = reviewReadouts({ ...workoutDetail, stepResults: laps }, laps);
    expect(readouts.reps).toStrictEqual([]);
    expect(readouts.workPowerW).toBeNull();
    expect(planText(laps, IN_WATTS)).toBeNull();
  });

  it("reads the reps of an earlier run on the timeline of its trim", () => {
    const reps = Arr.makeBy(3, (index) => rep(index, 100, 285, 300));
    const trimmed: RunDetailDocument = {
      ...workoutDetail,
      columns: {
        elapsedSec: Arr.makeBy(100, (index) => index),
        powerW: Arr.makeBy(100, () => 290),
        heartRateBpm: Arr.makeBy(100, () => 150),
        speedMps: Arr.makeBy(100, () => 4),
        cadenceSpm: Arr.makeBy(100, () => 180),
        altitudeM: Arr.makeBy(100, () => null),
        distanceM: Arr.makeBy(100, (index) => index * 4),
        lat: Arr.makeBy(100, () => null),
        lon: Arr.makeBy(100, () => null),
      },
      stepResults: reps,
      trim: { startSec: 0, endSec: 100 },
    };
    expect(Arr.map(runReadouts(trimmed).reps, (one) => one.name)).toStrictEqual(["Rep 0"]);
  });

  it("reads the work power, the time in target and the peak heart rate of a workout", () => {
    const readouts = reviewReadouts(workoutDetail, steps);
    expect(readouts.workPowerW).toBe(300);
    expect(readouts.workHeartRateBpm).toBe(145);
    expect(readouts.inTargetPct).toBe(100);
    expect(readouts.target).toStrictEqual({ min: 290, max: 310 });
    expect(readouts.shares).toStrictEqual({ under: 0, in: 100, over: 0 });
    expect(readouts.reps).toStrictEqual([
      {
        name: "Rep 1",
        powerW: 300,
        plannedDurationSec: null,
        plannedDistanceM: 1000,
        target: { min: 290, max: 310 },
      },
    ]);
    // The heart rate rises by 1 bpm each 20 s: 159 bpm at second 599, in the cool-down.
    expect(readouts.peakHeartRateBpm).toBe(159);
    expect(readouts.peakStep).toBe("Cool-down");
  });

  it("compares two runs only when their reps share the plan", () => {
    const now = reviewReadouts(workoutDetail, steps);
    expect(samePlan(now, now)).toBe(true);
    expect(
      samePlan(now, {
        ...now,
        reps: [
          {
            name: "Rep 1",
            powerW: 300,
            plannedDurationSec: null,
            plannedDistanceM: 1000,
            target: { min: 280, max: 310 },
          },
        ],
      }),
    ).toBe(false);
    expect(samePlan(now, { ...now, reps: [] })).toBe(false);
    // 5 x 4 min and 5 x 10 min at the same watts are not the same plan.
    const fours = reviewReadouts(
      workoutDetail,
      Arr.makeBy(5, (index) => rep(index, 240, 285, 300)),
    );
    const tens = reviewReadouts(
      workoutDetail,
      Arr.makeBy(5, (index) => rep(index, 600, 285, 300)),
    );
    expect(samePlan(fours, fours)).toBe(true);
    expect(samePlan(fours, tens)).toBe(false);
    expect(samePlan({ ...now, reps: [] }, { ...now, reps: [] })).toBe(false);
  });

  it("names the day of the earlier run as `15 Dec`", () => {
    expect(dayMonthText(Date.UTC(2026, 11, 15, 6, 42))).toBe("15 Dec");
    expect(dayMonthText(Number.NaN)).toBe("-");
  });
});

describe("the plan in the ribbon of a run review", () => {
  it("names the reps, their duration and their shared target", () => {
    expect(
      planText(
        Arr.makeBy(5, (index) => rep(index, 240, 285, 300)),
        IN_WATTS,
      ),
    ).toBe("5 x 4 min @ 285\u2013300 W");
    expect(
      planText(
        Arr.makeBy(2, (index) => rep(index, 240, null, null)),
        IN_WATTS,
      ),
    ).toBe("2 x 4 min");
    expect(planText([rep(0, 45, 285, 300)], IN_WATTS)).toBe("1 x 0:45 @ 285\u2013300 W");
  });

  it("names no plan when the reps differ or the run has no reps", () => {
    expect(planText([rep(0, 240, 285, 300), rep(1, 180, 285, 300)], IN_WATTS)).toBeNull();
    expect(planText(Arr.take(steps, 1), IN_WATTS)).toBeNull();
    // The rep of the workout fake has a planned distance and no planned duration.
    expect(planText(steps, IN_WATTS)).toBeNull();
    expect(planText([rep(0, 240, 285, 300), rep(1, 240, 290, 300)], IN_WATTS)).toBe("2 x 4 min");
  });
});

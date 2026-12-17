import { describe, expect, it } from "@effect/vitest";
import type { RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import {
  dayMonthText,
  normalisedPower,
  reviewReadouts,
  samePlan,
} from "../src/app/pages/review/readouts.ts";
import { planText } from "../src/app/pages/review/RunRibbon.ts";
import { targetShares } from "../src/app/pages/review/steps.ts";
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
    expect(normalisedPower(Arr.makeBy(60, () => 250))).toBe(250);
    expect(normalisedPower(Arr.makeBy(29, () => 250))).toBeNull();
    // Samples without power do not count.
    expect(normalisedPower([...Arr.makeBy(40, () => 250), null, Number.NaN])).toBe(250);
    // A run that switches between 100 W and 300 W has a normalised power above its 200 W mean.
    const surges = Arr.makeBy(240, (second) => (Math.floor(second / 60) % 2 === 0 ? 100 : 300));
    expect(normalisedPower(surges)).toBeGreaterThan(200);
  });

  it("reads the work power, the time in target and the peak heart rate of a workout", () => {
    const readouts = reviewReadouts(workoutDetail, steps);
    expect(readouts.workPowerW).toBe(300);
    expect(readouts.workHeartRateBpm).toBe(145);
    expect(readouts.inTargetPct).toBe(100);
    expect(readouts.target).toStrictEqual({ min: 290, max: 310 });
    expect(readouts.shares).toStrictEqual({ under: 0, in: 100, over: 0 });
    expect(readouts.reps).toStrictEqual([
      { name: "Rep 1", powerW: 300, target: { min: 290, max: 310 } },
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
        reps: [{ name: "Rep 1", powerW: 300, target: { min: 280, max: 310 } }],
      }),
    ).toBe(false);
    expect(samePlan(now, { ...now, reps: [] })).toBe(false);
    expect(samePlan({ ...now, reps: [] }, { ...now, reps: [] })).toBe(false);
  });

  it("names the day of the earlier run as `15 Dec`", () => {
    expect(dayMonthText(Date.UTC(2026, 11, 15, 6, 42))).toBe("15 Dec");
    expect(dayMonthText(Number.NaN)).toBe("-");
  });
});

describe("the plan in the ribbon of a run review", () => {
  it("names the reps, their duration and their shared target", () => {
    expect(planText(Arr.makeBy(5, (index) => rep(index, 240, 285, 300)))).toBe(
      "5 x 4 min @ 285\u2013300 W",
    );
    expect(planText(Arr.makeBy(2, (index) => rep(index, 240, null, null)))).toBe("2 x 4 min");
    expect(planText([rep(0, 45, 285, 300)])).toBe("1 x 0:45 @ 285\u2013300 W");
  });

  it("names no plan when the reps differ or the run has no reps", () => {
    expect(planText([rep(0, 240, 285, 300), rep(1, 180, 285, 300)])).toBeNull();
    expect(planText(Arr.take(steps, 1))).toBeNull();
    // The rep of the workout fake has a planned distance and no planned duration.
    expect(planText(steps)).toBeNull();
    expect(planText([rep(0, 240, 285, 300), rep(1, 240, 290, 300)])).toBe("2 x 4 min");
  });
});

import { describe, expect, it } from "@effect/vitest";
import type { RunStepResult } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import vector from "../../../packages/contract/vectors/run-in-target.json" with { type: "json" };
import { reviewReadouts } from "../src/app/pages/review/readouts.ts";
import { workoutDetail } from "./apiFake.ts";

const KINDS: Readonly<Record<string, RunStepResult["kind"]>> = {
  warmUp: "warmUp",
  work: "work",
  recovery: "recovery",
  coolDown: "coolDown",
};

describe("the share in target of the shared vector", () => {
  it.each(vector.cases)("$name", ({ expected }) => {
    const steps = Arr.map(expected.steps, (step, stepIndex): RunStepResult => ({
      stepIndex,
      name: `Step ${stepIndex}`,
      kind: KINDS[step.kind] ?? "work",
      startedAtSec: 0,
      endedAtSec: step.actualDurationSec,
      actualDurationSec: step.actualDurationSec,
      actualDistanceM: 0,
      averagePowerW: null,
      averageHeartRateBpm: null,
      averageSpeedMps: null,
      plannedDurationSec: null,
      plannedDistanceM: null,
      plannedMinPowerW: null,
      plannedMaxPowerW: null,
      inTargetPct: step.inTargetPct,
    }));
    const { inTargetPct } = reviewReadouts({ ...workoutDetail, stepResults: steps }, steps);
    expect(inTargetPct === null ? null : Math.round(inTargetPct)).toBe(expected.shownPct);
  });
});

import { describe, expect, it } from "@effect/vitest";
import { PreparedRun, type PreparedStep } from "@leveret/contract/PreparedRun";
import {
  WORKOUT_VERSION,
  type Workout,
  type WorkoutElement,
  type WorkoutStep,
  type WorkoutStepKind,
  type WorkoutStepTarget,
} from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { THRESHOLD_5X4M_WORKOUT } from "../src/Catalogue.ts";
import {
  compileWorkout,
  compileWorkoutWithSummary,
  plannedDurationSeconds,
} from "../src/Compiler.ts";

const decodePreparedRun = Schema.decodeUnknownEffect(PreparedRun);

type TargetKind = "percentCp" | "watts" | "paceSecPerKm" | "heartRateBpm" | "none";

const STEP_KINDS: readonly [WorkoutStepKind, ...Array<WorkoutStepKind>] = [
  "warm-up",
  "work",
  "recovery",
  "cool-down",
];

const TARGET_KINDS: readonly [TargetKind, ...Array<TargetKind>] = [
  "percentCp",
  "watts",
  "paceSecPerKm",
  "heartRateBpm",
  "none",
];

const createPrng = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

const pick = <A>(rng: () => number, items: readonly [A, ...Array<A>]): A => {
  const index = Math.floor(rng() * items.length);
  return items[index] ?? items[0];
};

const powerZoneBucket = (midWatts: number, cpWatts: number): string => {
  const ratio = midWatts / cpWatts;
  if (ratio < 0.8) {
    return "z1-easy";
  }
  if (ratio < 0.95) {
    return "z2-steady";
  }
  if (ratio <= 1.05) {
    return "z3-threshold";
  }
  return "z4-above-cp";
};

const stepZoneBucketFromSource = (step: WorkoutStep, cpWatts: number): string => {
  switch (step.target.type) {
    case "percentCp": {
      const minW = Math.round((cpWatts * step.target.lowPct) / 100);
      const maxW = Math.round((cpWatts * step.target.highPct) / 100);
      return powerZoneBucket((minW + maxW) / 2, cpWatts);
    }
    case "watts":
      return powerZoneBucket((step.target.minWatts + step.target.maxWatts) / 2, cpWatts);
    case "paceSecPerKm":
      return "pace";
    case "heartRateBpm":
      return "heartRate";
    case "none":
      return "none";
  }
};

const stepZoneBucketFromCompiled = (step: PreparedStep, cpWatts: number): string => {
  switch (step.target.type) {
    case "power":
      return powerZoneBucket((step.target.minWatts + step.target.maxWatts) / 2, cpWatts);
    case "pace":
      return "pace";
    case "heartRate":
      return "heartRate";
    case "none":
      return "none";
  }
};

const makeRandomTarget = (rng: () => number): WorkoutStepTarget => {
  const targetKind = pick(rng, TARGET_KINDS);
  switch (targetKind) {
    case "percentCp": {
      const lowPct = 60 + Math.floor(rng() * 55);
      return { type: "percentCp", lowPct, highPct: lowPct + Math.floor(rng() * 12) };
    }
    case "watts": {
      const minWatts = 160 + Math.floor(rng() * 200);
      return { type: "watts", minWatts, maxWatts: minWatts + Math.floor(rng() * 30) };
    }
    case "paceSecPerKm": {
      const minSecondsPerKm = 200 + Math.floor(rng() * 120);
      return {
        type: "paceSecPerKm",
        minSecondsPerKm,
        maxSecondsPerKm: minSecondsPerKm + 15,
      };
    }
    case "heartRateBpm": {
      const minBpm = 120 + Math.floor(rng() * 45);
      return { type: "heartRateBpm", minBpm, maxBpm: minBpm + 15 };
    }
    case "none":
      return { type: "none" };
  }
};

const makeRandomTimedStep = (rng: () => number, index: number): WorkoutStep => ({
  type: "step",
  kind: pick(rng, STEP_KINDS),
  name: `Step ${String(index)}`,
  end: { type: "seconds", seconds: 30 + Math.floor(rng() * 570) },
  target: makeRandomTarget(rng),
});

const generateRandomTimedWorkout = (
  rng: () => number,
  trial: number,
  cpWatts: number,
): {
  readonly workout: Workout;
  readonly expectedTotalSec: number;
  readonly expectedByZone: Map<string, number>;
} => {
  const elementCount = 1 + Math.floor(rng() * 5);
  const elements: Array<WorkoutElement> = [];
  let expectedTotalSec = 0;
  const expectedByZone = new Map<string, number>();

  const recordStep = (step: WorkoutStep, multiplier: number): void => {
    if (step.end.type !== "seconds") {
      return;
    }
    const seconds = step.end.seconds * multiplier;
    expectedTotalSec += seconds;
    const zone = stepZoneBucketFromSource(step, cpWatts);
    expectedByZone.set(zone, (expectedByZone.get(zone) ?? 0) + seconds);
  };

  for (let e = 0; e < elementCount; e += 1) {
    if (rng() < 0.5) {
      const step = makeRandomTimedStep(rng, e);
      elements.push(step);
      recordStep(step, 1);
      continue;
    }
    const count = 1 + Math.floor(rng() * 6);
    const innerCount = 1 + Math.floor(rng() * 3);
    const innerSteps: Array<WorkoutStep> = [];
    for (let k = 0; k < innerCount; k += 1) {
      const step = makeRandomTimedStep(rng, e * 10 + k);
      innerSteps.push(step);
      recordStep(step, count);
    }
    elements.push({ type: "repeat", count, steps: innerSteps });
  }

  return {
    workout: {
      version: WORKOUT_VERSION,
      id: `rand-${String(trial)}`,
      name: `Random ${String(trial)}`,
      family: "reps",
      elements,
    },
    expectedTotalSec,
    expectedByZone,
  };
};

const sumCompiledByZone = (
  steps: ReadonlyArray<PreparedStep>,
  cpWatts: number,
): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const step of steps) {
    if (step.end.type === "time") {
      const zone = stepZoneBucketFromCompiled(step, cpWatts);
      totals.set(zone, (totals.get(zone) ?? 0) + step.end.seconds);
    }
  }
  return totals;
};

describe("workout compiler", () => {
  it.effect("compiles the 5 x 4 min threshold workout into a valid PreparedRun", () =>
    Effect.gen(function* () {
      const summary = yield* compileWorkoutWithSummary(THRESHOLD_5X4M_WORKOUT, {
        cpWatts: 305,
        runId: "run-2026-12-16-threshold",
        scheduledAt: "2026-12-16T07:30:00Z",
      });

      const validated = yield* decodePreparedRun(summary.run);
      expect(validated.date).toBe("2026-12-16");
      expect(validated.family).toBe("reps");
      expect(validated.steps).toHaveLength(12);
      expect(summary.totalPlannedSeconds).toBe(3000);
      expect(plannedDurationSeconds(validated)).toBe(3000);

      expect(validated.steps[0]).toEqual({
        name: "Warm-up",
        kind: "warmUp",
        end: { type: "time", seconds: 600 },
        target: { type: "power", minWatts: 214, maxWatts: 244 },
      });
      expect(validated.steps[1]).toEqual({
        name: "Threshold 1 of 5",
        kind: "work",
        end: { type: "time", seconds: 240 },
        target: { type: "power", minWatts: 299, maxWatts: 311 },
      });
      expect(validated.steps[2]).toEqual({
        name: "Recovery 1 of 5",
        kind: "recovery",
        end: { type: "time", seconds: 120 },
        target: { type: "power", minWatts: 198, maxWatts: 229 },
      });
      expect(validated.steps[11]?.name).toBe("Cool-down");
      expect(validated.steps[11]?.kind).toBe("coolDown");
    }),
  );

  it.effect(
    "preserves watts, pace, heart rate, and none targets and returns null duration when unbounded",
    () =>
      Effect.gen(function* () {
        const workout: Workout = {
          version: WORKOUT_VERSION,
          id: "mixed-targets",
          name: "Mixed targets",
          family: "test",
          elements: [
            {
              type: "step",
              kind: "work",
              name: "Watts",
              end: { type: "seconds", seconds: 120 },
              target: { type: "watts", minWatts: 290, maxWatts: 310 },
            },
            {
              type: "step",
              kind: "work",
              name: "Pace",
              end: { type: "meters", meters: 800 },
              target: { type: "paceSecPerKm", minSecondsPerKm: 225, maxSecondsPerKm: 235 },
            },
            {
              type: "step",
              kind: "recovery",
              name: "Heart rate",
              end: { type: "seconds", seconds: 90 },
              target: { type: "heartRateBpm", minBpm: 120, maxBpm: 140 },
            },
            {
              type: "step",
              kind: "cool-down",
              name: "Open cool-down",
              end: { type: "button" },
              target: { type: "none" },
            },
          ],
        };

        const summary = yield* compileWorkoutWithSummary(workout, {
          cpWatts: 300,
          runId: "run-mixed",
          scheduledAt: "2026-12-16",
        });

        expect(summary.totalPlannedSeconds).toBeNull();
        expect(summary.run.family).toBe("test");
        expect(summary.run.steps[0]?.target).toEqual({
          type: "power",
          minWatts: 290,
          maxWatts: 310,
        });
        expect(summary.run.steps[1]?.target).toEqual({
          type: "pace",
          minSecondsPerKilometer: 225,
          maxSecondsPerKilometer: 235,
        });
        expect(summary.run.steps[2]?.target).toEqual({
          type: "heartRate",
          minBeatsPerMinute: 120,
          maxBeatsPerMinute: 140,
        });
        expect(summary.run.steps[3]?.target).toEqual({ type: "none" });
      }),
  );

  it.effect("fails on invalid critical power or invalid scheduled date", () =>
    Effect.gen(function* () {
      const badCp = yield* Effect.flip(
        compileWorkout(THRESHOLD_5X4M_WORKOUT, {
          cpWatts: 0,
          runId: "run-1",
          scheduledAt: "2026-12-16",
        }),
      );
      expect(badCp.code).toBe("invalid-cp");

      const badDate = yield* Effect.flip(
        compileWorkout(THRESHOLD_5X4M_WORKOUT, {
          cpWatts: 300,
          runId: "run-1",
          scheduledAt: "16-12-2026",
        }),
      );
      expect(badDate.code).toBe("invalid-date");

      const impossibleDate = yield* Effect.flip(
        compileWorkout(THRESHOLD_5X4M_WORKOUT, {
          cpWatts: 300,
          runId: "run-1",
          scheduledAt: "2026-99-99",
        }),
      );
      expect(impossibleDate.code).toBe("invalid-date");

      const emptyRunId = yield* Effect.flip(
        compileWorkout(THRESHOLD_5X4M_WORKOUT, {
          cpWatts: 300,
          runId: "",
          scheduledAt: "2026-12-16",
        }),
      );
      expect(emptyRunId.code).toBe("invalid-run-id");

      const reversedTargets: Workout = {
        version: WORKOUT_VERSION,
        id: "reversed",
        name: "Reversed targets",
        family: "test",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Bad range",
            end: { type: "seconds", seconds: 60 },
            target: { type: "percentCp", lowPct: 120, highPct: 80 },
          },
        ],
      };
      const reversedErr = yield* Effect.flip(
        compileWorkout(reversedTargets, {
          cpWatts: 300,
          runId: "run-1",
          scheduledAt: "2026-12-16",
        }),
      );
      expect(reversedErr.code).toBe("reversed-target-bounds");
    }),
  );

  it.effect(
    "property: compilation preserves total time and time per zone across random workouts",
    () =>
      Effect.gen(function* () {
        const rng = createPrng(20261216);
        for (let trial = 0; trial < 100; trial += 1) {
          const cpWatts = 220 + Math.floor(rng() * 160);
          const { workout, expectedTotalSec, expectedByZone } = generateRandomTimedWorkout(
            rng,
            trial,
            cpWatts,
          );
          const summary = yield* compileWorkoutWithSummary(workout, {
            cpWatts,
            runId: `run-${String(trial)}`,
            scheduledAt: "2026-12-16",
          });

          expect(summary.totalPlannedSeconds).toBe(expectedTotalSec);
          expect(sumCompiledByZone(summary.run.steps, cpWatts)).toEqual(expectedByZone);
        }
      }),
  );
});

describe("the power targets of a compiled workout", () => {
  it.effect("stay from 10 to 3 000 W for each critical power and each percentage", () =>
    Effect.gen(function* () {
      const workoutOf = (target: WorkoutStepTarget): Workout => ({
        version: WORKOUT_VERSION,
        id: "limits",
        name: "Limits",
        family: "easy",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Run",
            end: { type: "seconds", seconds: 60 },
            target,
          },
        ],
      });
      const cases = [
        { cpWatts: 50, target: { type: "percentCp", lowPct: 10, highPct: 15 }, watts: [10, 10] },
        {
          cpWatts: 1000,
          target: { type: "percentCp", lowPct: 90, highPct: 500 },
          watts: [900, 3000],
        },
        {
          cpWatts: 1e20,
          target: { type: "percentCp", lowPct: 95, highPct: 100 },
          watts: [3000, 3000],
        },
        {
          cpWatts: 250,
          target: { type: "watts", minWatts: 1, maxWatts: 1e308 },
          watts: [10, 3000],
        },
      ] as const;
      for (const { cpWatts, target, watts } of cases) {
        const run = yield* compileWorkout(workoutOf(target), {
          cpWatts,
          runId: "run",
          scheduledAt: "2026-12-21",
        });
        expect(run.steps[0]?.target).toEqual({
          type: "power",
          minWatts: watts[0],
          maxWatts: watts[1],
        });
      }
    }),
  );
});

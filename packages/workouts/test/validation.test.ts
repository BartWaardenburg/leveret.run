import { describe, expect, it } from "@effect/vitest";
import { WORKOUT_VERSION, type Workout, type WorkoutStep } from "@leveret/contract/Workout";
import * as Effect from "effect/Effect";
import { THRESHOLD_5X4M_WORKOUT } from "../src/Catalogue.ts";
import { validateWorkout } from "../src/Validation.ts";

const runner = {
  cpWatts: 300,
  wPrimeJoules: 15_000,
};

describe("workout validation (ADR 0011)", () => {
  it.effect("accepts the starter 5 x 4 min threshold workout", () =>
    validateWorkout(THRESHOLD_5X4M_WORKOUT, runner),
  );

  it.effect("rejects an empty workout", () =>
    Effect.gen(function* () {
      const empty: Workout = {
        version: WORKOUT_VERSION,
        id: "empty",
        name: "Empty",
        family: "easy",
        elements: [],
      };
      const error = yield* Effect.flip(validateWorkout(empty, runner));
      expect(error.code).toBe("empty-workout");
    }),
  );

  it.effect("rejects zero or negative durations", () =>
    Effect.gen(function* () {
      const zeroDuration: Workout = {
        version: WORKOUT_VERSION,
        id: "zero-dur",
        name: "Zero duration",
        family: "easy",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Bad step",
            end: { type: "seconds", seconds: 0 },
            target: { type: "none" },
          },
        ],
      };
      const error = yield* Effect.flip(validateWorkout(zeroDuration, runner));
      expect(error.code).toBe("non-positive-duration");
    }),
  );

  it.effect("rejects reversed target bounds", () =>
    Effect.gen(function* () {
      const reversed: Workout = {
        version: WORKOUT_VERSION,
        id: "reversed",
        name: "Reversed bounds",
        family: "easy",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Reversed",
            end: { type: "seconds", seconds: 300 },
            target: { type: "percentCp", lowPct: 105, highPct: 95 },
          },
        ],
      };
      const error = yield* Effect.flip(validateWorkout(reversed, runner));
      expect(error.code).toBe("reversed-target-bounds");
    }),
  );

  it.effect("rejects a single step above CP whose duration exceeds W' / (P - CP)", () =>
    Effect.gen(function* () {
      // CP = 300 W, W' = 15,000 J. At 350 W (excess 50 W), max duration is 300 s.
      const impossibleStep: Workout = {
        version: WORKOUT_VERSION,
        id: "impossible-single",
        name: "Impossible single step",
        family: "test",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Too long above CP",
            end: { type: "seconds", seconds: 301 },
            target: { type: "watts", minWatts: 350, maxWatts: 350 },
          },
        ],
      };
      const error = yield* Effect.flip(validateWorkout(impossibleStep, runner));
      expect(error.code).toBe("step-exceeds-w-prime");
      expect(error.stepIndex).toBe(0);
    }),
  );

  it.effect("rejects repeats that deplete cumulative W' balance to zero or below", () =>
    Effect.gen(function* () {
      // Each 120 s rep at 350 W uses 6,000 J (feasible alone).
      // With only 10 s recovery at 270 W, 4 reps deplete W' = 15,000 J.
      const depletingRepeats: Workout = {
        version: WORKOUT_VERSION,
        id: "depleting",
        name: "Depleting repeats",
        family: "reps",
        elements: [
          {
            type: "repeat",
            count: 4,
            steps: [
              {
                type: "step",
                kind: "work",
                name: "Hard rep",
                end: { type: "seconds", seconds: 120 },
                target: { type: "watts", minWatts: 350, maxWatts: 350 },
              },
              {
                type: "step",
                kind: "recovery",
                name: "Short float",
                end: { type: "seconds", seconds: 10 },
                target: { type: "watts", minWatts: 270, maxWatts: 270 },
              },
            ],
          },
        ],
      };
      const error = yield* Effect.flip(validateWorkout(depletingRepeats, runner));
      expect(error.code).toBe("w-prime-depleted");
    }),
  );

  it.effect("accepts repeats above CP when recovery keeps cumulative W' balance positive", () =>
    Effect.gen(function* () {
      // Each 120 s rep at 340 W uses 4,800 J; 240 s recovery at 180 W restores most of W'.
      const feasibleRepeats: Workout = {
        version: WORKOUT_VERSION,
        id: "feasible-vo2",
        name: "4 x 2 min VO2",
        family: "reps",
        elements: [
          {
            type: "repeat",
            count: 4,
            steps: [
              {
                type: "step",
                kind: "work",
                name: "VO2 rep",
                end: { type: "seconds", seconds: 120 },
                target: { type: "watts", minWatts: 335, maxWatts: 345 },
              },
              {
                type: "step",
                kind: "recovery",
                name: "Easy jog",
                end: { type: "seconds", seconds: 240 },
                target: { type: "watts", minWatts: 170, maxWatts: 190 },
              },
            ],
          },
        ],
      };
      yield* validateWorkout(feasibleRepeats, runner);
    }),
  );

  it.effect("gives back W' in a rest without a target, as in a rest at 70 % of CP", () =>
    Effect.gen(function* () {
      const reps = (rest: WorkoutStep): Workout => ({
        version: WORKOUT_VERSION,
        id: "untargeted-rests",
        name: "8 x 1 min",
        family: "reps",
        elements: [
          {
            type: "repeat",
            count: 8,
            steps: [
              {
                type: "step",
                kind: "work",
                name: "Rep",
                end: { type: "seconds", seconds: 60 },
                target: { type: "percentCp", lowPct: 115, highPct: 115 },
              },
              rest,
            ],
          },
        ],
      });
      const rest: WorkoutStep = {
        type: "step",
        kind: "recovery",
        name: "Rest",
        end: { type: "seconds", seconds: 120 },
        target: { type: "none" },
      };
      // The reps use 21 600 J of a W' of 15 000 J, so the rests must give a part back.
      yield* validateWorkout(reps(rest), runner);
      yield* validateWorkout(
        reps({ ...rest, target: { type: "percentCp", lowPct: 70, highPct: 70 } }),
        runner,
      );

      // A rest on distance has a time only with the speed of the runner.
      const jog: WorkoutStep = { ...rest, end: { type: "meters", meters: 300 } };
      const error = yield* Effect.flip(validateWorkout(reps(jog), runner));
      expect(error.code).toBe("w-prime-depleted");
      yield* validateWorkout(reps(jog), { ...runner, speedPerWatt: 0.01 });
    }),
  );

  it.effect("rejects distance-ended and button-ended steps above CP", () =>
    Effect.gen(function* () {
      const distanceAboveCp: Workout = {
        version: WORKOUT_VERSION,
        id: "distance-above-cp",
        name: "10 km at 150% CP",
        family: "test",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "10 km surge",
            end: { type: "meters", meters: 10_000 },
            target: { type: "percentCp", lowPct: 145, highPct: 155 },
          },
        ],
      };
      const distErr = yield* Effect.flip(validateWorkout(distanceAboveCp, runner));
      expect(distErr.code).toBe("above-cp-requires-duration");

      const buttonAboveCp: Workout = {
        version: WORKOUT_VERSION,
        id: "button-above-cp",
        name: "Open sprint",
        family: "test",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Open sprint",
            end: { type: "button" },
            target: { type: "percentCp", lowPct: 195, highPct: 205 },
          },
        ],
      };
      const btnErr = yield* Effect.flip(validateWorkout(buttonAboveCp, runner));
      expect(btnErr.code).toBe("above-cp-requires-duration");
    }),
  );

  it.effect("gives a distance step above CP its duration from the speed of the runner", () =>
    Effect.gen(function* () {
      const surge = (meters: number): Workout => ({
        version: WORKOUT_VERSION,
        id: "surge",
        name: "Surge",
        family: "reps",
        elements: [
          {
            type: "step",
            kind: "work",
            name: "Surge",
            end: { type: "meters", meters },
            target: { type: "watts", minWatts: 400, maxWatts: 400 },
          },
        ],
      });
      // At 4 m/s, the 100 W above critical power empty 15 000 J in 150 s or 600 m.
      const withSpeed = { ...runner, speedPerWatt: 0.01 };
      yield* validateWorkout(surge(599), withSpeed);
      const error = yield* Effect.flip(validateWorkout(surge(600), withSpeed));
      expect(error.code).not.toBe("above-cp-requires-duration");
    }),
  );

  it.effect("rejects repeat counts above the maximum cap", () =>
    Effect.gen(function* () {
      const hugeRepeat: Workout = {
        version: WORKOUT_VERSION,
        id: "huge-repeat",
        name: "Too many reps",
        family: "reps",
        elements: [
          {
            type: "repeat",
            count: 101,
            steps: [
              {
                type: "step",
                kind: "work",
                name: "Easy",
                end: { type: "seconds", seconds: 60 },
                target: { type: "percentCp", lowPct: 70, highPct: 80 },
              },
            ],
          },
        ],
      };
      const err = yield* Effect.flip(validateWorkout(hugeRepeat, runner));
      expect(err.code).toBe("invalid-repeat-count");
    }),
  );
});

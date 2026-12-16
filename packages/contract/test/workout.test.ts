import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { Workout } from "../src/Workout.ts";

const decodeWorkoutExit = Schema.decodeUnknownExit(Workout);

describe("the workout schema", () => {
  const validWorkout = {
    version: 1,
    id: "threshold-5x4m",
    name: "5 x 4 min threshold",
    family: "reps",
    elements: [
      {
        type: "step",
        kind: "warm-up",
        name: "Warm-up",
        end: { type: "seconds", seconds: 600 },
        target: { type: "percentCp", lowPct: 70, highPct: 80 },
      },
      {
        type: "repeat",
        count: 5,
        steps: [
          {
            type: "step",
            kind: "work",
            name: "Threshold",
            end: { type: "seconds", seconds: 240 },
            target: { type: "percentCp", lowPct: 98, highPct: 102 },
          },
          {
            type: "step",
            kind: "recovery",
            name: "Recovery",
            end: { type: "seconds", seconds: 120 },
            target: { type: "percentCp", lowPct: 65, highPct: 75 },
          },
        ],
      },
      {
        type: "step",
        kind: "cool-down",
        name: "Cool-down",
        end: { type: "button" },
        target: { type: "none" },
      },
    ],
  };

  it("accepts a valid workout with steps and repeats", () => {
    expect(decodeWorkoutExit(validWorkout)._tag).toBe("Success");
  });

  it("accepts all target and end variants", () => {
    const workout = {
      version: 1,
      id: "variants",
      name: "All variants",
      family: "test",
      elements: [
        {
          type: "step",
          kind: "work",
          name: "Watts step",
          end: { type: "meters", meters: 800 },
          target: { type: "watts", minWatts: 280, maxWatts: 300 },
        },
        {
          type: "step",
          kind: "work",
          name: "Pace step",
          end: { type: "seconds", seconds: 180 },
          target: { type: "paceSecPerKm", minSecondsPerKm: 220, maxSecondsPerKm: 235 },
        },
        {
          type: "step",
          kind: "recovery",
          name: "Heart rate step",
          end: { type: "button" },
          target: { type: "heartRateBpm", minBpm: 120, maxBpm: 145 },
        },
      ],
    };
    expect(decodeWorkoutExit(workout)._tag).toBe("Success");
  });

  it("rejects an unknown version", () => {
    expect(decodeWorkoutExit({ ...validWorkout, version: 2 })._tag).toBe("Failure");
  });

  it("rejects an unknown family", () => {
    expect(decodeWorkoutExit({ ...validWorkout, family: "tempo" })._tag).toBe("Failure");
  });

  it("rejects a repeat with zero count", () => {
    const workout = {
      ...validWorkout,
      elements: [
        {
          type: "repeat",
          count: 0,
          steps: [],
        },
      ],
    };
    expect(decodeWorkoutExit(workout)._tag).toBe("Failure");
  });

  it("rejects a non-positive step duration", () => {
    const workout = {
      ...validWorkout,
      elements: [
        {
          type: "step",
          kind: "work",
          name: "Bad",
          end: { type: "seconds", seconds: 0 },
          target: { type: "none" },
        },
      ],
    };
    expect(decodeWorkoutExit(workout)._tag).toBe("Failure");
  });
});

/** Made-up workout runs for the tests of the comparison in the run review. */
import type {
  RunComparisonDocument,
  RunDetailDocument,
  RunStepResult,
  RunSummary,
  RunWeather,
} from "@leveret/contract/Runs";
import type { Workout } from "@leveret/contract/Workout";
import { flattenSteps } from "@leveret/workouts";
import * as Arr from "effect/Array";
import { sampleRun } from "./apiFake.ts";

/** `count` work steps of `seconds` with a recovery after each one but the last. */
export const repsWorkout = (count: number, seconds: number, restSeconds = 120): Workout => ({
  version: 1,
  id: `reps-${count}x${seconds}`,
  name: `${count} x ${seconds} s`,
  family: "reps",
  elements: [
    {
      type: "step",
      kind: "warm-up",
      name: "Warm-up",
      end: { type: "seconds", seconds: 300 },
      target: { type: "none" },
    },
    ...Arr.flatMap(
      Arr.makeBy(count, (index) => index),
      (index): Workout["elements"] => [
        {
          type: "step",
          kind: "work",
          name: "Threshold",
          end: { type: "seconds", seconds },
          target: { type: "watts", minWatts: 280, maxWatts: 300 },
        },
        ...(index === count - 1
          ? []
          : [
              {
                type: "step" as const,
                kind: "recovery" as const,
                name: "Recovery",
                end: { type: "seconds" as const, seconds: restSeconds },
                target: { type: "none" as const },
              },
            ]),
      ],
    ),
    {
      type: "step",
      kind: "cool-down",
      name: "Cool-down",
      end: { type: "seconds", seconds: 300 },
      target: { type: "none" },
    },
  ],
});

const KINDS = {
  "warm-up": "warmUp",
  work: "work",
  recovery: "recovery",
  "cool-down": "coolDown",
} as const;

const NO_TARGET = { plannedMinPowerW: null, plannedMaxPowerW: null, inTargetPct: null } as const;

/** What the runner did: the steps, the length of the last one, and the power of the first rep. */
interface Done {
  readonly steps?: number;
  readonly lastSeconds?: number;
  readonly power?: number;
  readonly heartRate?: number;
}

/** The results of a workout. Each rep has 1 W and 1 bpm more than the one before it. */
export const resultsOf = (
  workout: Workout,
  { heartRate = 160, lastSeconds, power = 290, steps }: Done = {},
): ReadonlyArray<RunStepResult> => {
  const flat = flattenSteps(workout.elements);
  const count = Arr.filter(flat, ({ kind }) => kind === "work").length;
  const done = steps ?? flat.length;
  let at = 0;
  let rep = 0;
  return Arr.map(Arr.take(flat, done), ({ end, kind, name }, stepIndex) => {
    const plannedDurationSec = end.type === "seconds" ? end.seconds : null;
    const seconds = (stepIndex === done - 1 ? lastSeconds : undefined) ?? plannedDurationSec ?? 60;
    const startedAtSec = at;
    at += seconds;
    const timing = {
      stepIndex,
      kind: KINDS[kind],
      startedAtSec,
      endedAtSec: at,
      actualDurationSec: seconds,
      actualDistanceM: seconds * 4,
      averageSpeedMps: 4,
      plannedDurationSec,
      plannedDistanceM: null,
    };
    if (kind !== "work") {
      return { ...timing, ...NO_TARGET, name, averagePowerW: 200, averageHeartRateBpm: 130 };
    }
    rep += 1;
    return {
      ...timing,
      name: `Rep ${rep} / ${count}`,
      averagePowerW: power + rep - 1,
      averageHeartRateBpm: heartRate + rep - 1,
      plannedMinPowerW: 280,
      plannedMaxPowerW: 300,
      inTargetPct: 90,
    };
  });
};

const DAY_MS = 86_400_000;

/** The weather of a run, with the given changes. */
export const weatherOf = (tempC: number, change: Partial<RunWeather> = {}): RunWeather => ({
  tempC,
  apparentTempC: null,
  humidity: null,
  windKph: null,
  condition: "Clear",
  fetchedAt: sampleRun.startedAt,
  ...change,
});

/** A run of a family, `days` days before the sample run. */
export const familyRun = (
  id: string,
  days: number,
  change: Partial<RunSummary> = {},
): RunSummary => ({
  ...sampleRun,
  id,
  family: "reps",
  startedAt: sampleRun.startedAt - days * DAY_MS,
  cpWatts: 290,
  ...change,
});

/** The detail of a run with steady samples over its steps. */
export const detailOf = (
  run: RunSummary,
  workout: Workout | null,
  stepResults: ReadonlyArray<RunStepResult>,
): RunDetailDocument => {
  const seconds = Math.max(120, stepResults.at(-1)?.endedAtSec ?? 0);
  const column = (value: number): ReadonlyArray<number> => Arr.makeBy(seconds, () => value);
  const missing = Arr.makeBy(seconds, () => null);
  return {
    version: 1,
    run: { ...run, durationSec: seconds, distanceM: seconds * 4 },
    columns: {
      elapsedSec: Arr.makeBy(seconds, (index) => index),
      powerW: column(290),
      heartRateBpm: column(150),
      speedMps: column(4),
      cadenceSpm: column(178),
      altitudeM: missing,
      distanceM: Arr.makeBy(seconds, (index) => index * 4),
      lat: missing,
      lon: missing,
    },
    stepResults,
    ...(workout === null
      ? {}
      : {
          planned: {
            scheduledRunId: "scheduled-1",
            date: "2026-10-15",
            workout,
            totals: { seconds: 2400 },
          },
        }),
  };
};

/** A comparison without runs, with the given changes. */
export const comparisonOf = (
  runId: string,
  change: Partial<RunComparisonDocument> = {},
): RunComparisonDocument => ({ version: 1, runId, sessions: [], usual: [], ...change });

/** The places of the work steps of a workout. */
export const workIndexes = (workout: Workout): ReadonlyArray<number> =>
  Arr.flatMap(flattenSteps(workout.elements), ({ kind }, index) =>
    kind === "work" ? [index] : [],
  );

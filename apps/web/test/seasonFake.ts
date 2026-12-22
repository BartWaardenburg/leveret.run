/**
 * A synthetic season for the runs list, the review and the fitness page:
 * runs of every family over four weeks, a fitness report with a load on
 * each run day, and a reps run with a GPS loop, altitude and five reps.
 * Every number comes from a formula, so no fixture holds real run data.
 */
import type {
  FitnessDailyPoint,
  RunDetailDocument,
  RunStepResult,
  RunSummary,
} from "@leveret/contract/Runs";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { isoDate } from "../src/app/days.ts";
import { session } from "./apiFake.ts";

/** 2026-12-16 06:42 UTC, a Wednesday: the start of the newest run. */
const NEWEST_START = 1_797_403_320_000;

const DAY_MS = 86_400_000;

/** The critical power and W′ of the synthetic runner. */
const CP_WATTS = 300;
const W_PRIME_J = 18_000;

/** The durations of the power curve of each run, in seconds. */
const CURVE_SECONDS = [1, 5, 10, 30, 60, 120, 180, 240, 300, 420, 600, 720, 900, 1200, 1800, 3600];

/** The power curve of a run of `durationSec` at `effort` of the best that the runner can do. */
const powerCurve = (durationSec: number, effort: number): RunSummary["bestPowers"] =>
  Arr.map(
    Arr.filter(CURVE_SECONDS, (seconds) => seconds <= durationSec),
    (seconds) => ({
      durationSec: seconds,
      watts: Math.round((W_PRIME_J / seconds + CP_WATTS) * effort * 10) / 10,
    }),
  );

const signature = (wobble: number): RunSummary["signature64"] => ({
  paceSecPerKm: Arr.makeBy(64, (index) => 300 - ((index * wobble) % 7) * 6),
  heartRateBpm: Arr.makeBy(64, (index) => 135 + ((index * 3 + wobble) % 11) * 2),
});

/** One run of the season: `days` days before the newest run. */
const seasonRun = (
  id: string,
  days: number,
  hour: number,
  family: WorkoutFamily | undefined,
  minutes: number,
  power: number,
  heartRate: number,
  effort: number,
): RunSummary => ({
  id,
  sourceId: `watch:${id}`,
  filename: `${id}.lvrr`,
  startedAt: NEWEST_START - days * DAY_MS + (hour - 6) * 3_600_000,
  durationSec: minutes * 60,
  distanceM: Math.round(minutes * 60 * (power / 80)),
  averagePowerW: power,
  maxPowerW: power + 90,
  averageHeartRateBpm: heartRate,
  maxHeartRateBpm: heartRate + 18,
  averageSpeedMps: power / 80,
  averageCadenceSpm: 176,
  elevationGainM: 24 + days,
  strydCpWatts: 296,
  signature64: signature(days + 2),
  bestPowers: powerCurve(minutes * 60, effort),
  changeSeq: 100 - days,
  ...(family === undefined ? {} : { family }),
});

/** The runs of the season, newest first. */
export const seasonRuns: ReadonlyArray<RunSummary> = [
  seasonRun("run_s01", 0, 6, "reps", 48, 262, 148, 0.97),
  seasonRun("run_s02", 1, 7, "easy", 45, 214, 138, 0.8),
  seasonRun("run_s03", 3, 18, "easy", 34, 206, 136, 0.78),
  seasonRun("run_s04", 4, 8, "long", 100, 221, 146, 0.82),
  seasonRun("run_s05", 6, 7, "steady_hard", 54, 252, 158, 0.93),
  seasonRun("run_s06", 7, 6, "easy", 40, 210, 137, 0.79),
  seasonRun("run_s07", 9, 6, "reps", 48, 258, 147, 0.95),
  seasonRun("run_s08", 10, 18, undefined, 33, 205, 135, 0.77),
  seasonRun("run_s09", 11, 9, "long", 95, 218, 145, 0.81),
  seasonRun("run_s10", 13, 7, "test", 46, 268, 163, 1),
  seasonRun("run_s11", 14, 7, "easy", 45, 211, 137, 0.8),
];

/** The newest run: a reps run with a GPS loop. */
export const routeRun: RunSummary =
  seasonRuns[0] ?? seasonRun("run_s01", 0, 6, "reps", 48, 262, 148, 0.97);

/** The ISO date of an epoch millisecond, in UTC. */
const isoDay = (epochMs: number): string => isoDate(epochMs) ?? "";

/** The load of a run in the shape of the load model: 100 for one hour at CP. */
const runLoad = (run: RunSummary): number =>
  Math.round((run.durationSec / 3600) * ((run.averagePowerW ?? 0) / CP_WATTS) ** 2 * 1000) / 10;

/** The fitness report: 42 days with the load of the runs of each day. */
const seasonSeries: ReadonlyArray<FitnessDailyPoint> = Arr.makeBy(42, (index) => {
  const date = isoDay(NEWEST_START - (41 - index) * DAY_MS);
  const load = Arr.reduce(
    Arr.filter(seasonRuns, (run) => isoDay(run.startedAt) === date),
    0,
    (sum, run) => sum + runLoad(run),
  );
  return {
    date,
    load,
    fitness: 40 + index * 0.3,
    fatigue: 45 + (index % 7) * 2,
    form: -5 - (index % 7) * 2,
  };
});

/** The CP history: one entry per run, oldest first, with a test run that raised it. */
const seasonCpHistory = Arr.map(Arr.reverse(seasonRuns), (run, index) => ({
  date: isoDay(run.startedAt),
  leveretCpWatts: index < 1 ? 296 : 301,
  strydCpWatts: run.strydCpWatts,
  runId: run.id,
}));

/** The steps of the reps run: 12 min warm-up, 5 x 4 min with 2 min easy, 8 min cool-down. */
const routeSteps: ReadonlyArray<RunStepResult> = (() => {
  const steps: Array<RunStepResult> = [];
  const push = (
    name: string,
    kind: RunStepResult["kind"],
    seconds: number,
    power: number,
    target: readonly [number, number] | null,
    inTarget: number | null,
  ): void => {
    const start = Arr.reduce(steps, 0, (sum, step) => sum + step.actualDurationSec);
    steps.push({
      stepIndex: steps.length,
      name,
      kind,
      startedAtSec: start,
      endedAtSec: start + seconds,
      actualDurationSec: seconds,
      actualDistanceM: Math.round((seconds * power) / 80),
      averagePowerW: power,
      averageHeartRateBpm: 120 + Math.round(power / 8),
      averageSpeedMps: power / 80,
      plannedDurationSec: seconds,
      plannedDistanceM: null,
      plannedMinPowerW: target === null ? null : target[0],
      plannedMaxPowerW: target === null ? null : target[1],
      inTargetPct: inTarget,
    });
  };
  push("Warm-up", "warmUp", 720, 205, null, null);
  const reps: ReadonlyArray<readonly [number, number]> = [
    [292, 96],
    [297, 92],
    [294, 92],
    [303, 46],
    [282, 63],
  ];
  for (const [index, [power, inTarget]] of reps.entries()) {
    push(`Rep ${index + 1}`, "work", 240, power, [285, 300], inTarget);
    if (index < reps.length - 1) {
      push("Easy", "recovery", 120, 190, null, null);
    }
  }
  push("Cool-down", "coolDown", 480, 180, null, null);
  return steps;
})();

/** The 1 Hz samples of the reps run along an oval loop with a gentle hill. */
export const routeDetail: RunDetailDocument = (() => {
  const seconds = Arr.reduce(routeSteps, 0, (sum, step) => sum + step.actualDurationSec);
  const powerAt = (second: number): number =>
    Option.match(
      Arr.findFirst(routeSteps, (step) => second >= step.startedAtSec && second < step.endedAtSec),
      { onNone: () => 200, onSome: (step) => step.averagePowerW ?? 200 },
    );
  const elapsedSec = Arr.makeBy(seconds, (index) => index);
  const angle = (second: number): number => (second / seconds) * Math.PI * 2;
  return {
    version: 1,
    run: { ...routeRun, durationSec: seconds },
    columns: {
      elapsedSec,
      powerW: Arr.map(elapsedSec, (second) => powerAt(second) + ((second * 7) % 9) - 4),
      heartRateBpm: Arr.map(
        elapsedSec,
        (second) => 125 + Math.round(powerAt(second) / 9) + second / 400,
      ),
      speedMps: Arr.map(elapsedSec, (second) => powerAt(second) / 80),
      cadenceSpm: Arr.map(elapsedSec, () => 176),
      altitudeM: Arr.map(elapsedSec, (second) => 4 + 10 * Math.sin(angle(second) * 2) ** 2),
      distanceM: Arr.map(elapsedSec, (second) => (second / seconds) * routeRun.distanceM),
      lat: Arr.map(elapsedSec, (second) => 52.335 + 0.006 * Math.sin(angle(second))),
      lon: Arr.map(elapsedSec, (second) => 4.89 + 0.024 * Math.cos(angle(second))),
    },
    stepResults: routeSteps,
  };
})();

/** The answers of the API for the season. */
export const seasonRoutes = {
  "/auth/session": session,
  "/runs": { status: 200, body: { version: 1, runs: seasonRuns } },
  [`/runs/${routeRun.id}`]: { status: 200, body: routeDetail },
  "/fitness": {
    status: 200,
    body: {
      version: 1,
      latestCpWatts: 301,
      latestWPrimeJoules: 18_000,
      series: seasonSeries,
      cpHistory: seasonCpHistory,
    },
  },
};

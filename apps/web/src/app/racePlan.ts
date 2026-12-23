/**
 * The race plan of the goal race: the splits at the goal time and at the time
 * that the model gives, the W' along them, and the route of the race day. The
 * splits of the page are only at a time that the model gives to the runner.
 */
import type { GoalRace } from "@leveret/contract/Plan";
import type { RacePrediction } from "@leveret/contract/Prediction";
import type { SavedRoute } from "@leveret/contract/Routes";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import {
  heldRaceSeconds,
  type PacedSplit,
  paceRace,
  raceBalance,
  type RaceRunner,
} from "@leveret/models/RaceBalance";
import { climbPerPart } from "@leveret/models/RouteClimb";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { goalSeconds, raceDistanceOf, raceSplits } from "./plan.ts";
import { speedPerWatt } from "./prediction.ts";

/** What the model knows about the runner in this race. */
export interface RaceModel {
  readonly cpWatts: number;
  /** The W' in joules, or `null` without a fitted value. A default never decides about a goal. */
  readonly wPrimeJoules: number | null;
  readonly prediction: RacePrediction;
}

/** One split of the race at one total time. */
export interface RaceSplitTarget {
  readonly fromKm: number;
  readonly toKm: number;
  readonly fuelKm: ReadonlyArray<number>;
  readonly metres: number;
  readonly seconds: number;
  readonly watts: number | null;
  /** The W' at the end of the split, in joules. */
  readonly leftJoules: number | null;
  readonly climbM: number | null;
}

/** The race at one total time. */
export interface PacedRace {
  readonly seconds: number;
  readonly splits: ReadonlyArray<RaceSplitTarget>;
  /** The mean power over the time of the race. */
  readonly meanWatts: number | null;
  /** The W' at the finish, in joules. */
  readonly leftJoules: number | null;
  /** The distance where the W' is empty before the finish, or `null`. */
  readonly emptyAtM: number | null;
}

/**
 * What the model says about the goal. `unknown`: there is no model. `held`:
 * the runner can hold the goal. `empty`: the W' is empty before the finish.
 * `faster`: the goal is faster than the range of the prediction.
 */
type GoalVerdict = "unknown" | "held" | "empty" | "faster";

export interface RacePlan {
  readonly verdict: GoalVerdict;
  /** The race at the goal time. */
  readonly goal: PacedRace;
  /** The race of the split targets: the goal when the runner can hold it, else the time of the model. */
  readonly target: PacedRace;
}

/** The mean power of splits over their time, or `null` without a power. */
const meanWattsOf = (splits: ReadonlyArray<RaceSplitTarget>): number | null => {
  const seconds = Arr.reduce(splits, 0, (sum, split) => sum + split.seconds);
  const work = Arr.reduce(splits, 0, (sum, split) => sum + (split.watts ?? 0) * split.seconds);
  return seconds > 0 && Arr.every(splits, ({ watts }) => watts !== null) ? work / seconds : null;
};

const runnerOf = (model: RaceModel | null): RaceRunner | null =>
  model === null || model.wPrimeJoules === null || model.wPrimeJoules <= 0
    ? null
    : { cpWatts: model.cpWatts, wPrimeJoules: model.wPrimeJoules };

/** The plan of a goal race, or `null` for a race over another length than a race distance. */
export const racePlanOf = (
  race: GoalRace,
  model: RaceModel | null,
  climbs: ReadonlyArray<number> | null,
): RacePlan | null => {
  const distance = raceDistanceOf(race.distanceKm * 1000);
  if (distance === null) {
    return null;
  }
  const splits = raceSplits(distance, race.distanceKm);
  const parts = Arr.map(splits, ({ fromKm, toKm, share }) => ({
    distanceM: (toKm - fromKm) * 1000,
    share,
  }));
  const economy = speedPerWatt(model?.prediction ?? null);
  const runner = runnerOf(model);

  const raceAt = (seconds: number): PacedRace => {
    // Without a speed per watt the times are the same, and the power means nothing.
    const paced = paceRace(parts, seconds, economy ?? 1);
    const balance = runner === null || economy === null ? null : raceBalance(paced, runner);
    const targets = Arr.map(
      Arr.zip(splits, paced),
      ([{ fromKm, toKm, fuelKm }, { distanceM, seconds: time, powerWatts }], index) => ({
        fromKm,
        toKm,
        fuelKm,
        metres: distanceM,
        seconds: time,
        watts: economy === null ? null : powerWatts,
        leftJoules: balance?.leftJoules[index] ?? null,
        climbM: climbs?.[index] ?? null,
      }),
    );
    return {
      seconds,
      splits: targets,
      meanWatts: meanWattsOf(targets),
      leftJoules: Option.getOrNull(Arr.last(balance?.leftJoules ?? [])),
      emptyAtM: balance?.emptyAtM ?? null,
    };
  };

  const goal = raceAt(goalSeconds(race));
  if (model === null || economy === null) {
    return { verdict: "unknown", goal, target: goal };
  }
  // The page shows whole seconds, so a goal equal to the shown end of the range is in the range.
  const isFaster = Math.round(goal.seconds) < Math.round(model.prediction.lowSeconds);
  if (goal.emptyAtM === null && !isFaster) {
    return { verdict: "held", goal, target: goal };
  }
  // The runner reads whole seconds, so the splits and the W' are of the shown time.
  const predicted = raceAt(Math.round(model.prediction.seconds));
  const held =
    predicted.emptyAtM === null || runner === null ? null : heldRaceSeconds(parts, economy, runner);
  return {
    verdict: goal.emptyAtM === null ? "faster" : "empty",
    goal,
    target: held === null ? predicted : raceAt(Math.ceil(held)),
  };
};

/** One point of the W' along a race. */
export interface RaceBalancePoint {
  readonly atM: number;
  readonly joules: number;
}

/** The parts of a split in the W' line. The recovery below critical power is a curve. */
const LINE_PARTS = 12;

/** The W' line of a race, from the start to the finish. Empty without a W'. */
export const raceBalanceLine = (
  { splits }: PacedRace,
  model: RaceModel | null,
): ReadonlyArray<RaceBalancePoint> => {
  const runner = runnerOf(model);
  if (runner === null || Arr.some(splits, ({ watts }) => watts === null)) {
    return [];
  }
  const pieces = Arr.flatMap(splits, (split) =>
    Arr.replicate(
      {
        distanceM: split.metres / LINE_PARTS,
        seconds: split.seconds / LINE_PARTS,
        powerWatts: split.watts ?? 0,
      } satisfies PacedSplit,
      LINE_PARTS,
    ),
  );
  const { leftJoules, emptyAtM } = raceBalance(pieces, runner);
  let atM = 0;
  const line: Array<RaceBalancePoint> = [{ atM: 0, joules: runner.wPrimeJoules }];
  for (const [index, piece] of pieces.entries()) {
    const startM = atM;
    atM += piece.distanceM;
    // The corner where the W' is empty lies between two pieces.
    if (emptyAtM !== null && emptyAtM > startM && emptyAtM < atM) {
      line.push({ atM: emptyAtM, joules: 0 });
    }
    line.push({ atM, joules: leftJoules[index] ?? 0 });
  }
  return line;
};

/** The route of a race with the climb of each split. */
export interface RaceCourse {
  readonly route: SavedRoute;
  /** The climb of each split in metres, or `null` without a measured elevation. */
  readonly climbs: ReadonlyArray<number> | null;
}

/** The largest difference between a route and the race that it is for, as a share of the race. */
const COURSE_TOLERANCE = 0.03;

/** Tells if a route is as long as a race. */
export const hasRaceLength = (
  { distanceKm }: GoalRace,
  { distanceM }: Pick<SavedRoute, "distanceM">,
): boolean => Math.abs(distanceM - distanceKm * 1000) <= distanceKm * 1000 * COURSE_TOLERANCE;

/**
 * The course of a goal race: the route of the run that the runner planned on
 * the race day, when it is as long as the race. `null` without one.
 */
export const raceCourse = (
  race: GoalRace,
  runs: ReadonlyArray<ScheduledRun>,
  routes: ReadonlyArray<SavedRoute>,
): RaceCourse | null => {
  const ids = Arr.map(
    Arr.filter(runs, ({ date, status }) => date === race.date && status !== "skipped"),
    ({ routeId }) => routeId,
  );
  const distance = raceDistanceOf(race.distanceKm * 1000);
  return Option.getOrNull(
    Option.map(
      Arr.findFirst(routes, (route) => Arr.contains(ids, route.id) && hasRaceLength(race, route)),
      (route) => ({
        route,
        climbs:
          distance === null || route.elevation === null || route.elevation.source === "synthetic"
            ? null
            : climbPerPart(
                route.elevation,
                Arr.map(raceSplits(distance, race.distanceKm), ({ toKm }) => toKm * 1000),
              ),
      }),
    ),
  );
};

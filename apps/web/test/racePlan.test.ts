/** The rules of the race plan: which time the splits have, the W' along them, and the course. */
import { describe, expect, it } from "@effect/vitest";
import type { GoalRace } from "@leveret/contract/Plan";
import type { RacePrediction } from "@leveret/contract/Prediction";
import type { SavedRoute } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import {
  type RaceModel,
  raceBalanceLine,
  raceCourse,
  type RacePlan,
  racePlanOf,
} from "../src/app/racePlan.ts";
import { sampleRoute } from "./apiFake.ts";
import { plannedRun } from "./planFake.ts";

const RACE_DAY = "2027-03-07";

const goal = (targetSec: number, distanceKm = 21.0975): GoalRace => ({
  name: "City race",
  date: RACE_DAY,
  distanceKm,
  targetMinSec: targetSec,
  targetMaxSec: targetSec,
});

const predicted = (distanceM: number, seconds: number, powerWatts: number): RacePrediction => ({
  distanceM,
  seconds,
  lowSeconds: seconds * 0.97,
  highSeconds: seconds * 1.03,
  powerWatts,
  rangeSource: "published",
});

/** A runner with a half marathon of 1:40:00 at 270 W, a CP of 288 W and a W' of 18 kJ. */
const half: RaceModel = {
  cpWatts: 288,
  wPrimeJoules: 18_000,
  prediction: predicted(21_097.5, 6000, 270),
};

const planOf = (
  race: GoalRace,
  model: RaceModel | null,
  climbs: ReadonlyArray<number> | null = null,
): RacePlan => {
  const plan = racePlanOf(race, model, climbs);
  expect(plan).not.toBeNull();
  return plan ?? { verdict: "unknown", goal: EMPTY, target: EMPTY };
};
const EMPTY = { seconds: 0, splits: [], meanWatts: null, leftJoules: null, emptyAtM: null };

const total = (plan: RacePlan): number =>
  Arr.reduce(plan.target.splits, 0, (sum, split) => sum + split.seconds);

describe("racePlanOf", () => {
  it("has the splits of a goal that the runner can hold, with a W' at each end", () => {
    const plan = planOf(goal(5880), half);
    expect(plan.verdict).toBe("held");
    expect(total(plan)).toBeCloseTo(5880, 6);
    expect(Arr.map(plan.target.splits, ({ leftJoules }) => leftJoules)).toStrictEqual([
      18_000, 18_000, 18_000, 18_000,
    ]);
    expect(plan.target.emptyAtM).toBeNull();
  });

  it("has the splits of the predicted time when the W' is empty before the finish", () => {
    const plan = planOf(goal(5100), half);
    expect(plan.verdict).toBe("empty");
    expect(plan.goal.meanWatts).toBeGreaterThan(288);
    expect(plan.goal.leftJoules).toBe(0);
    expect(plan.goal.emptyAtM).toBeGreaterThan(0);
    expect(plan.goal.emptyAtM).toBeLessThan(21_100);
    expect(plan.target.seconds).toBe(6000);
    expect(plan.target.emptyAtM).toBeNull();
  });

  it("does not give the splits of a goal outside the range, also when the W' lasts", () => {
    const plan = planOf(goal(5700), half);
    expect(plan.goal.emptyAtM).toBeNull();
    expect(plan.verdict).toBe("faster");
    expect(plan.target.seconds).toBe(6000);
  });

  it("holds a goal that equals the shown fast end of the range", () => {
    const prediction = { ...half.prediction, lowSeconds: 5820.4 };
    expect(planOf(goal(5820), { ...half, prediction }).verdict).toBe("held");
  });

  it("gives the time that the W' holds when it does not hold the predicted time", () => {
    const short: RaceModel = {
      cpWatts: 288,
      wPrimeJoules: 6000,
      prediction: predicted(5000, 1200, 300),
    };
    const plan = planOf(goal(1190, 5), short);
    expect(plan.verdict).toBe("empty");
    expect(plan.target.seconds).toBeGreaterThan(1200);
    expect(plan.target.emptyAtM).toBeNull();
    // The time is a whole number of seconds, so at most the work of one second is left.
    expect(plan.target.leftJoules).toBeLessThan(plan.target.meanWatts ?? 0);
  });

  it("has a target in whole seconds that the W' holds", () => {
    const short: RaceModel = {
      cpWatts: 288,
      wPrimeJoules: 6000,
      prediction: predicted(5000, 1200, 300),
    };
    const { target } = planOf(goal(1190, 5), short);
    expect(Number.isInteger(target.seconds)).toBe(true);
    expect(target.emptyAtM).toBeNull();
    // One second less is too fast, so the target is the shortest one.
    const faster = { ...short.prediction, seconds: target.seconds - 1 };
    const economy = 5000 / 1200 / 300;
    const atFaster = planOf(goal(1190, 5), {
      ...short,
      prediction: { ...faster, powerWatts: 5000 / faster.seconds / economy },
    });
    expect(atFaster.target.seconds).toBe(target.seconds);
  });

  it("has the shown seconds of a predicted time with a fraction", () => {
    const model = { ...half, prediction: predicted(21_097.5, 6000.4, 270) };
    expect(planOf(goal(5100), model).target.seconds).toBe(6000);
  });

  it.each([20.9, 21.0975, 21.2])("ends the splits of a race of %s km at its finish", (km) => {
    const { target } = planOf(goal(6000, km), half);
    expect(Arr.reduce(target.splits, 0, (sum, { metres }) => sum + metres)).toBeCloseTo(
      km * 1000,
      6,
    );
    expect(target.splits[target.splits.length - 1]?.toKm).toBe(km);
  });

  it("judges by the range only without a fitted W'", () => {
    const model = { ...half, wPrimeJoules: null };
    expect(planOf(goal(5880), model).verdict).toBe("held");
    const plan = planOf(goal(5100), model);
    expect(plan.verdict).toBe("faster");
    expect(plan.goal.emptyAtM).toBeNull();
    expect(plan.target.leftJoules).toBeNull();
  });

  it("has times and no power without a model", () => {
    const plan = planOf(goal(5100), null);
    expect(plan.verdict).toBe("unknown");
    expect(total(plan)).toBeCloseTo(5100, 6);
    expect(plan.target.meanWatts).toBeNull();
    expect(Arr.every(plan.target.splits, ({ watts }) => watts === null)).toBe(true);
  });

  it("has no plan for a length without splits", () => {
    expect(racePlanOf(goal(3600, 15), half, null)).toBeNull();
  });
});

describe("raceBalanceLine", () => {
  it("goes through the W' of each split end and through the empty point", () => {
    const { goal: race } = planOf(goal(5100), half);
    const line = raceBalanceLine(race, half);
    expect(line[0]).toStrictEqual({ atM: 0, joules: 18_000 });
    for (const { toKm, leftJoules } of race.splits) {
      const point = Arr.filter(line, ({ atM }) => Math.abs(atM - toKm * 1000) < 0.001)[0];
      expect(point?.joules).toBeCloseTo(leftJoules ?? -1, 3);
    }
    const empty = Arr.filter(line, ({ joules }) => joules <= 0)[0];
    expect(empty?.atM).toBeCloseTo(race.emptyAtM ?? -1, 3);
  });

  it("is empty without a W'", () => {
    const model = { ...half, wPrimeJoules: null };
    expect(raceBalanceLine(planOf(goal(5880), model).target, model)).toStrictEqual([]);
  });
});

describe("raceCourse", () => {
  const course: SavedRoute = {
    ...sampleRoute,
    id: "route_race",
    distanceM: 21_150,
    elevation: {
      source: "file",
      distanceM: [0, 5000, 10_000, 15_000, 21_100],
      elevationM: [0, 10, 0, 20, 20],
    },
  };
  const onRaceDay = plannedRun("race-run", RACE_DAY, "easy", { routeId: "route_race" });

  it("is the route of the race day with the climb of each split", () => {
    const found = raceCourse(goal(6000), [onRaceDay], [sampleRoute, course]);
    expect(found?.route.id).toBe("route_race");
    expect(Arr.map(found?.climbs ?? [], Math.round)).toStrictEqual([10, 0, 20, 0]);
  });

  it("is absent on another day, for a skipped run and for another length", () => {
    const race = goal(6000);
    const absent = (run: typeof onRaceDay, route = course) => raceCourse(race, [run], [route]);
    expect(absent({ ...onRaceDay, date: "2027-03-06" })).toBeNull();
    expect(absent({ ...onRaceDay, status: "skipped" })).toBeNull();
    expect(absent(onRaceDay, { ...course, distanceM: 10_000 })).toBeNull();
  });

  it("has no climb without measured elevation", () => {
    const climbsOf = (elevation: SavedRoute["elevation"]) =>
      raceCourse(goal(6000), [onRaceDay], [{ ...course, elevation }])?.climbs;
    expect(climbsOf(null)).toBeNull();
    expect(
      climbsOf({ source: "synthetic", distanceM: [0, 21_100], elevationM: [0, 50] }),
    ).toBeNull();
  });
});

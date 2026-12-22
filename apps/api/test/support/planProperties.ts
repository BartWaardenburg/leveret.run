/**
 * The rules that each plan keeps, whatever the runner does. `problemsOf` lives
 * through the plan of one random runner and gives each rule that it breaks.
 */
import type { PlanAdaptation } from "@leveret/contract/Plan";
import { MAX_FOUR_WEEK_RISE, MAX_WEEKLY_RISE } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import {
  type Behavior,
  dateOf,
  type DoneRun,
  freeRun,
  type Generation,
  MONDAY,
  type SimulatedRunner,
  simulate,
} from "./planSimulator.ts";

const TOLERANCE = 0.01;

/** The same numbers for the same seed: a linear congruential generator. */
const randomOf = (seed: number): (() => number) => {
  let state = seed * 7919 + 1;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
};

interface Dice {
  readonly int: (low: number, high: number) => number;
  readonly chance: (share: number) => boolean;
  readonly pick: <Value>(values: Arr.NonEmptyReadonlyArray<Value>) => Value;
}

const diceOf = (seed: number): Dice => {
  const next = randomOf(seed);
  const int: Dice["int"] = (low, high) => low + Math.floor(next() * (high - low + 1));
  return {
    int,
    chance: (share) => next() < share,
    pick: (values) => values[int(0, values.length - 1)] ?? values[0],
  };
};

const RUN_DAYS: Arr.NonEmptyReadonlyArray<ReadonlyArray<number>> = [
  [1, 3, 6],
  [0, 2, 4],
  [1, 3, 5, 6],
  [1, 2, 3, 5, 6],
  [0, 1, 2, 3, 5, 6],
];

/** The longest long run by race distance. */
const CAPS = new Map([
  [5000, 14],
  [10_000, 18],
  [21_097.5, 24],
  [42_195, 32],
]);

const randomRunner = ({ int, pick }: Dice): SimulatedRunner => ({
  weeks: int(6, 40),
  distanceM: pick([5000, 10_000, 21_097.5, 42_195]),
  weekdays: pick(RUN_DAYS),
  load: pick([0, int(60, 200), int(200, 450), int(300, 600)]),
  speedMps: int(22, 45) / 10,
});

/** What a runner sees of a plan from a day on. */
const shapeFrom = ({ plan }: Generation, from: number): unknown =>
  Arr.map(
    Arr.filter(plan.weeks, ({ start }) => start + 7 > from),
    ({ fitnessRise: _rise, runs, ...week }) => [
      week,
      Arr.map(
        Arr.filter(runs, ({ day }) => day >= from),
        ({ day, slot, templateId, values }) => [day, slot, templateId, values],
      ),
    ],
  );

const isSamePlan = (first: Generation, later: Generation): boolean =>
  Equal.equals(shapeFrom(first, MONDAY + later.day), shapeFrom(later, MONDAY + later.day));

/** The 14 days that start with the first run after 14 days or more without one. */
const easyDaysOf = (days: ReadonlyArray<number>): ReadonlySet<number> => {
  const sorted = Arr.sort(Arr.dedupe(days), Order.Number);
  return new Set(
    Arr.flatMap(sorted, (day, index) =>
      day - (sorted[index - 1] ?? day) > 14 ? Arr.makeBy(14, (after) => day + after) : [],
    ),
  );
};

const isHard = ({ slot }: { readonly slot: string }): boolean => Str.includes(":q")(slot);
const isLong = ({ slot }: { readonly slot: string }): boolean => Str.includes(":long")(slot);

type Check = readonly [name: string, isBroken: boolean];

const shareChecks = ({ plan }: Generation, distanceM: number): ReadonlyArray<Check> => {
  const isAbove = (isKind: typeof isHard, share: number): boolean =>
    Arr.some(plan.weeks, ({ loadBudget, runs }) =>
      Arr.some(runs, (run) => isKind(run) && run.load > loadBudget * share + TOLERANCE),
    );
  return [
    ["cap", Arr.some(plan.weeks, ({ longRunKm }) => longRunKm > (CAPS.get(distanceM) ?? 0))],
    ["share of a long run", isAbove(isLong, 0.5)],
    ["share of a hard run", isAbove(isHard, 0.3)],
  ];
};

const breakChecks = ({ input, plan, today, week }: Generation): ReadonlyArray<Check> => {
  const runs = Arr.flatMap(plan.weeks, (each) => each.runs);
  const trained = Arr.filter(input.trainedDays, (day) => day < input.today);
  const easy = easyDaysOf([...trained, ...Arr.map(runs, ({ day }) => day)]);
  const isEasyToday = easyDaysOf([...trained, input.today]).has(input.today);
  const isOpenToday = !Arr.some(week.runs, ({ day }) => day === input.today);
  return [
    ["hard run after a break", Arr.some(runs, (run) => isHard(run) && easy.has(run.day))],
    [
      "hard run of today after a break",
      isEasyToday && isOpenToday && Arr.some(today().candidates, ({ rule }) => rule === "T5"),
    ],
  ];
};

const fitnessChecks = ({ input, plan }: Generation): ReadonlyArray<Check> => {
  const isLimited = input.firstRunDay === null || input.today - input.firstRunDay >= 70;
  const rises = Arr.map(plan.weeks, ({ fitnessRise }) => fitnessRise);
  const riseOver = (from: number, to: number): number =>
    Arr.reduce(rises.slice(from, to), 0, (sum, rise) => sum + rise);
  return [
    [
      "rise of fitness",
      isLimited &&
        Arr.some(
          plan.weeks,
          ({ fitnessRise, runs }, index) =>
            runs.length > 0 &&
            (fitnessRise > MAX_WEEKLY_RISE + TOLERANCE ||
              (index >= 3 && riseOver(index - 3, index + 1) > MAX_FOUR_WEEK_RISE + TOLERANCE)),
        ),
    ],
  ];
};

/** The limits that one generation keeps. */
const limitProblems = (generation: Generation, distanceM: number): ReadonlyArray<string> => {
  const { day, plan } = generation;
  const checks: ReadonlyArray<Check> = [
    ...shareChecks(generation, distanceM),
    ...breakChecks(generation),
    ...fitnessChecks(generation),
    ["store", plan.course.weeks.length > plan.weeks.length + 1 || plan.course.full.length > 52],
    [
      "number",
      !Arr.every(plan.course.full, (week) =>
        Arr.every([week.load, week.planned, week.longKm], Number.isFinite),
      ),
    ],
  ];
  return Arr.flatMap(checks, ([name, isBroken]) =>
    isBroken ? [`${name} on day ${String(day)}`] : [],
  );
};

/** No taper or race week asks for more than the taper week before it. An illness lowers only its own week. */
const taperProblems = (generations: ReadonlyArray<Generation>): ReadonlyArray<string> => {
  const mondays = Arr.filter(generations, ({ day }) => day % 7 === 0);
  return Arr.flatMap(mondays, ({ day, week }, index) => {
    const before = mondays[index - 1];
    const isFull = Arr.some(
      before?.plan.course.weeks ?? [],
      ({ factor, start }) => start === before?.week.start && factor === 1,
    );
    return before !== undefined &&
      isFull &&
      before.week.phase === "taper" &&
      week.loadBudget > before.week.loadBudget
      ? [`taper on day ${String(day)}`]
      : [];
  });
};

/** What a generation asks for in the week of today, before the limits of fitness. */
const askedNow = ({ input, plan }: Generation): number =>
  Arr.reduce(plan.course.weeks, 0, (found, { asked, start }) =>
    start <= input.today && start + 7 > input.today ? asked : found,
  );

/** The runs of weeks with a load, on the run days of the runner. */
const runsOfWeeks = (
  { speedMps, weekdays }: SimulatedRunner,
  loads: ReadonlyArray<number>,
): ReadonlyArray<DoneRun> =>
  Arr.flatMap(loads, (load, week) =>
    load === 0
      ? []
      : Arr.map(weekdays, (weekday) => {
          const each = load / weekdays.length;
          return freeRun(week * 7 + weekday, each, (each * 60 * speedMps) / 1000);
        }),
  );

/** What the plan asks for on the Monday after weeks with a load that does not depend on it. */
const askedAfter = (
  runner: SimulatedRunner,
  loads: ReadonlyArray<number>,
  behavior: Partial<Behavior>,
): number => {
  const until = loads.length * 7;
  return askedNow(
    Arr.lastNonEmpty(
      simulate(runner, {
        shareOf: () => 0,
        isRebuiltOn: (day) => day === until,
        extra: runsOfWeeks(runner, loads),
        until,
        ...behavior,
      }),
    ),
  );
};

const adaptationFrom = ({ pick }: Dice, first: number, last: number): PlanAdaptation => ({
  id: "a",
  kind: pick(["illness", "vacation", "missed_week"]),
  startDate: dateOf(first),
  endDate: dateOf(last),
  capacityPct: pick([0, 40, 70]),
});

/** More training never gives less, and the way to a day does not change its plan. */
const orderProblems = (dice: Dice, runner: SimulatedRunner): ReadonlyArray<string> => {
  const { chance, int, pick } = dice;
  // The second taper week also reads what the first one asked for, so the loads end before it.
  const weeks = int(1, Math.min(14, runner.weeks - 3));
  const until = weeks * 7;
  const loads = Arr.makeBy(
    weeks,
    () => pick([0, 0, 0.3, 0.49, 0.5, 0.7, 0.9, 1, 1.1, 1.4]) * Math.max(runner.load, 100),
  );
  const changed = int(0, weeks - 1);
  const added = int(5, 200);
  const more = Arr.map(loads, (load, week) => (week === changed ? load + added : load));
  const adaptations = chance(0.5)
    ? [adaptationFrom(dice, int(0, until), int(until, until + 10))]
    : [];
  const adapted = { adaptationsOn: () => adaptations };
  const asked = askedAfter(runner, loads, adapted);
  const onAnotherWay = askedAfter(runner, loads, {
    extra: Arr.map(runsOfWeeks(runner, loads), (run) => ({
      ...run,
      knownFrom: chance(0.3) ? int(run.day - MONDAY, until) : run.day - MONDAY,
    })),
    isRebuiltOn: (day) => day === until || chance(0.3),
    adaptationsOn: (day) => (day > until - 5 ? adaptations : []),
  });
  return [
    ...(askedAfter(runner, more, adapted) < asked ? ["more training gives less"] : []),
    ...(onAnotherWay === asked ? [] : ["the way changes the plan"]),
  ];
};

/** Each rule that the plan of a random runner breaks. */
export const problemsOf = (seed: number): ReadonlyArray<string> => {
  const dice = diceOf(seed);
  const runner = randomRunner(dice);
  const isRebuiltOn = (day: number): boolean => day % 7 === 0 || dice.chance(0.1);
  const start = dice.int(0, runner.weeks * 7 - 30);
  const adaptations = dice.chance(0.4)
    ? [adaptationFrom(dice, start, start + dice.int(0, 24))]
    : [];
  const from = dice.chance(0.3) ? dice.int(1, 6) : 0;
  const [first, ...later] = simulate(runner, {
    shareOf: () => 1,
    isRebuiltOn,
    adaptationsOn: () => adaptations,
    from,
  });
  const shares = Arr.makeBy(runner.weeks, () => dice.pick([0, 0, 0.4, 0.55, 0.7, 0.85, 1, 1, 1]));
  const generations = simulate(runner, {
    shareOf: (week) => shares[week] ?? 1,
    isRebuiltOn,
    adaptationsOn: (day) => (day > start + 3 ? adaptations : []),
    change: (day, runs) =>
      dice.chance(0.05) ? [...runs, freeRun(day, 40, 7, day + dice.int(0, 20))] : runs,
  });
  return [
    ...Arr.flatMap(later, (each) =>
      isSamePlan(first, each) ? [] : [`another plan on day ${String(each.day)}`],
    ),
    ...Arr.flatMap([first, ...generations], (each) => limitProblems(each, runner.distanceM)),
    ...taperProblems(generations),
    ...orderProblems(dice, runner),
  ];
};

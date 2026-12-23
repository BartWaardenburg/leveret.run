/**
 * A runner who lives through a plan day by day. The simulator gives the real
 * input functions of the API the state that the store would hold, without a
 * database, so thousands of generations take seconds.
 */
import { GENERATION_RULES_VERSION } from "@leveret/contract/Generation";
import type { PlanAdaptation } from "@leveret/contract/Plan";
import type { StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { formatEpochDayToIsoDate } from "@leveret/models/IsoDate";
import {
  type BuiltPlan,
  buildPlan,
  type GeneratedRun,
  type GeneratedWeek,
  type PlanInput,
  suggestToday,
  type TodaySuggestion,
} from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import {
  HISTORY_DAYS,
  planInputOf,
  todayInputOf,
  type TrainingRun,
  type TrainingState,
} from "../../src/plan/generate.ts";

/** Monday 2026-12-21, the first day of each simulated plan. */
export const MONDAY = 20_808;

export const dateOf = (day: number): string => formatEpochDayToIsoDate(MONDAY + day);

interface Race {
  /** The race is on the Sunday of this week, counted from 1. */
  readonly weeks: number;
  readonly distanceM: number;
}

/** A runner with the same training in each of the 40 weeks before the plan. */
export interface SimulatedRunner extends Race {
  readonly weekdays: ReadonlyArray<number>;
  /** The load of a week before the plan. 0 for a new runner. */
  readonly load: number;
  readonly speedMps: number;
}

/** A run that the runner did. */
export interface DoneRun extends TrainingRun {
  /** The day of the plan on which the store gets the run. A recording can arrive late. */
  readonly knownFrom: number;
  readonly template: Pick<GeneratedRun, "templateId" | "values"> | null;
}

/** What the runner does. Each day counts from 0, the first Monday of the plan. */
export interface Behavior {
  /** The part of a planned run that the runner does. 0 is no run. */
  readonly shareOf: (week: number, run: GeneratedRun) => number;
  readonly isRebuiltOn?: (day: number) => boolean;
  readonly adaptationsOn?: (day: number) => ReadonlyArray<PlanAdaptation>;
  readonly raceOn?: (day: number) => Race;
  /** Changes the runs of a day, for example a late recording. */
  readonly change?: (day: number, runs: ReadonlyArray<DoneRun>) => ReadonlyArray<DoneRun>;
  /** Runs that are in the store without a plan. */
  readonly extra?: ReadonlyArray<DoneRun>;
  /** The day of the first generation. */
  readonly from?: number;
  /** The last day. */
  readonly until?: number;
}

/** One generation. */
export interface Generation {
  readonly day: number;
  readonly input: PlanInput;
  readonly plan: BuiltPlan;
  /** The week of today. */
  readonly week: GeneratedWeek;
  readonly today: () => TodaySuggestion;
  /** The suggestion for a runner who removed the runs of the plan. */
  readonly todayWithoutRuns: () => TodaySuggestion;
}

/** A run without a plan. */
export const freeRun = (
  day: number,
  load: number,
  km: number,
  knownFrom: number = day,
): DoneRun => ({
  day: MONDAY + day,
  load,
  durationSec: load * 60,
  distanceM: km * 1000,
  family: "easy",
  slot: null,
  knownFrom,
  template: null,
});

const earlierRuns = ({ load, speedMps, weekdays }: SimulatedRunner): ReadonlyArray<DoneRun> =>
  load === 0
    ? []
    : Arr.flatMap(Arr.range(-40, -1), (week) =>
        Arr.map(weekdays, (weekday): DoneRun => {
          const each = load / weekdays.length;
          return {
            ...freeRun(week * 7 + weekday, each, (each * 60 * speedMps) / 1000),
            family: weekday === weekdays.at(-1) ? "long" : "easy",
          };
        }),
      );

/** `20808:long` with the Monday as a date. */
const dateSlot = (slot: string): string => {
  const [monday, name = ""] = Str.split(slot, ":");
  return `${formatEpochDayToIsoDate(Number(monday))}:${name}`;
};

type Slotted = TrainingState["scheduled"][number] & { readonly slot: string };

const scheduledRun = (
  { day, slot, templateId, values, workout }: GeneratedRun,
  status: StoredScheduledRun["status"],
): Slotted => ({
  slot: dateSlot(slot),
  run: {
    id: slot,
    date: formatEpochDayToIsoDate(day),
    source: { type: "template", templateId, values },
    workout,
    status,
    origin: "plan",
    revision: 1,
    updatedAt: 0,
    changeSeq: 0,
  },
});

const stateOf = (
  runner: SimulatedRunner,
  {
    day,
    race,
    runs,
    scheduled,
    usedSlots,
    ...plan
  }: {
    readonly day: number;
    readonly race: Race;
    readonly runs: ReadonlyArray<DoneRun>;
    readonly scheduled: ReadonlyArray<Slotted>;
    readonly usedSlots: ReadonlyArray<string>;
    readonly adaptations: ReadonlyArray<PlanAdaptation>;
    readonly generation: NonNullable<TrainingState["plan"]>["generation"];
    readonly weeks: ReadonlyArray<GeneratedWeek>;
  },
): TrainingState => ({
  context: {
    timeZone: "UTC",
    today: dateOf(day),
    cpWatts: 270,
    cpSource: "pod",
    speedMps: runner.speedMps,
  },
  today: MONDAY + day,
  wPrimeJoules: 18_000,
  unreadable: [],
  plan: {
    goalRace: {
      name: "Race",
      date: dateOf(race.weeks * 7 - 1),
      distanceKm: race.distanceM / 1000,
      targetMinSec: 1,
      targetMaxSec: 2,
    },
    blockWeeks: Arr.map(plan.weeks, ({ start, ...week }) => ({
      ...week,
      startDate: formatEpochDayToIsoDate(start),
    })),
    adaptations: plan.adaptations,
    updatedAt: 0,
    changeSeq: 0,
    revision: 1,
    generation: plan.generation,
  },
  dailyLoads: Arr.map(runs, ({ day: each, load }) => ({
    date: formatEpochDayToIsoDate(each),
    load,
  })),
  // The store reads the runs of the last weeks, or those since the start of the course.
  runs: Arr.filter(
    runs,
    (run) =>
      run.day >=
      Math.min(MONDAY + day - HISTORY_DAYS, plan.generation?.course?.startMonday ?? MONDAY + day) -
        1,
  ),
  history: Arr.flatMap(runs, ({ day: each, template }) =>
    template === null ? [] : [{ ...template, day: each, inTargetShare: null }],
  ),
  scheduled,
  slots: Arr.dedupe([...usedSlots, ...Arr.map(scheduled, ({ slot }) => slot)]),
});

const byDay = Order.mapInput(Order.Number, ({ day }: DoneRun) => day);

/** Lives from the first Monday to a day, and gives each generation on the way. */
export const simulate = (
  runner: SimulatedRunner,
  behavior: Behavior,
): Arr.NonEmptyReadonlyArray<Generation> => {
  const {
    adaptationsOn = () => [],
    change = (_, runs) => runs,
    extra = [],
    from = 0,
    isRebuiltOn = (day) => day % 7 === 0,
    raceOn = () => runner,
    shareOf,
    until = runner.weeks * 7 - 1,
  } = behavior;
  let done: ReadonlyArray<DoneRun> = [...earlierRuns(runner), ...extra];
  let past: ReadonlyArray<Slotted> = [];
  let open: ReadonlyArray<GeneratedRun> = [];
  let last: Pick<Parameters<typeof stateOf>[1], "generation" | "weeks"> = {
    generation: null,
    weeks: [],
  };

  const generate = (day: number): Generation => {
    const race = raceOn(day);
    const monday = dateOf(day - (day % 7));
    const known = {
      day,
      race,
      runs: Arr.sort(
        Arr.filter(done, ({ knownFrom }) => knownFrom <= day),
        byDay,
      ),
      usedSlots: Arr.map(past, ({ slot }) => slot),
      adaptations: adaptationsOn(day),
    };
    const recent = Arr.filter(past, ({ run, slot }) => run.date >= monday || slot >= monday);
    const state = stateOf(runner, {
      ...known,
      ...last,
      scheduled: [...recent, ...Arr.map(open, (run) => scheduledRun(run, "planned"))],
    });
    const goal = { day: MONDAY + race.weeks * 7 - 1, distanceM: race.distanceM };
    const input = planInputOf(state, goal, {
      cpWatts: 270,
      wPrimeJoules: 18_000,
      speedMps: runner.speedMps,
    });
    const plan = Effect.runSync(buildPlan(input));
    last = {
      weeks: plan.weeks,
      generation: {
        generatedAt: 0,
        rulesVersion: GENERATION_RULES_VERSION,
        revision: 1,
        day: dateOf(day),
        firstMonday: formatEpochDayToIsoDate(input.firstMonday),
        raceDate: dateOf(race.weeks * 7 - 1),
        raceDistanceKm: race.distanceM / 1000,
        adaptations: known.adaptations,
        course: plan.course,
      },
    };
    open = Arr.flatMap(plan.weeks, ({ runs }) => runs);
    const after = stateOf(runner, {
      ...known,
      ...last,
      scheduled: [...recent, ...Arr.map(open, (run) => scheduledRun(run, "planned"))],
    });
    const [week] = plan.weeks;
    if (week === undefined) {
      return Effect.runSync(Effect.die("A plan has a week for each day before its race."));
    }
    return {
      day,
      input,
      plan,
      week,
      today: () => Effect.runSync(suggestToday(todayInputOf(after, MONDAY + day))),
      todayWithoutRuns: () =>
        Effect.runSync(suggestToday(todayInputOf({ ...after, scheduled: [] }, MONDAY + day))),
    };
  };

  const live = (day: number): void => {
    const ofToday = Arr.filter(open, (run) => run.day === MONDAY + day);
    for (const run of ofToday) {
      const share = shareOf(Math.floor(day / 7), run);
      const entry = scheduledRun(run, share > 0 ? "done" : "planned");
      past = [...past, entry];
      if (share > 0) {
        done = [
          ...done,
          {
            day: run.day,
            load: run.load * share,
            durationSec: (run.totals.seconds ?? 0) * share,
            distanceM: (run.totals.distanceM ?? 0) * share,
            family: run.workout.family ?? null,
            slot: entry.slot,
            knownFrom: day,
            template: { templateId: run.templateId, values: run.values },
          },
        ];
      }
    }
    done = change(day, done);
    open = Arr.filter(open, (run) => run.day > MONDAY + day);
  };

  const generations: Arr.NonEmptyArray<Generation> = [generate(from)];
  live(from);
  for (const day of until <= from ? [] : Arr.range(from + 1, until)) {
    if (isRebuiltOn(day)) {
      generations.push(generate(day));
    }
    live(day);
  }
  return generations;
};

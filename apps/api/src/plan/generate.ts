/**
 * The input of the generation rules from the stored training of a runner, and
 * the difference between the stored and the generated runs
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */
import type { PlanRun } from "@leveret/contract/Generation";
import type { StoredScheduledRun, WorkoutSource } from "@leveret/contract/ScheduledRuns";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import { computeFitnessSeries, type DailyFitnessPoint } from "@leveret/models/Fitness";
import { formatEpochDayToIsoDate, parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import { DAYS_PER_WEEK, hasShortHistory, MIN_START_LOAD } from "@leveret/models/PlanLoad";
import {
  type GeneratedRun,
  type GenerationRunner,
  type KeptRun,
  mondayOf,
  type PlanInput,
  type RecordedRun,
  RUN_DAY_WEEKS,
  type TemplateRun,
  type TodayInput,
  usualRunDays,
} from "@leveret/workouts";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { PlanRecord } from "../userStore/plan.ts";
import type { PlanContext } from "../userStore/schema.ts";

/** The days of history that the run days need. */
export const HISTORY_DAYS = (RUN_DAY_WEEKS + 1) * DAYS_PER_WEEK;

/** The days that count as recent runs and for the longest run. */
const RECENT_DAYS = 28;

/** The load of a planned run without a known load: an easy run of about 70 minutes. A choice. */
const UNKNOWN_LOAD = 60;

/** The load of one hour from which a run without a family counts as hard. A choice. */
const HARD_LOAD_PER_HOUR = 75;

/** The time from which a run counts as long. */
const LONG_SECONDS = 90 * 60;

/** A recorded run of the last weeks. */
export interface TrainingRun {
  readonly day: number;
  readonly load: number;
  readonly durationSec: number;
  readonly distanceM: number;
  /** The family of the run, else the family of its scheduled workout. */
  readonly family: WorkoutFamily | null;
  /** The slot of the plan that the run filled. */
  readonly slot: string | null;
}

/** A scheduled run with the slot of the plan that it fills. */
export interface SlottedRun {
  readonly run: StoredScheduledRun;
  /** `<Monday>:<name>`, for example `2026-12-21:long`. `null` for a run of the runner. */
  readonly slot: string | null;
}

/** What the store knows of the training of a runner. */
export interface TrainingState {
  readonly context: PlanContext;
  readonly today: number;
  readonly wPrimeJoules: number | null;
  readonly plan: PlanRecord | null;
  /** The load of each day with a run, from the first run on. */
  readonly dailyLoads: ReadonlyArray<{ readonly date: string; readonly load: number }>;
  readonly runs: ReadonlyArray<TrainingRun>;
  readonly history: ReadonlyArray<TemplateRun>;
  /** The scheduled runs from the Monday of this week on. */
  readonly scheduled: ReadonlyArray<SlottedRun>;
}

const isHardFamily = (family: WorkoutFamily | null): boolean =>
  family === "reps" || family === "steady_hard" || family === "test";

/**
 * Tells if a slot holds the long run or a hard run of its week. A run keeps
 * that place when it is short, or when the runner changes its workout.
 */
const isLongSlot = (slot: string | null): boolean => slot !== null && Str.includes(":long")(slot);
const isHardSlot = (slot: string | null): boolean => slot !== null && Str.includes(":q")(slot);

const isHardRun = (family: WorkoutFamily | null, slot: string | null): boolean =>
  isHardSlot(slot) || isHardFamily(family);

const isLongRun = (family: WorkoutFamily | null, slot: string | null, seconds: number): boolean =>
  isLongSlot(slot) || family === "long" || seconds >= LONG_SECONDS;

const epochDayOf = (date: string): number => parseIsoDateToEpochDay(date) ?? 0;

const toRecorded = ({ day, durationSec, family, load, slot }: TrainingRun): RecordedRun => ({
  day,
  load,
  isHard:
    isHardRun(family, slot) ||
    (family === null && durationSec > 0 && load / (durationSec / 3600) >= HARD_LOAD_PER_HOUR),
  isLong: isLongRun(family, slot, durationSec),
});

/** Tells if a scheduled run is still to come: planned for today or later, and not replaced by a run of today. */
const isToCome = (
  { runs, today }: TrainingState,
  { date, status }: StoredScheduledRun,
): boolean => {
  const day = epochDayOf(date);
  const ranToday = Arr.some(runs, (run) => run.day === today);
  return status === "planned" && (day > today || (day === today && !ranToday));
};

/** Tells if a generation can change or remove a scheduled run. */
export const isReplaceable = (state: TrainingState, run: StoredScheduledRun): boolean =>
  run.origin === "plan" && run.locked !== true && isToCome(state, run);

/** `2026-12-21:long` with the Monday as an epoch day. */
const toDaySlot = (slot: string): string => {
  const [monday, name = ""] = Str.split(slot, ":");
  return `${String(epochDayOf(monday))}:${name}`;
};

/** `20808:long` with the Monday as a date. */
const toDateSlot = (slot: string): string => {
  const [monday, name = ""] = Str.split(slot, ":");
  return `${formatEpochDayToIsoDate(Number(monday))}:${name}`;
};

/** The planned load and time of a run, with the choice of this file for an unknown load. */
const plannedEffort = (
  { workout }: StoredScheduledRun,
  { cpWatts, speedMps }: PlanContext,
): { readonly load: number; readonly seconds: number } => {
  const { load = UNKNOWN_LOAD, seconds = 0 } = plannedTotals(workout, cpWatts, speedMps);
  return { load, seconds };
};

/**
 * A scheduled run for the rules. A done run has its load in the recording,
 * and a run that the runner missed or skipped has none. A skipped run still
 * counts as the hard or the long run of its week.
 */
const toKept = (state: TrainingState, { run, slot }: SlottedRun): KeptRun => {
  const { family } = run.workout;
  const { load, seconds } = plannedEffort(run, state.context);
  const comes = isToCome(state, run);
  const isSkipped = run.status === "skipped";
  const counts = comes || isSkipped;
  return {
    day: epochDayOf(run.date),
    load: comes ? load : 0,
    isHard: counts && isHardRun(family, slot),
    isLong: counts && isLongRun(family, slot, seconds),
    isSkipped,
    ...(slot === null ? {} : { slot: toDaySlot(slot) }),
  };
};

const runnerOf = ({ context, wPrimeJoules }: TrainingState): GenerationRunner | null =>
  context.cpWatts === null
    ? null
    : { cpWatts: context.cpWatts, wPrimeJoules, speedMps: context.speedMps };

/** The fitness of each day to `lastDay`, with rest after the last load. */
const fitnessCurve = (
  loads: TrainingState["dailyLoads"],
  lastDay: number,
): ((day: number) => Pick<DailyFitnessPoint, "fitness" | "form">) => {
  const series = computeFitnessSeries([
    ...Arr.filter(loads, ({ date }) => epochDayOf(date) <= lastDay),
    { date: formatEpochDayToIsoDate(lastDay), load: 0 },
  ]);
  const first = lastDay - series.length + 1;
  return (day) => series[day - first] ?? { fitness: 0, form: 0 };
};

/** The history of a runner as the rules read it. */
interface LoadHistory {
  /** The first day with a load, or `null` with fewer than 2 full weeks since then. */
  readonly firstRunDay: number | null;
  /** The mean load of the last 2 to 4 full weeks, or `null` with a shorter history. */
  readonly meanWeeklyLoad: number | null;
  /** The weeks that give the number of run days. */
  readonly runDayWeeks: number;
}

/** The most and the fewest full weeks that give the mean load. */
const MEAN_LOAD_WEEKS = { min: 2, max: 4 } as const;

/**
 * Reads the full weeks between the first load and `monday`. A run without a
 * load does not start the history, because fitness still is 0 after it.
 */
const historyBefore = (loads: TrainingState["dailyLoads"], monday: number): LoadHistory => {
  const firstRunDay = Option.getOrNull(
    Option.map(
      Arr.findFirst(loads, ({ load }) => load > 0),
      ({ date }) => epochDayOf(date),
    ),
  );
  const fullWeeks =
    firstRunDay === null ? 0 : (monday - mondayOf(firstRunDay + DAYS_PER_WEEK - 1)) / DAYS_PER_WEEK;
  if (fullWeeks < MEAN_LOAD_WEEKS.min) {
    return { firstRunDay: null, meanWeeklyLoad: null, runDayWeeks: RUN_DAY_WEEKS };
  }
  const weeks = Math.min(MEAN_LOAD_WEEKS.max, fullWeeks);
  const recent = Arr.filter(loads, ({ date }) => {
    const day = epochDayOf(date);
    return day >= monday - weeks * DAYS_PER_WEEK && day < monday;
  });
  return {
    firstRunDay,
    meanWeeklyLoad: Arr.reduce(recent, 0, (total, { load }) => total + load) / weeks,
    runDayWeeks: Math.min(RUN_DAY_WEEKS, fullWeeks),
  };
};

const recentRunsOf = (
  runs: ReadonlyArray<TrainingRun>,
  day: number,
): { readonly recentRuns: number; readonly longestRunKm: number } => {
  const recent = Arr.filter(runs, (run) => run.day > day - RECENT_DAYS && run.day <= day);
  return {
    recentRuns: recent.length,
    longestRunKm: Math.max(0, ...Arr.map(recent, (run) => run.distanceM / 1000)),
  };
};

/** The race of a plan as the rules read it. */
interface PlanRace {
  readonly day: number;
  readonly distanceM: number;
}

/** The goal race of the stored plan. */
export const raceOf = ({ plan }: TrainingState): PlanRace | null =>
  plan === null || plan.goalRace === null
    ? null
    : { day: epochDayOf(plan.goalRace.date), distanceM: plan.goalRace.distanceKm * 1000 };

/**
 * The Monday of week 1. A plan for the same race keeps it, so its phases and
 * its deload weeks do not move with each generation.
 */
export const firstMondayOf = ({ plan, today }: TrainingState): number => {
  const generation = plan?.generation ?? null;
  const isSameRace =
    generation !== null &&
    generation.raceDate === plan?.goalRace?.date &&
    generation.raceDistanceKm === plan.goalRace.distanceKm;
  return isSameRace ? epochDayOf(generation.firstMonday) : mondayOf(today);
};

/** The input of `buildPlan`. */
export const planInputOf = (
  state: TrainingState,
  race: PlanRace,
  runner: GenerationRunner,
): PlanInput => {
  const { dailyLoads, history, plan, runs, scheduled, today } = state;
  const monday = mondayOf(today);
  const fitness = fitnessCurve(dailyLoads, monday - 1);
  const recorded = Arr.map(runs, toRecorded);
  const { firstRunDay, meanWeeklyLoad, runDayWeeks } = historyBefore(dailyLoads, monday);
  return {
    today,
    firstMonday: firstMondayOf(state),
    raceDay: race.day,
    raceDistanceM: race.distanceM,
    runner,
    weekEndFitness: Arr.map([4, 3, 2, 1], (back) =>
      Math.max(0, fitness(monday - 1 - (back - 1) * DAYS_PER_WEEK).fitness),
    ),
    meanWeeklyLoad,
    firstRunDay,
    ...recentRunsOf(runs, today),
    runDays: usualRunDays(
      Arr.map(recorded, (run) => run.day),
      Arr.map(
        Arr.filter(recorded, (run) => run.isLong),
        (run) => run.day,
      ),
      monday,
      runDayWeeks,
    ),
    recorded: Arr.filter(recorded, (run) => run.day >= monday - DAYS_PER_WEEK),
    kept: Arr.map(
      Arr.filter(scheduled, ({ run }) => !isReplaceable(state, run)),
      (entry) => toKept(state, entry),
    ),
    history,
    adaptations: plan?.adaptations ?? [],
  };
};

/** The load of a week without a plan: what keeps the fitness, or the mean load of a short history. */
const budgetWithoutPlan = (
  { firstRunDay, meanWeeklyLoad }: LoadHistory,
  monday: number,
  fitness: number,
): number => {
  const holding = fitness * DAYS_PER_WEEK;
  return Math.max(
    MIN_START_LOAD,
    hasShortHistory(firstRunDay, monday) ? (meanWeeklyLoad ?? holding) : holding,
  );
};

/** The input of `suggestToday`. A planned run between today and `day` counts as done. */
export const todayInputOf = (state: TrainingState, day: number): TodayInput => {
  const { context, dailyLoads, history, plan, runs, scheduled, today } = state;
  const monday = mondayOf(day);
  const kept = Arr.map(scheduled, (entry) => toKept(state, entry));
  const isExpected = (run: KeptRun): boolean =>
    run.day >= today && run.day < day && run.load > 0 && !run.isSkipped;
  const expected = Arr.filter(kept, isExpected);
  const curve = fitnessCurve(
    [
      ...dailyLoads,
      ...Arr.map(expected, (run) => ({ date: formatEpochDayToIsoDate(run.day), load: run.load })),
    ],
    day - 1,
  );
  const { fitness, form } = curve(day - 1);
  const week = Option.getOrNull(
    Arr.findFirst(plan?.blockWeeks ?? [], ({ startDate }) => epochDayOf(startDate) === monday),
  );
  const pastLoads = historyBefore(dailyLoads, mondayOf(today));
  const recorded = [...Arr.map(runs, toRecorded), ...expected];
  const { longestRunKm } = recentRunsOf(runs, day);
  return {
    day,
    runner: runnerOf(state),
    speedMps: context.speedMps,
    fitness,
    form,
    weekStartFitness: curve(monday - 1).fitness,
    // The limit over 4 weeks looks back from the last day of the week.
    fourWeeksBeforeFitness: curve(monday + DAYS_PER_WEEK - 1 - RECENT_DAYS).fitness,
    firstRunDay: pastLoads.firstRunDay,
    weekBudget: week?.loadBudget ?? budgetWithoutPlan(pastLoads, monday, fitness),
    phase: week?.phase ?? null,
    race: raceOf(state),
    planLongKm: week?.longRunKm ?? 0,
    longestRunKm,
    recentRuns: Arr.filter(recorded, (run) => run.day > day - RECENT_DAYS && run.day <= day).length,
    recorded,
    scheduled: Arr.filter(kept, (run) => !isExpected(run)),
    history,
    adaptations: plan?.adaptations ?? [],
  };
};

/** A generated run with its slot as the store holds it. */
export interface SlottedPlanRun {
  readonly slot: string;
  readonly date: string;
  readonly made: GeneratedRun;
}

/** The generated runs against the runs that a generation can change. */
export interface RunDifference {
  readonly added: ReadonlyArray<SlottedPlanRun>;
  readonly changed: ReadonlyArray<{
    readonly before: StoredScheduledRun;
    readonly after: SlottedPlanRun;
  }>;
  readonly removed: ReadonlyArray<StoredScheduledRun>;
}

/** The source of a generated run. */
export const sourceOf = ({ templateId, values }: GeneratedRun): WorkoutSource => ({
  type: "template",
  templateId,
  values,
});

const isSameRun = (stored: StoredScheduledRun, { date, made }: SlottedPlanRun): boolean =>
  stored.date === date &&
  Equal.equals(stored.source, sourceOf(made)) &&
  Equal.equals(stored.workout, made.workout);

/** Compares by slot, so a slot that stays keeps its identifier. */
export const differenceOf = (
  state: TrainingState,
  generated: ReadonlyArray<GeneratedRun>,
): RunDifference => {
  const stored = new Map(
    Arr.flatMap(state.scheduled, ({ run, slot }) =>
      slot !== null && isReplaceable(state, run) ? [[slot, run] as const] : [],
    ),
  );
  const next = Arr.map(generated, (made) => ({
    slot: toDateSlot(made.slot),
    date: formatEpochDayToIsoDate(made.day),
    made,
  }));
  const slots = new Set(Arr.map(next, (run) => run.slot));
  return {
    added: Arr.filter(next, ({ slot }) => !stored.has(slot)),
    changed: Arr.flatMap(next, (after) => {
      const before = stored.get(after.slot);
      return before === undefined || isSameRun(before, after) ? [] : [{ before, after }];
    }),
    removed: Arr.flatMap(state.scheduled, ({ run, slot }) =>
      isReplaceable(state, run) && (slot === null || !slots.has(slot)) ? [run] : [],
    ),
  };
};

/** A generated run in the answer. */
export const toPlanRun = (id: string, { date, made }: SlottedPlanRun): PlanRun => ({
  id,
  date,
  source: sourceOf(made),
  name: made.workout.name,
  family: made.workout.family,
  totals: made.totals,
});

/** A stored run of the plan in the answer. */
export const storedPlanRun = (
  run: StoredScheduledRun,
  { cpWatts, speedMps }: PlanContext,
): PlanRun => ({
  id: run.id,
  date: run.date,
  source: run.source,
  name: run.workout.name,
  family: run.workout.family,
  totals: plannedTotals(run.workout, cpWatts, speedMps),
});

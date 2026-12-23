/**
 * Suggests workouts for one day from the runs around it
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * The function reads no clock and no random source, so the same input gives
 * the same candidates. Each number in this file is a choice of Leveret.
 */
import type { PlanPhase } from "@leveret/contract/Plan";
import type { Workout } from "@leveret/contract/Workout";
import type { PlannedTotals } from "@leveret/contract/Workouts";
import type { Adaptation } from "@leveret/models/PlanAdaptation";
import { addableLoad, DAYS_PER_WEEK, hasShortHistory } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { instantiate } from "../catalogue/index.ts";
import { plannedTotals } from "../Totals.ts";
import { type Bench, type GenerationRunner, makeBench } from "./Bench.ts";
import { mondayOf, weekdayOf } from "./Calendar.ts";
import { limitNearRace, longRunCapKm } from "./LongRun.ts";
import {
  type DayMarks,
  dayMarks,
  hasNear,
  isActive,
  type KeptRun,
  type RecordedRun,
  unknownLoadShare,
} from "./Marks.ts";
import {
  halved,
  hardTemplates,
  lastDaysOf,
  nextValues,
  type TemplateChoice,
  type TemplateRun,
} from "./Progress.ts";
import {
  hardLoadLimit,
  hasBaseForHardRuns,
  illnessesOf,
  isPastBreaks,
  type Readiness,
  readinessOn,
} from "./Readiness.ts";

/** The rule of ADR 0011 that made a candidate. */
export type TodayRule = "T1" | "T2" | "T4" | "T5" | "T6" | "race-week";

/** The form below which a day is for recovery. */
const LOW_FORM = -25;

/** The most candidates for one day. */
const MAX_CANDIDATES = 3;

/** The hard runs in 7 days from which a day gets no hard run. */
const MAX_HARD_RUNS_PER_WEEK = 2;

/** The fewest days from a hard run to a hard run, and from a long run to a hard run. */
const HARD_GAP_DAYS = 3;
const NEXT_TO_LONG_DAYS = 2;

/** The fewest days from one long run to the next, also in the next week. */
const LONG_GAP_DAYS = 5;

/** The days before the race without a run, and the days before it without a hard or a long run. */
const REST_BEFORE_RACE_DAYS = 2;
const LAST_HARD_RUN_DAYS = 4;
const LAST_LONG_RUN_DAYS = 6;

const EASY_MINUTES = { min: 30, max: 75, afterHard: 40, raceWeek: 30 } as const;
const RECOVERY_MINUTES = 30;

/** The rise of the long run over the longest run of the last 4 weeks. */
const LONG_STEP_KM = 2;

/** The shortest long run of the catalogue. */
const MIN_LONG_KM = 10;

/** The race distance that caps a long run without a goal race: a half marathon. */
const DEFAULT_RACE_M = 21_097.5;

const SATURDAY = 5;

/** The goal race of the runner. */
export interface TodayRace {
  readonly day: number;
  readonly distanceM: number;
}

/** What a suggestion needs to know. Each day is an epoch day. */
export interface TodayInput {
  readonly day: number;
  /** `null` without a critical power. */
  readonly runner: GenerationRunner | null;
  /** The mean speed of the last 90 days. */
  readonly speedMps: number | null;
  /** The fitness and the form at the end of the day before. */
  readonly fitness: number;
  readonly form: number;
  /** The first day with a load, or `null` with fewer than 2 full weeks since then. */
  readonly firstRunDay: number | null;
  /** The fitness at the start of this week, and 28 days before its end. */
  readonly weekStartFitness: number;
  readonly fourWeeksBeforeFitness: number;
  /** The load for the whole week. */
  readonly weekBudget: number;
  /** The phase of the week, or `null` without a plan. */
  readonly phase: PlanPhase | null;
  readonly race: TodayRace | null;
  /** The long run of the plan week, or 0. */
  readonly planLongKm: number;
  readonly longestRunKm: number;
  /** The number of runs in the last 28 days. */
  readonly recentRuns: number;
  /** Each day with a run of the last 26 weeks, up to the day before `day`. */
  readonly trainedDays: ReadonlyArray<number>;
  /** The recorded runs of this week and of the 2 weeks before it. */
  readonly recorded: ReadonlyArray<RecordedRun>;
  /** The scheduled runs from the start of this week to 2 days after `day` or later. */
  readonly scheduled: ReadonlyArray<KeptRun>;
  readonly history: ReadonlyArray<TemplateRun>;
  readonly adaptations: ReadonlyArray<Adaptation>;
}

/** One suggested workout. */
export interface TodayCandidate extends TemplateChoice {
  readonly rule: TodayRule;
  readonly workout: Workout;
  readonly totals: PlannedTotals;
}

/** The suggestion for one day. */
export interface TodaySuggestion {
  /** The load that the week still has room for. `null` with a run of an unknown load in the week. */
  readonly loadLeft: number | null;
  readonly candidates: ReadonlyArray<TodayCandidate>;
}

/** A candidate before its load is known. */
interface Idea extends TemplateChoice {
  readonly rule: TodayRule;
}

const runsBetween = <Run extends { readonly day: number }>(
  runs: ReadonlyArray<Run>,
  first: number,
  last: number,
): ReadonlyArray<Run> => Arr.filter(runs, (run) => run.day >= first && run.day <= last);

/**
 * The load that the week can still get: below its budget and below the limits
 * of fitness. A short history has only the budget.
 */
const loadLeftOf = (input: TodayInput): number => {
  const monday = mondayOf(input.day);
  const runs = [...input.recorded, ...input.scheduled];
  const fixed = Arr.makeBy(DAYS_PER_WEEK, (weekday) =>
    Arr.reduce(
      runsBetween(runs, monday + weekday, monday + weekday),
      0,
      (total, run) => total + run.load,
    ),
  );
  const done = Arr.reduce(fixed, 0, (total, load) => total + load);
  if (hasShortHistory(input.firstRunDay, monday)) {
    return Math.max(0, input.weekBudget - done);
  }
  const addable = addableLoad(
    { weekStart: input.weekStartFitness, fourWeeksBefore: input.fourWeeksBeforeFitness },
    fixed,
  );
  return Math.max(0, Math.min(input.weekBudget - done, addable));
};

const daysToRace = ({ day, race }: TodayInput): number =>
  race === null || race.day < day ? Number.POSITIVE_INFINITY : race.day - day;

/** T0: the day has its run, the race is near, or an adaptation closes the day. */
const isRestDay = (input: TodayInput, marks: DayMarks): boolean => {
  const { day, recorded, scheduled } = input;
  const active = [...recorded, ...Arr.filter(scheduled, isActive)];
  return (
    marks.closed.has(day) ||
    daysToRace(input) <= REST_BEFORE_RACE_DAYS ||
    Arr.some(active, (run) => run.day === day)
  );
};

/** T2: the day after a hard or a long run, a low form, or a day of an adaptation. */
const isRecoveryDay = ({ day }: TodayInput, { form }: Readiness, marks: DayMarks): boolean =>
  form < LOW_FORM || marks.hard.has(day - 1) || marks.long.has(day - 1) || marks.easyOnly.has(day);

/** T3, and the base that a hard run needs. A planned hard or long run also keeps its distance. */
const canRunHard = (input: TodayInput, readiness: Readiness, marks: DayMarks): boolean => {
  const { adaptations, day, recentRuns, recorded, trainedDays } = input;
  const lastWeek = runsBetween(recorded, day - DAYS_PER_WEEK, day - 1);
  return (
    hasBaseForHardRuns({ ...readiness, recentRuns, weeksOfPlan: 0 }) &&
    isPastBreaks(trainedDays, illnessesOf(adaptations), day) &&
    Arr.filter(lastWeek, (run) => run.isHard).length < MAX_HARD_RUNS_PER_WEEK &&
    !hasNear(marks.hard, day, HARD_GAP_DAYS) &&
    !hasNear(marks.long, day, NEXT_TO_LONG_DAYS) &&
    daysToRace(input) >= LAST_HARD_RUN_DAYS
  );
};

/**
 * T4: a weekend day without a long run in the 6 days before it, in the rest of
 * the week and in the 4 days after it.
 */
const canRunLong = (input: TodayInput, marks: DayMarks): boolean => {
  const { day } = input;
  const lastDay = mondayOf(day) + DAYS_PER_WEEK - 1;
  return (
    weekdayOf(day) >= SATURDAY &&
    !Arr.some(Arr.range(day - DAYS_PER_WEEK + 1, lastDay), (near) => marks.long.has(near)) &&
    !hasNear(marks.long, day, LONG_GAP_DAYS) &&
    !hasNear(marks.hard, day, NEXT_TO_LONG_DAYS) &&
    daysToRace(input) >= LAST_LONG_RUN_DAYS
  );
};

/**
 * The long run of the plan week, else one step above the longest run of the
 * last 4 weeks. Near the race it is shorter, also without the weeks of a plan.
 */
const longIdeas = (input: TodayInput): ReadonlyArray<Idea> => {
  const { longestRunKm, planLongKm, race } = input;
  const cap = longRunCapKm(race?.distanceM ?? DEFAULT_RACE_M);
  const fullKm = Math.min(cap, Math.floor(longestRunKm) + LONG_STEP_KM);
  const km = limitNearRace(
    Math.min(cap, longestRunKm),
    planLongKm > 0 ? planLongKm : fullKm,
    daysToRace(input),
  );
  return km < MIN_LONG_KM ? [] : [{ rule: "T4", templateId: "long", values: { km } }];
};

/**
 * The phase of the day. The goal race alone tells the race week, so a plan
 * without weeks, or with the weeks of another race date, cannot hide or move it.
 */
const phaseOf = ({ day, phase, race }: TodayInput): PlanPhase | null => {
  if (race === null) {
    return phase;
  }
  if (race.day >= day && mondayOf(race.day) === mondayOf(day)) {
    return "race";
  }
  return phase === "race" ? null : phase;
};

/** T5 and T7: the templates of the phase with the values that follow from the last run of each. */
const hardIdeas = ({ day, history }: TodayInput, phase: PlanPhase | null): ReadonlyArray<Idea> =>
  Arr.map(hardTemplates(phase ?? "base", lastDaysOf(history)), (templateId) => {
    const values = nextValues(history, templateId, day);
    return { rule: "T5", templateId, values: phase === "taper" ? halved(values) : values };
  });

const easyIdea = (rule: TodayRule, minutes: number): Idea => ({
  rule,
  templateId: "easy",
  values: { minutes },
});

const recoveryIdea = (rule: TodayRule): Idea => ({
  rule,
  templateId: "recovery",
  values: { minutes: RECOVERY_MINUTES },
});

/**
 * The candidates in the order of the rules, before their load is known. Each
 * group gives one candidate: the first idea that fits.
 */
const ideasOf = (
  input: TodayInput,
  readiness: Readiness,
  marks: DayMarks,
): ReadonlyArray<ReadonlyArray<Idea>> => {
  const phase = phaseOf(input);
  if (phase === "race" || daysToRace(input) < LAST_HARD_RUN_DAYS) {
    return [[easyIdea("race-week", EASY_MINUTES.raceWeek)]];
  }
  if (isRecoveryDay(input, readiness, marks)) {
    return [[recoveryIdea("T2")], [easyIdea("T2", EASY_MINUTES.afterHard)]];
  }
  return [
    canRunLong(input, marks) ? longIdeas(input) : [],
    canRunHard(input, readiness, marks) ? hardIdeas(input, phase) : [],
    [easyIdea("T6", EASY_MINUTES.max)],
  ];
};

/** T8 and T9: the first idea that passes each check at or below a load. */
const firstFitting = (
  bench: Bench,
  ideas: ReadonlyArray<Idea>,
  maxLoad: number,
): Effect.Effect<ReadonlyArray<TodayCandidate>> =>
  Effect.gen(function* () {
    for (const { rule, templateId, values } of ideas) {
      const made = yield* bench.fit({ templateId, values }, maxLoad);
      const isTooShort = templateId === "easy" && (made?.values["minutes"] ?? 0) < EASY_MINUTES.min;
      if (made !== null && !isTooShort) {
        const { totals, workout } = made;
        return [{ rule, templateId, values: made.values, workout, totals }];
      }
    }
    return [];
  });

/** T1: without a critical power no load is known, so the day gets the two easy defaults. */
const withoutCriticalPower = (
  speedMps: number | null,
): Effect.Effect<ReadonlyArray<TodayCandidate>> =>
  Effect.forEach(["easy", "recovery"], (templateId) =>
    instantiate(templateId, {}).pipe(
      Effect.match({
        onFailure: () => [],
        onSuccess: (workout): ReadonlyArray<TodayCandidate> => [
          {
            rule: "T1",
            templateId,
            values: {},
            workout,
            totals: plannedTotals(workout, null, speedMps),
          },
        ],
      }),
    ),
  ).pipe(Effect.map(Arr.flatten));

/** The part of the budget of the week that runs with an unknown load can take. */
const unknownShareOf = ({ day, scheduled }: TodayInput): number => {
  const monday = mondayOf(day);
  return unknownLoadShare(scheduled, monday, monday + DAYS_PER_WEEK - 1);
};

/** At most 3 workouts for a day, the best one first. An empty list is a day of rest. */
export const suggestToday = (input: TodayInput): Effect.Effect<TodaySuggestion> =>
  Effect.gen(function* () {
    const { adaptations, day, firstRunDay, recorded, runner, scheduled, speedMps } = input;
    const unknownShare = unknownShareOf(input);
    const room = Math.max(0, loadLeftOf(input) - input.weekBudget * unknownShare);
    const loadLeft = unknownShare === 0 ? room : null;
    const marks = dayMarks(recorded, scheduled, adaptations, {
      first: day - DAYS_PER_WEEK,
      last: day + DAYS_PER_WEEK,
    });
    if (isRestDay(input, marks)) {
      return { loadLeft, candidates: [] };
    }
    if (runner === null) {
      return { loadLeft, candidates: yield* withoutCriticalPower(speedMps) };
    }
    const bench = makeBench(runner);
    const readiness = readinessOn(day, firstRunDay, input);
    const maxLoad = Math.min(room, hardLoadLimit(readiness.fitness));
    const groups = yield* Effect.forEach(ideasOf(input, readiness, marks), (ideas) =>
      firstFitting(bench, ideas, maxLoad),
    );
    return { loadLeft, candidates: Arr.take(Arr.flatten(groups), MAX_CANDIDATES) };
  });

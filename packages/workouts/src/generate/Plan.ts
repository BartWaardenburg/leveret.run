/**
 * Builds the weeks and the runs of a plan to a goal race from rules
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * The function reads no clock and no random source, so the same input gives
 * the same plan. Each number in this file is a choice of Leveret.
 */
import type { PlanPhase } from "@leveret/contract/Plan";
import {
  type Adaptation,
  adaptationOfWeek,
  type WeekAdaptation,
} from "@leveret/models/PlanAdaptation";
import {
  addableLoad,
  askedLoad,
  DAYS_PER_WEEK,
  fitnessAfter,
  hasShortHistory,
  type LoadPath,
  startLoad,
  startLoadPath,
  wholeLoad,
} from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import {
  type Bench,
  type GenerationRunner,
  LOAD_TOLERANCE,
  type MadeWorkout,
  makeBench,
} from "./Bench.ts";
import { type CalendarWeek, mondayOf, planCalendar, type RunDays, weekdayOf } from "./Calendar.ts";
import {
  bestLoad,
  carriedKmBefore,
  type CourseBasis,
  type CourseRun,
  courseToContinue,
  type CourseWeek,
  type Follower,
  followCourse,
  isAfterTaperWeek,
  longestIn,
  type PastWeek,
  type PlanCourse,
} from "./Course.ts";
import {
  distanceKmOf,
  fullLongRunKm,
  limitNearRace,
  longRunCapKm,
  longRunChoices,
  longRunKmOf,
  nextLongRuns,
  startLongRuns,
} from "./LongRun.ts";
import {
  type DayMarks,
  dayMarks,
  hasNear,
  isActive,
  type KeptRun,
  LARGEST_RUN_SHARE,
  type RecordedRun,
  unknownLoadShare,
} from "./Marks.ts";
import {
  halved,
  hardTemplates,
  isRemembered,
  lastDaysOf,
  lowered,
  nextValues,
  raised,
  type TemplateChoice,
  type TemplateRun,
  type TemplateSteps,
  type TemplateValues,
  stepsAfter,
} from "./Progress.ts";
import {
  hardLoadLimit,
  hasBaseForHardRuns,
  type Illness,
  illnessesOf,
  isPastBreaks,
  type Readiness,
  readinessOn,
} from "./Readiness.ts";

/** The most weeks of a plan, from its first Monday to the week of the race. */
export const MAX_PLAN_WEEKS = 52;

/**
 * The largest part of the load of a week in one long run. A runner with few
 * run days has no other day for that load, so the part is larger.
 */
const LONG_RUN_LOAD_SHARE = 0.5;
const LONG_RUN_LOAD_SHARE_FEW_DAYS = LARGEST_RUN_SHARE;

/** The number of run days up to which a runner has few of them. */
const FEW_RUN_DAYS = 3;

/** The largest part of the load of a week in one hard run. */
const HARD_RUN_LOAD_SHARE = 0.3;

/** The number of run days from which a normal week has 2 hard runs. */
const TWO_HARD_RUNS_FROM_DAYS = 5;

/** The fewest days from one hard run to the next: 2 days lie between them. */
const HARD_RUN_GAP_DAYS = 3;

/** The fewest days from one long run to the next. */
const LONG_RUN_GAP_DAYS = 5;

/** The fewest days between a hard and a long run: one day lies between them. */
const HARD_TO_LONG_GAP_DAYS = 2;

/** The days before the race without a run. */
const REST_BEFORE_RACE_DAYS = 2;

/** The last hard run and the last long run, in days before the race. */
const LAST_HARD_RUN_DAYS = 4;
const LAST_LONG_RUN_DAYS = 6;

/** How far the load of a run can move with the critical power and still be the same run. */
const SAME_LOAD_SHARE = 0.05;

/**
 * The shortest, the longest and the race week time of an easy run, in minutes.
 * A run counts as a long run from 90 minutes.
 */
const EASY_MINUTES = { min: 30, max: 75, maxFewDays: 85, step: 5, raceWeek: 30 } as const;

/** A run of the stored plan that the generation can still change. */
export interface OpenRun extends TemplateChoice {
  readonly slot: string;
  readonly day: number;
}

/** What a plan needs to know. Each day is an epoch day. */
export interface PlanInput {
  readonly today: number;
  /** The Monday of the first week of the plan. It stays the same when the plan is built again. */
  readonly firstMonday: number;
  readonly raceDay: number;
  readonly raceDistanceM: number;
  readonly runner: GenerationRunner;
  /** The fitness at the end of each of the 4 weeks before this week, oldest first. */
  readonly weekEndFitness: ReadonlyArray<number>;
  /** The mean load of the last 2 to 4 full weeks, or `null` with a shorter history. */
  readonly meanWeeklyLoad: number | null;
  /** The first day with a load, or `null` with fewer than 2 full weeks since then. */
  readonly firstRunDay: number | null;
  /** The first day with a load, also with a shorter history. `null` without a run. */
  readonly historyFrom: number | null;
  /** The last 26 weeks, the weeks of the plan, and the week of today so far. */
  readonly past: ReadonlyArray<PastWeek>;
  /** The number of runs in the 28 days before this week. */
  readonly recentRuns: number;
  /** Each day with a run in the last 26 weeks. */
  readonly trainedDays: ReadonlyArray<number>;
  readonly runDays: RunDays;
  readonly recorded: ReadonlyArray<RecordedRun>;
  readonly kept: ReadonlyArray<KeptRun>;
  readonly history: ReadonlyArray<TemplateRun>;
  readonly adaptations: ReadonlyArray<Adaptation>;
  /** Each slot that a run of the store holds and that the generation cannot use, on any day. */
  readonly usedSlots: ReadonlyArray<string>;
  /** The runs of the stored plan that are still to come and that the generation can change. */
  readonly open: ReadonlyArray<OpenRun>;
  /** What the last generation for the same race left. */
  readonly course: PlanCourse | null;
}

/** One generated run. */
export interface GeneratedRun extends MadeWorkout {
  /** The place of the run in the plan: the Monday and a name, for example `20808:long`. */
  readonly slot: string;
  readonly day: number;
}

/** One generated week. */
export interface GeneratedWeek {
  readonly weekNumber: number;
  readonly start: number;
  readonly phase: PlanPhase;
  readonly isDeload: boolean;
  readonly isBRace: boolean;
  readonly loadBudget: number;
  readonly longRunKm: number;
  /** The rise of fitness with the done, the kept and the generated runs. */
  readonly fitnessRise: number;
  readonly runs: ReadonlyArray<GeneratedRun>;
}

/** The weeks of a plan and what the next generation needs. */
export interface BuiltPlan {
  readonly weeks: ReadonlyArray<GeneratedWeek>;
  readonly course: PlanCourse;
}

/** Why a race cannot have a plan. */
export type RaceRefusal = "race-in-past" | "race-too-far";

/** The reason that a race cannot have a plan, or `null`. */
export const raceRefusal = (
  today: number,
  firstMonday: number,
  raceDay: number,
): RaceRefusal | null => {
  if (raceDay < today) {
    return "race-in-past";
  }
  const weeks = (mondayOf(raceDay) - firstMonday) / DAYS_PER_WEEK + 1;
  return weeks > MAX_PLAN_WEEKS ? "race-too-far" : null;
};

/** One week with its place in the plan. */
interface WeekPlan extends CalendarWeek, WeekAdaptation {
  readonly number: number;
  /** The part of its load for the days outside a vacation. */
  readonly planShare: number;
}

/** What a week asks for. */
interface Aim {
  readonly load: number;
  /** The length of the long run. */
  readonly km: number;
}

/** A week after its runs are chosen. */
interface WeekResult {
  readonly budget: number;
  /** The load of all runs. */
  readonly load: number;
  readonly longRunKm: number;
  readonly longestKm: number;
}

/** Where the load and the long runs of the weeks come from. */
interface Aims {
  readonly aimOf: (week: WeekPlan) => Aim;
  /** The length of a long run in the last 14 days before the race. */
  readonly nearRaceKm: (km: number, daysToRace: number) => number;
  readonly advance: (draft: WeekDraft, result: WeekResult) => void;
}

/** What one week hands to the next. */
interface PlanState {
  /** The fitness at the end of each week, from 4 weeks before this week on. */
  readonly weekEnds: Array<number>;
  readonly steps: Map<string, TemplateSteps>;
  readonly lastDays: Map<string, number>;
  readonly marks: DayMarks;
  readonly usedSlots: Set<string>;
  /** The days with a run, done or planned. */
  readonly runDays: Set<number>;
  /** The weeks for the next generation. */
  readonly courseWeeks: Array<CourseWeek>;
}

/** The part of a week that is still open while its runs are chosen. */
interface WeekDraft {
  readonly week: WeekPlan;
  /** The fitness at the start of the week. */
  readonly fitness: number;
  readonly readiness: Readiness;
  readonly fixed: ReadonlyArray<number>;
  /** The part of the budget that runs with an unknown load can take. */
  readonly unknownShare: number;
  readonly aim: Aim;
  readonly budget: number;
  /** The load that the shares of the long and the hard runs count from. */
  shareBase: number;
  /** Tells if the week has each run day and all the load that it asks for. */
  readonly isWhole: boolean;
  /** The load that the week has left. */
  readonly loadLeft: number;
  /** The load that new runs can get. */
  room: number;
  days: ReadonlyArray<number>;
  runs: ReadonlyArray<GeneratedRun>;
}

/** The parts that each step of a week reads. */
interface PlanWork {
  readonly input: PlanInput;
  readonly state: PlanState;
  readonly bench: Bench;
  readonly basis: CourseBasis;
  readonly aims: Aims;
  readonly illnesses: ReadonlyArray<Illness>;
  /** The last week and this week of the stored plan. */
  readonly stored: ReadonlyArray<CourseWeek>;
}

const inWeek = (week: WeekPlan, day: number): boolean =>
  day >= week.start && day < week.start + DAYS_PER_WEEK;

const sum = (values: ReadonlyArray<number>): number =>
  Arr.reduce(values, 0, (total, value) => total + value);

/** The load of each day of a week, Monday first. */
const dailyLoads = (
  week: WeekPlan,
  runs: ReadonlyArray<{ readonly day: number; readonly load: number }>,
): ReadonlyArray<number> => {
  const ofWeek = Arr.filter(runs, (run) => inWeek(week, run.day));
  return Arr.makeBy(DAYS_PER_WEEK, (weekday) =>
    sum(
      Arr.map(
        Arr.filter(ofWeek, (run) => run.day === week.start + weekday),
        (run) => run.load,
      ),
    ),
  );
};

/** The days of a week that can get a run. */
const openDays = ({ basis, input, state }: PlanWork, week: WeekPlan): ReadonlyArray<number> =>
  Arr.filter(
    Arr.map(basis.runDays.weekdays, (weekday) => week.start + weekday),
    (day) =>
      day >= input.today &&
      day < input.raceDay - REST_BEFORE_RACE_DAYS &&
      !state.marks.taken.has(day) &&
      !state.marks.closed.has(day) &&
      !state.marks.vacation.has(day),
  );

/** The first free slot of a week: `long`, `long2` and so on, or `q1`, `q2` and so on. */
const freeSlot = (used: ReadonlySet<string>, monday: number, kind: SlotKind): string => {
  const nameAt = (index: number): string =>
    `${monday}:${kind}${kind === "long" && index === 1 ? "" : String(index)}`;
  let index = 1;
  while (used.has(nameAt(index))) {
    index += 1;
  }
  return nameAt(index);
};

const hasFewRunDays = ({ basis }: PlanWork): boolean =>
  basis.runDays.weekdays.length <= FEW_RUN_DAYS;

const longRunShare = (work: PlanWork): number =>
  hasFewRunDays(work) ? LONG_RUN_LOAD_SHARE_FEW_DAYS : LONG_RUN_LOAD_SHARE;

type SlotKind = "long" | "q" | "e";

/** Puts a workout on a day and takes both from the room of the week. */
const place = (
  { state }: PlanWork,
  draft: WeekDraft,
  kind: SlotKind,
  day: number,
  made: MadeWorkout,
): void => {
  const slot = freeSlot(state.usedSlots, draft.week.start, kind);
  state.usedSlots.add(slot);
  draft.runs = [...draft.runs, { ...made, slot, day }];
  state.runDays.add(day);
  draft.room -= made.load;
  draft.days = Arr.filter(draft.days, (open) => open !== day);
};

const isSlotOf = (week: WeekPlan, slot: string | undefined): boolean =>
  slot !== undefined && Str.startsWith(`${week.start}:`)(slot);

/**
 * The runs of a week that the generation does not change. A run that the
 * runner did or moved in another week also keeps its place in the week of its
 * slot. A done run counts one time, as its recording or as its slot.
 */
const presentRuns = (
  { input }: PlanWork,
  week: WeekPlan,
): ReadonlyArray<{ readonly isHard: boolean; readonly isLong: boolean }> => {
  const recorded = Arr.filter(input.recorded, (run) => inWeek(week, run.day));
  const recordedSlots = new Set(Arr.map(recorded, (run) => run.slot));
  const kept = Arr.filter(
    input.kept,
    (run) =>
      (inWeek(week, run.day) || isSlotOf(week, run.slot)) &&
      (run.slot === undefined || !recordedSlots.has(run.slot)),
  );
  return [...recorded, ...kept];
};

/** Tells if a day keeps each distance that a long run needs. */
const canHoldLong = ({ easyOnly, hard, long }: DayMarks, day: number): boolean =>
  !easyOnly.has(day) &&
  !hasNear(long, day, LONG_RUN_GAP_DAYS) &&
  !hasNear(hard, day, HARD_TO_LONG_GAP_DAYS);

/** Tells if a day keeps each distance that a hard run needs. */
const canHoldHard = ({ easyOnly, hard, long }: DayMarks, day: number): boolean =>
  !easyOnly.has(day) &&
  !hasNear(hard, day, HARD_RUN_GAP_DAYS) &&
  !hasNear(long, day, HARD_TO_LONG_GAP_DAYS);

/**
 * The day of the long run: the usual one, else the latest day that fits.
 * `null` when no day fits, or when the week already has a long run. A long
 * run that the runner skipped counts, so it does not come back.
 */
const longRunDay = (work: PlanWork, { days, week }: WeekDraft): number | null => {
  const { basis, input, state } = work;
  if (Arr.some(presentRuns(work, week), (run) => run.isLong)) {
    return null;
  }
  const fitting = Arr.filter(
    days,
    (day) => day <= input.raceDay - LAST_LONG_RUN_DAYS && canHoldLong(state.marks, day),
  );
  const usual = Arr.findFirst(fitting, (day) => weekdayOf(day) === basis.runDays.longDay);
  return Option.getOrElse(usual, () => fitting.at(-1) ?? null);
};

/** The first workout of a list that fits below a load, or `null`. */
const firstFit = (
  bench: Bench,
  choices: ReturnType<typeof longRunChoices>,
  maxLoad: number,
): Effect.Effect<MadeWorkout | null> =>
  Effect.gen(function* () {
    for (const choice of choices) {
      const made = yield* bench.fit(choice, maxLoad);
      if (made !== null) {
        return made;
      }
    }
    return null;
  });

/** Plans the long run and gives its length, or the length that the week asks for without one. */
const placeLongRun = (work: PlanWork, draft: WeekDraft): Effect.Effect<number> =>
  Effect.gen(function* () {
    const { aims, bench, input, state } = work;
    const target = draft.aim.km;
    const day = longRunDay(work, draft);
    if (target === 0 || day === null) {
      return target;
    }
    const km = aims.nearRaceKm(target, input.raceDay - day);
    const made = yield* firstFit(
      bench,
      longRunChoices(km, input.runner.speedMps),
      Math.min(draft.room, draft.shareBase * longRunShare(work)),
    );
    if (made === null) {
      return 0;
    }
    state.marks.long.add(day);
    place(work, draft, "long", day, made);
    return longRunKmOf(made);
  });

/** The number of hard runs to add to a week. */
const hardRunCount = (work: PlanWork, { readiness, week }: WeekDraft): number => {
  const { recentRuns, runDays, startMonday } = work.basis;
  const weeksOfPlan = (week.start - startMonday) / DAYS_PER_WEEK;
  if (!hasBaseForHardRuns({ ...readiness, recentRuns, weeksOfPlan })) {
    return 0;
  }
  const hasTwo = week.role.kind === "normal" && runDays.weekdays.length >= TWO_HARD_RUNS_FROM_DAYS;
  const present = Arr.filter(presentRuns(work, week), (run) => run.isHard).length;
  return Math.max(0, (hasTwo ? 2 : 1) - present);
};

/**
 * The first day that can have a hard run. A small week does not give a run to
 * each open day. The easy days after a break then can move, so the day must be
 * past them with and without a run on the open days.
 */
const hardRunDay = ({ illnesses, input, state }: PlanWork, { days }: WeekDraft): number | null =>
  Option.getOrNull(
    Arr.findFirst(
      days,
      (day) =>
        day <= input.raceDay - LAST_HARD_RUN_DAYS &&
        canHoldHard(state.marks, day) &&
        Arr.every([[], days], (open) => isPastBreaks([...state.runDays, ...open], illnesses, day)),
    ),
  );

/** The values of the last hard run of a template and of the next one. */
const stepsOf = ({ input, state }: PlanWork, templateId: string, day: number): TemplateSteps => {
  const values = nextValues(input.history, templateId, day);
  const steps = isRemembered(state.lastDays.get(templateId) ?? day, day)
    ? state.steps.get(templateId)
    : undefined;
  return steps ?? { last: values, next: values };
};

/** The values that a template starts from in this week, before the load limits. */
const valuesOfWeek = (
  work: PlanWork,
  { role }: WeekPlan,
  templateId: string,
  day: number,
): TemplateValues => {
  const { last, next } = stepsOf(work, templateId, day);
  switch (role.kind) {
    case "normal":
      return next;
    case "deload":
      return lowered({ templateId, values: last }) ?? last;
    case "taper":
    case "race":
      return halved(last);
  }
};

/**
 * Plans the hard runs of a week. A template that does not fit the load
 * leaves its place to the next template of the phase.
 */
const placeHardRuns = (work: PlanWork, draft: WeekDraft): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { bench, state } = work;
    const { week } = draft;
    let missing = hardRunCount(work, draft);
    for (const templateId of hardTemplates(week.phase, state.lastDays)) {
      const day = hardRunDay(work, draft);
      if (day === null || missing === 0) {
        return;
      }
      const made = yield* bench.fit(
        { templateId, values: valuesOfWeek(work, week, templateId, day) },
        Math.min(
          draft.room,
          hardLoadLimit(draft.readiness.fitness),
          draft.shareBase * HARD_RUN_LOAD_SHARE,
        ),
      );
      if (made !== null) {
        state.marks.hard.add(day);
        state.lastDays.set(templateId, day);
        if (week.role.kind === "normal") {
          state.steps.set(templateId, {
            last: made.values,
            next: raised({ templateId, values: made.values }),
          });
        }
        place(work, draft, "q", day, made);
        missing -= 1;
      }
    }
  });

/** The longest easy run of a week. It is not longer than the long run of the week. */
const maxEasyMinutes = (work: PlanWork, { runs, week }: WeekDraft): number => {
  const max = hasFewRunDays(work) ? EASY_MINUTES.maxFewDays : EASY_MINUTES.max;
  if (week.role.kind === "race") {
    return EASY_MINUTES.raceWeek;
  }
  const longSeconds = Arr.findFirst(runs, (run) => run.slot === `${week.start}:long`).pipe(
    Option.flatMapNullishOr((run) => run.totals.seconds),
    Option.getOrElse(() => max * 60),
  );
  const steps = Math.floor(longSeconds / 60 / EASY_MINUTES.step);
  return Math.min(max, steps * EASY_MINUTES.step);
};

/** Fills the open days with easy runs of one time. Gives `true` when they cannot get longer. */
const placeEasyRuns = (work: PlanWork, draft: WeekDraft): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const { bench, state } = work;
    const longest = maxEasyMinutes(work, draft);
    if (longest < EASY_MINUTES.min) {
      return false;
    }
    const isAfterLong = (day: number): boolean => state.marks.long.has(day - 1);
    // Without room for each day, the day after a long run goes first and then the last day.
    let days: ReadonlyArray<number> = [
      ...Arr.filter(draft.days, (day) => !isAfterLong(day)),
      ...Arr.filter(draft.days, isAfterLong),
    ];
    const all = days.length;
    while (days.length > 0) {
      const made = yield* bench.fit(
        { templateId: "easy", values: { minutes: longest } },
        draft.room / days.length,
      );
      if (made !== null && (made.values["minutes"] ?? 0) >= EASY_MINUTES.min) {
        for (const day of Arr.sort(days, Order.Number)) {
          place(work, draft, "e", day, made);
        }
        return days.length === all && made.values["minutes"] === longest;
      }
      days = days.slice(0, -1);
    }
    return false;
  });

/** The load that the limits of fitness let the plan add to a week. A short history has no such limit. */
const addableOf = (
  { basis, state }: PlanWork,
  week: WeekPlan,
  fitness: number,
  fixed: ReadonlyArray<number>,
): number =>
  hasShortHistory(basis.firstRunDay ?? null, week.start)
    ? Number.POSITIVE_INFINITY
    : addableLoad({ weekStart: fitness, fourWeeksBefore: state.weekEnds.at(-4) ?? fitness }, fixed);

/** The week in the stored plan, or `null` when it now asks for another load. */
const storedWeek = ({ stored }: PlanWork, week: WeekPlan, { load }: Aim): CourseWeek | null =>
  Option.getOrNull(
    Arr.findFirst(
      stored,
      ({ asked, factor, start }) =>
        start === week.start && factor === week.factor && asked === load,
    ),
  );

/**
 * The aim of a week. A week after a taper week never asks for more than that
 * week asked for, also when a late recording raises it. The last generation
 * says what a past week asked for. `aims` compares two weeks to come.
 */
const aimOf = ({ aims, input, stored }: PlanWork, week: WeekPlan): Aim => {
  const aim = aims.aimOf(week);
  const before = Arr.findFirst(
    stored,
    ({ factor, start }) =>
      week.start <= input.today &&
      isAfterTaperWeek(week) &&
      factor > 0 &&
      start === week.start - DAYS_PER_WEEK,
  );
  return Option.match(before, {
    onNone: () => aim,
    onSome: ({ asked, factor }) => {
      // The stored load is rounded down after the adaptation, so it can hide less than 1 point.
      const most = factor === 1 ? asked : (asked + 1) / factor;
      return { ...aim, load: Math.min(aim.load, wholeLoad(most * week.factor)) };
    },
  });
};

/** Tells if a week has a day or a run behind it. */
const isStarted = ({ input }: PlanWork, week: WeekPlan): boolean =>
  week.start < input.today || Arr.some(input.recorded, (run) => inWeek(week, run.day));

/** The load that a week asks for and the load that the generation can add to it. */
const draftOf = (work: PlanWork, week: WeekPlan): WeekDraft => {
  const { basis, input, state } = work;
  const { firstRunDay = null, runDays } = basis;
  const aim = aimOf(work, week);
  const stored = storedWeek(work, week, aim);
  const fixed = dailyLoads(week, [...input.recorded, ...input.kept]);
  const fixedSum = sum(fixed);
  const fitness = state.weekEnds.at(-1) ?? 0;
  const addable = addableOf(work, week, fitness, fixed);
  const asked = aim.load;
  const possible = Math.min(asked, wholeLoad(fixedSum + addable));
  const budget =
    isStarted(work, week) && stored !== null ? Math.min(possible, stored.budget) : possible;
  const days = openDays(work, week);
  const unknownShare = unknownLoadShare(input.kept, week.start, week.start + DAYS_PER_WEEK - 1);
  // The runs on the days of a vacation first use the share of the vacation, which the plan does not have.
  const vacationLoad = sum(
    Arr.filter(fixed, (_, weekday) => state.marks.vacation.has(week.start + weekday)),
  );
  const counted = fixedSum - Math.min(vacationLoad, budget * (1 - week.planShare));
  const loadLeft = Math.max(
    0,
    Math.min(budget * week.planShare - counted, addable) - budget * unknownShare,
  );
  // A week that already started gets the load of the run days that it still has.
  const share = week.start < input.today ? Math.min(1, days.length / runDays.weekdays.length) : 1;
  return {
    week,
    fitness,
    readiness: readinessOn(week.start, firstRunDay, { fitness, form: 0 }),
    fixed,
    unknownShare,
    aim,
    budget,
    shareBase: budget,
    isWhole: possible === asked && days.length === runDays.weekdays.length,
    loadLeft,
    room: Math.min(loadLeft, asked * share),
    days,
    runs: [],
  };
};

/**
 * The load path of the full plan after a week. A light week leaves the normal load as it is. A
 * week that a limit lowered, without all its run days, or with runs that
 * cannot get longer does not lower it.
 */
const nextPath = (
  path: LoadPath,
  { budget: asked, isWhole, week }: WeekDraft,
  budget: number,
): LoadPath =>
  week.role.kind === "normal"
    ? {
        ...path,
        normalLoad: isWhole && budget === asked ? budget : Math.max(path.normalLoad, budget),
        highestLoad: Math.max(path.highestLoad, budget),
      }
    : path;

const isHardSlot = (slot: string): boolean => Str.includes(":q")(slot);
const isLongSlot = (slot: string): boolean => Str.includes(":long")(slot);

/**
 * Tells if a stored run can stay: nothing else is on its day or too near to
 * it, and a hard run does not come too early after a break.
 */
const hasItsPlace = (
  { illnesses, state: { marks, runDays } }: PlanWork,
  open: ReadonlyArray<OpenRun>,
  { day, slot }: { readonly day: number; readonly slot: string },
): boolean =>
  !marks.taken.has(day) &&
  !marks.closed.has(day) &&
  !marks.vacation.has(day) &&
  (!isHardSlot(slot) ||
    (canHoldHard(marks, day) &&
      isPastBreaks([...runDays, ...Arr.map(open, (run) => run.day)], illnesses, day))) &&
  (!isLongSlot(slot) || canHoldLong(marks, day));

/** Tells if a run is still the one that the last generation gave to its slot. */
const isAsStored = ({ runs }: CourseWeek, { day, load, slot }: CourseRun): boolean =>
  Arr.some(
    runs,
    (run) =>
      run.slot === slot &&
      run.day === day &&
      Math.abs(run.load - load) <= run.load * SAME_LOAD_SHARE,
  );

/**
 * The runs that a started week still has. `null` when a run is gone, when
 * another one came, or when a run no longer has its place.
 */
const storedRuns = (
  work: PlanWork,
  week: WeekPlan,
  stored: CourseWeek,
): Effect.Effect<ReadonlyArray<GeneratedRun> | null> =>
  Effect.gen(function* () {
    const { bench, input } = work;
    const open = Arr.filter(input.open, (run) => isSlotOf(week, run.slot));
    const used = Arr.filter(input.usedSlots, (slot) => isSlotOf(week, slot)).length;
    if (open.length + used !== stored.runs.length + stored.kept) {
      return null;
    }
    const runs = yield* Effect.forEach(open, ({ day, slot, templateId, values }) =>
      Effect.map(bench.make({ templateId, values }), (made) =>
        made === null ? [] : [{ ...made, slot, day }],
      ),
    );
    const valid = Arr.filter(
      Arr.flatten(runs),
      (run) => isAsStored(stored, run) && hasItsPlace(work, open, run),
    );
    return valid.length === open.length ? valid : null;
  });

/** Notes a run of a started week for the rules of the other weeks. */
const adopt = (
  { state }: PlanWork,
  { role }: WeekPlan,
  { day, slot, templateId, values }: GeneratedRun,
): void => {
  state.usedSlots.add(slot);
  state.runDays.add(day);
  if (isLongSlot(slot)) {
    state.marks.long.add(day);
  }
  if (isHardSlot(slot)) {
    state.marks.hard.add(day);
    state.lastDays.set(templateId, day);
    if (role.kind === "normal") {
      state.steps.set(templateId, { last: values, next: raised({ templateId, values }) });
    }
  }
};

/**
 * Keeps the runs that a started week still has, when the plan goes on as it
 * was. A run that the runner missed then does not make the other days longer.
 * Gives `false` when the week needs new runs.
 */
const keepStartedWeek = (
  work: PlanWork,
  draft: WeekDraft,
  stored: CourseWeek,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const runs = yield* storedRuns(work, draft.week, stored);
    if (runs === null || sum(Arr.map(runs, (run) => run.load)) > draft.loadLeft + LOAD_TOLERANCE) {
      return false;
    }
    for (const run of runs) {
      adopt(work, draft.week, run);
    }
    draft.runs = runs;
    return true;
  });

/** The stored week, when the week has a day or a run behind it. */
const startedWeek = (work: PlanWork, { aim, week }: WeekDraft): CourseWeek | null =>
  isStarted(work, week) ? storedWeek(work, week, aim) : null;

/** Chooses the runs of a week. Gives `true` when its easy runs cannot get longer. */
const placeRuns = (
  work: PlanWork,
  draft: WeekDraft,
): Effect.Effect<{ readonly isFull: boolean; readonly longRunKm: number }> =>
  Effect.gen(function* () {
    const stored = startedWeek(work, draft);
    if (stored !== null && (yield* keepStartedWeek(work, draft, stored))) {
      return { isFull: false, longRunKm: stored.longKm };
    }
    const longRunKm = yield* placeLongRun(work, draft);
    yield* placeHardRuns(work, draft);
    const isFull = yield* placeEasyRuns(work, draft);
    return { isFull, longRunKm };
  });

/** The longest run of a week, done, kept or generated. */
const longestOf = ({ input }: PlanWork, { runs, week }: WeekDraft): number =>
  Math.max(
    Math.round(longestIn(input.past, week.start)),
    ...Arr.map(runs, (run) => Math.round(distanceKmOf(run.totals))),
    ...Arr.map(
      Arr.filter(input.kept, (run) => isActive(run) && inWeek(week, run.day)),
      (run) => Math.round(run.km ?? 0),
    ),
  );

/**
 * Tells if a long or a hard run has a larger part of a week than it can have.
 * The budget can drop to what the runs of the week give.
 */
const hasTooLargeRun = (work: PlanWork, { runs }: WeekDraft, budget: number): boolean =>
  Arr.some(runs, ({ load, slot }) => {
    const share = isLongSlot(slot)
      ? longRunShare(work)
      : isHardSlot(slot)
        ? HARD_RUN_LOAD_SHARE
        : 1;
    return load > budget * share + LOAD_TOLERANCE;
  });

/** Copies what the choice of runs changes, so a choice can start again. */
const copyOf = ({ marks, ...state }: PlanState): PlanState => ({
  ...state,
  steps: new Map(state.steps),
  lastDays: new Map(state.lastDays),
  usedSlots: new Set(state.usedSlots),
  runDays: new Set(state.runDays),
  marks: { ...marks, hard: new Set(marks.hard), long: new Set(marks.long) },
});

/** The chosen runs of a week and its final budget. */
interface FilledWeek {
  readonly draft: WeekDraft;
  readonly state: PlanState;
  readonly budget: number;
  readonly longRunKm: number;
}

/**
 * Fills a week. The runs of an untouched week can be at their longest below its
 * budget. The budget then drops to their load, and a long or a hard run that is
 * now too large for the week gets smaller.
 */
const fillWeek = (work: PlanWork, open: WeekDraft): Effect.Effect<FilledWeek> =>
  Effect.gen(function* () {
    const { input } = work;
    const isUntouched =
      open.week.start >= input.today && sum(open.fixed) === 0 && open.unknownShare === 0;
    let shareBase = open.budget;
    while (true) {
      const draft = { ...open, shareBase };
      const state = copyOf(work.state);
      const { isFull, longRunKm } = yield* placeRuns({ ...work, state }, draft);
      const load = Math.ceil(sum(Arr.map(draft.runs, (run) => run.load)));
      const budget = isFull && isUntouched ? Math.min(open.budget, load) : open.budget;
      if (budget >= shareBase || !hasTooLargeRun(work, draft, budget)) {
        return { draft, state, budget, longRunKm };
      }
      shareBase = budget;
    }
  });

/** What a week holds for the next generation. A started week keeps what it had at its start. */
const contentOf = (
  work: PlanWork,
  draft: WeekDraft,
  load: number,
  stored: CourseWeek | null,
): Pick<CourseWeek, "kept" | "longestKm" | "planned" | "runs"> =>
  stored === null
    ? {
        planned: load,
        longestKm: longestOf(work, draft),
        runs: Arr.map(draft.runs, ({ day, load: each, slot }) => ({ slot, day, load: each })),
        kept: Arr.filter(work.input.usedSlots, (slot) => isSlotOf(draft.week, slot)).length,
      }
    : {
        planned: stored.planned,
        longestKm: stored.longestKm,
        runs: stored.runs,
        kept: stored.kept,
      };

/** The runs of one week, and what the next week starts from. */
const buildWeek = (
  before: PlanWork,
  week: WeekPlan,
): Effect.Effect<{ readonly built: GeneratedWeek; readonly state: PlanState }> =>
  Effect.gen(function* () {
    const { input } = before;
    const { budget, draft, longRunKm, state } = yield* fillWeek(before, draftOf(before, week));
    const work = { ...before, state };
    const loads = dailyLoads(week, [...input.recorded, ...input.kept, ...draft.runs]);
    const weekEnd = fitnessAfter(draft.fitness, loads);
    const stored = startedWeek(work, draft);
    const content = contentOf(work, draft, sum(loads), stored);
    // A week counts as planned until it is over.
    work.aims.advance(draft, {
      budget,
      load: Math.max(sum(loads), content.planned),
      longRunKm,
      longestKm: Math.max(longestOf(work, draft), content.longestKm),
    });
    state.weekEnds.push(weekEnd);
    state.courseWeeks.push({
      start: week.start,
      factor: week.factor,
      asked: draft.aim.load,
      budget,
      longKm: longRunKm,
      ...content,
    });
    return {
      state,
      built: {
        weekNumber: week.number,
        start: week.start,
        phase: week.phase,
        isDeload: week.role.kind === "deload",
        isBRace: week.isBRace,
        loadBudget: budget,
        longRunKm,
        fitnessRise: weekEnd - draft.fitness,
        runs: draft.runs,
      },
    };
  });

/**
 * The part of the load of a week that its plan can have. The capacity of a
 * vacation is what the runner does without the plan, so it does not make the
 * runs before and after the vacation longer.
 */
const planShareOf = (adaptations: ReadonlyArray<Adaptation>, monday: number): number => {
  const { factor } = adaptationOfWeek(adaptations, monday);
  const planned = adaptationOfWeek(
    Arr.map(adaptations, (each) => (each.kind === "vacation" ? { ...each, capacityPct: 0 } : each)),
    monday,
  );
  return factor > 0 ? planned.factor / factor : 1;
};

/** Each week of the plan, from its first Monday, with its adaptations. */
const weeksOf = (
  input: PlanInput,
  adaptations: ReadonlyArray<Adaptation>,
): ReadonlyArray<WeekPlan> =>
  Arr.map(planCalendar(input.firstMonday, input.raceDay, input.raceDistanceM), (week, index) => ({
    ...week,
    ...adaptationOfWeek(adaptations, week.start),
    planShare: planShareOf(adaptations, week.start),
    number: index + 1,
  }));

/** What a plan that starts this week starts from. */
const basisOf = (input: PlanInput): CourseBasis => {
  const startMonday = mondayOf(input.today);
  const fitness = input.weekEndFitness.at(-1) ?? 0;
  const load = startLoad(input.meanWeeklyLoad, fitness);
  const historyFrom = input.historyFrom ?? input.today;
  return {
    startMonday,
    startDay: input.today,
    historyFrom,
    ...(input.firstRunDay === null ? {} : { firstRunDay: input.firstRunDay }),
    recentRuns: input.recentRuns,
    runDays: input.runDays,
    startLoad: load,
    fitness,
    level: Math.max(load, bestLoad(input.past, startMonday, historyFrom)),
    longestKm: carriedKmBefore(input.past, startMonday),
  };
};

/** The next values of each template that a normal week of this plan already had. */
const startSteps = (
  { history }: PlanInput,
  { startMonday }: CourseBasis,
  weeks: ReadonlyArray<WeekPlan>,
): Map<string, TemplateSteps> => {
  const normal = new Set(
    Arr.map(
      Arr.filter(weeks, ({ role }) => role.kind === "normal"),
      ({ start }) => start,
    ),
  );
  return stepsAfter(
    Arr.filter(history, ({ day }) => day >= startMonday && normal.has(mondayOf(day))),
  );
};

/** The state before the first week that a generation builds. */
const startState = (
  input: PlanInput,
  adaptations: ReadonlyArray<Adaptation>,
  steps: Map<string, TemplateSteps>,
): PlanState => ({
  weekEnds: [...input.weekEndFitness],
  steps,
  lastDays: new Map(lastDaysOf(input.history)),
  marks: dayMarks(input.recorded, input.kept, adaptations, {
    first: input.today - DAYS_PER_WEEK,
    last: input.raceDay + DAYS_PER_WEEK,
  }),
  usedSlots: new Set(input.usedSlots),
  runDays: new Set([
    ...input.trainedDays,
    ...Arr.map(Arr.filter(input.kept, isActive), (run) => run.day),
  ]),
  courseWeeks: [],
});

/** Builds weeks in their order, and gives them with the state after the last one. */
const buildWeeks = (
  work: PlanWork,
  weeks: ReadonlyArray<WeekPlan>,
): Effect.Effect<{ readonly weeks: ReadonlyArray<GeneratedWeek>; readonly state: PlanState }> =>
  Effect.gen(function* () {
    let state = work.state;
    const built: Array<GeneratedWeek> = [];
    for (const week of weeks) {
      const result = yield* buildWeek({ ...work, state }, week);
      state = result.state;
      built.push(result.built);
    }
    return { weeks: built, state };
  });

/** The aims of the full plan: they rise from the start of the plan, whatever the runner does. */
const fullAims = (input: PlanInput, basis: CourseBasis, weeks: ReadonlyArray<WeekPlan>): Aims => {
  const { firstRunDay = null } = basis;
  const firstNormal = Arr.findFirst(weeks, ({ role }) => role.kind === "normal");
  const heldUntil = Option.match(firstNormal, { onNone: () => 0, onSome: ({ start }) => start });
  let path: LoadPath = startLoadPath(basis.level, input.raceDistanceM);
  let long = startLongRuns(basis.longestKm, input.raceDistanceM, weeks);
  return {
    // A short history holds its load up to the first normal week, because no limit checks a rise.
    aimOf: (week) => {
      const asked = askedLoad(path, week.role);
      const isHeld = week.start <= heldUntil && hasShortHistory(firstRunDay, week.start);
      return {
        load: Math.floor(isHeld ? Math.min(asked, path.normalLoad) : asked),
        km: fullLongRunKm(long, week),
      };
    },
    nearRaceKm: (km, daysToRace) => limitNearRace(long.highestKm, km, daysToRace),
    advance: (draft, { budget, longRunKm }) => {
      path = nextPath(path, draft, budget);
      long = nextLongRuns(long, draft.week, longRunKm);
    },
  };
};

/** The full plan of a course that starts this week. It reads nothing that the runner did since Monday. */
const newCourse = (now: PlanInput, basis: CourseBasis, bench: Bench): Effect.Effect<PlanCourse> =>
  Effect.gen(function* () {
    const { startMonday } = basis;
    const input = {
      ...now,
      today: startMonday,
      recorded: Arr.filter(now.recorded, ({ day }) => day < startMonday),
      kept: [],
      usedSlots: [],
      trainedDays: Arr.filter(now.trainedDays, (day) => day < startMonday),
      history: Arr.filter(now.history, ({ day }) => day < startMonday),
    };
    const weeks = Arr.filter(weeksOf(input, []), ({ start }) => start >= startMonday);
    const aims = fullAims(input, basis, weeks);
    const longKm = new Map<number, number>();
    const work: PlanWork = {
      input,
      bench,
      basis,
      illnesses: [],
      stored: [],
      state: startState(input, [], new Map()),
      aims: {
        ...aims,
        aimOf: (week) => {
          const aim = aims.aimOf(week);
          longKm.set(week.start, aim.km);
          return aim;
        },
      },
    };
    const { state } = yield* buildWeeks(work, weeks);
    const full = Arr.map(state.courseWeeks, ({ budget, planned, start }) => ({
      start,
      load: budget,
      planned,
      longKm: longKm.get(start) ?? 0,
    }));
    return { ...basis, full, weeks: [] };
  });

/** The aims of the runner: the part of the full plan that the real training supports. */
const supportedAims = (follower: Follower, capKm: number): Aims => ({
  aimOf: follower.aimOf,
  nearRaceKm: (km, daysToRace) =>
    limitNearRace(Math.min(capKm, follower.carriedKm()), km, daysToRace),
  advance: ({ week }, { load, longestKm }) => follower.advance(week, { load, longestKm }),
});

/**
 * The weeks of the plan from the week of today to the week of the race, and
 * the course for the next generation. `raceRefusal` first tells if the race
 * can have a plan.
 */
export const buildPlan = (input: PlanInput): Effect.Effect<BuiltPlan> =>
  Effect.gen(function* () {
    const bench = makeBench(input.runner);
    const thisMonday = mondayOf(input.today);
    const fresh = basisOf(input);
    const continued = courseToContinue(input.course, fresh);
    const course = continued ?? (yield* newCourse(input, fresh, bench));
    const all = weeksOf(input, input.adaptations);
    const follower = followCourse(course, all);
    const ended = Arr.filter(all, ({ start }) => start >= course.startMonday && start < thisMonday);
    const loads = new Map(Arr.map(input.past, ({ load, start }) => [start, load]));
    for (const week of ended) {
      follower.advance(week, {
        load: loads.get(week.start) ?? 0,
        longestKm: Math.round(longestIn(input.past, week.start)),
      });
    }
    const history =
      continued === null
        ? input.history
        : Arr.filter(input.history, ({ day }) => day < course.startMonday);
    const steps =
      continued === null
        ? new Map()
        : startSteps(
            input,
            course,
            Arr.filter(all, ({ start }) => start <= thisMonday),
          );
    const work: PlanWork = {
      input: { ...input, history },
      bench,
      basis: course,
      illnesses: illnessesOf(input.adaptations),
      stored: input.course?.weeks ?? [],
      state: startState(input, input.adaptations, steps),
      aims: supportedAims(follower, longRunCapKm(input.raceDistanceM)),
    };
    const { state, weeks } = yield* buildWeeks(
      work,
      Arr.filter(all, ({ start }) => start >= thisMonday),
    );
    const last = Arr.filter(work.stored, ({ start }) => start === thisMonday - DAYS_PER_WEEK);
    return { weeks, course: { ...course, weeks: [...last, ...state.courseWeeks] } };
  });

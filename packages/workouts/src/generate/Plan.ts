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
  returnTo,
  startLoadPath,
} from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { type Bench, type GenerationRunner, type MadeWorkout, makeBench } from "./Bench.ts";
import { type CalendarWeek, mondayOf, planCalendar, type RunDays, weekdayOf } from "./Calendar.ts";
import {
  type CourseRun,
  type CourseWeek,
  type OpenCourse,
  openCourse,
  type PastWeek,
  type PlanCourse,
  returnLevelOf,
  stateOf,
} from "./Course.ts";
import {
  distanceKmOf,
  limitNearRace,
  longRunChoices,
  longRunKmOf,
  type LongRunPath,
  longRunTargetKm,
  nextLongRuns,
  startLongRuns,
} from "./LongRun.ts";
import {
  type DayMarks,
  dayMarks,
  hasNear,
  isActive,
  type KeptRun,
  type RecordedRun,
} from "./Marks.ts";
import {
  halved,
  hardTemplates,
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
import { hardLoadLimit, hasBaseForHardRuns, type Readiness, readinessOn } from "./Readiness.ts";

/** The most weeks of a plan, from its first Monday to the week of the race. */
export const MAX_PLAN_WEEKS = 52;

/** The largest part of the load of a week in one long run. */
const LONG_RUN_LOAD_SHARE = 0.5;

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

/** The rounding that a sum of loads can have. */
const LOAD_TOLERANCE = 1e-6;

/** The shortest, the longest and the race week time of an easy run, in minutes. */
const EASY_MINUTES = { min: 30, max: 75, step: 5, raceWeek: 30 } as const;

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
  /** The weeks of the last 4 weeks and of the plan, and the week of today so far. */
  readonly past: ReadonlyArray<PastWeek>;
  /** The number of runs in the 28 days before this week. */
  readonly recentRuns: number;
  readonly runDays: RunDays;
  readonly recorded: ReadonlyArray<RecordedRun>;
  readonly kept: ReadonlyArray<KeptRun>;
  readonly history: ReadonlyArray<TemplateRun>;
  readonly adaptations: ReadonlyArray<Adaptation>;
  /** Each slot that a run of the store holds and that the generation cannot use, on any day. */
  readonly usedSlots: ReadonlyArray<string>;
  /** The runs of the stored plan that are still to come and that the generation can change. */
  readonly open: ReadonlyArray<OpenRun>;
  /** What the last generation left. */
  readonly course: PlanCourse | null;
  /** Tells if that generation was for the race of now. */
  readonly isSameRace: boolean;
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
}

/** What one week hands to the next. */
interface PlanState {
  path: LoadPath;
  long: LongRunPath;
  /** The fitness at the end of each week, from 4 weeks before this week on. */
  readonly weekEnds: Array<number>;
  readonly steps: Map<string, TemplateSteps>;
  readonly lastDays: Map<string, number>;
  readonly marks: DayMarks;
  readonly usedSlots: Set<string>;
  /** The longest run of each week, by its Monday. */
  readonly longestKm: Map<number, number>;
  /** The longest run of the last normal week with a run. */
  lastNormalKm: number;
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
  readonly budget: number;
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
  readonly basis: OpenCourse;
  /** The Monday of the first normal week since the start of the course. */
  readonly firstNormalWeek: number;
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
    Arr.map(basis.course.runDays.weekdays, (weekday) => week.start + weekday),
    (day) =>
      day >= input.today &&
      day < input.raceDay - REST_BEFORE_RACE_DAYS &&
      !state.marks.taken.has(day) &&
      !state.marks.closed.has(day),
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

/** The longest run of the 4 weeks before a week, or of the last normal week. */
const recentKm = ({ state }: PlanWork, week: WeekPlan): number =>
  Math.max(
    state.lastNormalKm,
    ...Arr.map([1, 2, 3, 4], (back) => state.longestKm.get(week.start - back * DAYS_PER_WEEK) ?? 0),
  );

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
  const usual = Arr.findFirst(fitting, (day) => weekdayOf(day) === basis.course.runDays.longDay);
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
    const { bench, input, state } = work;
    const target = longRunTargetKm(state.long, draft.week, recentKm(work, draft.week));
    const day = longRunDay(work, draft);
    if (target === 0 || day === null) {
      return target;
    }
    const km = limitNearRace(state.long, target, input.raceDay - day);
    const made = yield* firstFit(
      bench,
      longRunChoices(km, input.runner.speedMps),
      Math.min(draft.room, draft.budget * LONG_RUN_LOAD_SHARE),
    );
    if (made === null) {
      return 0;
    }
    state.marks.long.add(day);
    place(work, draft, "long", day, made);
    return longRunKmOf(made);
  });

/**
 * The number of hard runs to add to a week. The runs from before a break do
 * not count as a base: 6 of them can lie in the one full week before it.
 */
const hardRunCount = (work: PlanWork, { readiness, week }: WeekDraft): number => {
  const { earlier, runDays, startMonday, ...course } = work.basis.course;
  const recentRuns = earlier === undefined ? course.recentRuns : 0;
  const weeksOfPlan = (week.start - startMonday) / DAYS_PER_WEEK;
  if (!hasBaseForHardRuns({ ...readiness, recentRuns, weeksOfPlan })) {
    return 0;
  }
  const hasTwo = week.role.kind === "normal" && runDays.weekdays.length >= TWO_HARD_RUNS_FROM_DAYS;
  const present = Arr.filter(presentRuns(work, week), (run) => run.isHard).length;
  return Math.max(0, (hasTwo ? 2 : 1) - present);
};

const hardRunDay = ({ input, state }: PlanWork, { days }: WeekDraft): number | null =>
  Option.getOrNull(
    Arr.findFirst(
      days,
      (day) => day <= input.raceDay - LAST_HARD_RUN_DAYS && canHoldHard(state.marks, day),
    ),
  );

/** The values of the last hard run of a template and of the next one. */
const stepsOf = ({ input, state }: PlanWork, templateId: string, day: number): TemplateSteps => {
  const values = nextValues(input.history, templateId, day);
  return state.steps.get(templateId) ?? { last: values, next: values };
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
          draft.budget * HARD_RUN_LOAD_SHARE,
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
const maxEasyMinutes = ({ runs, week }: WeekDraft): number => {
  if (week.role.kind === "race") {
    return EASY_MINUTES.raceWeek;
  }
  const longSeconds = Arr.findFirst(runs, (run) => run.slot === `${week.start}:long`).pipe(
    Option.flatMapNullishOr((run) => run.totals.seconds),
    Option.getOrElse(() => EASY_MINUTES.max * 60),
  );
  const steps = Math.floor(longSeconds / 60 / EASY_MINUTES.step);
  return Math.max(EASY_MINUTES.min, Math.min(EASY_MINUTES.max, steps * EASY_MINUTES.step));
};

/** Fills the open days with easy runs of one time. Gives `true` when they cannot get longer. */
const placeEasyRuns = (work: PlanWork, draft: WeekDraft): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const { bench, state } = work;
    const longest = maxEasyMinutes(draft);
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

/**
 * The load that a week asks for before its limit. A short history holds the
 * mean load up to its first normal week, because no limit of fitness checks a rise.
 */
const askedOf = ({ basis, firstNormalWeek, state }: PlanWork, week: WeekPlan): number => {
  const { firstRunDay = null } = basis.course;
  const isShort = hasShortHistory(firstRunDay, week.start);
  const asked = askedLoad(state.path, week.role, isShort);
  const isReturn = state.path.normalLoad < state.path.earlierLoad;
  const isHeld = week.start <= firstNormalWeek && (isReturn || isShort);
  return Math.floor((isHeld ? Math.min(asked, state.path.normalLoad) : asked) * week.factor);
};

/** The load that the limits of fitness let the plan add to a week. A short history has no such limit. */
const addableOf = (
  { basis, state }: PlanWork,
  week: WeekPlan,
  fitness: number,
  fixed: ReadonlyArray<number>,
): number =>
  hasShortHistory(basis.course.firstRunDay ?? null, week.start)
    ? Number.POSITIVE_INFINITY
    : addableLoad({ weekStart: fitness, fourWeeksBefore: state.weekEnds.at(-4) ?? fitness }, fixed);

/** The week in the stored course, or `null` when an adaptation changed since then. */
const storedWeek = ({ basis: { current } }: PlanWork, week: WeekPlan): CourseWeek | null =>
  current !== null && current.start === week.start && current.factor === week.factor
    ? current
    : null;

/** Tells if a week has a day or a run behind it. */
const isStarted = ({ input }: PlanWork, week: WeekPlan): boolean =>
  week.start < input.today || Arr.some(input.recorded, (run) => inWeek(week, run.day));

/** The load that a week asks for and the load that the generation can add to it. */
const draftOf = (work: PlanWork, week: WeekPlan): WeekDraft => {
  const { basis, input, state } = work;
  const { firstRunDay = null, runDays } = basis.course;
  const stored = storedWeek(work, week);
  const fixed = dailyLoads(week, [...input.recorded, ...input.kept]);
  const fixedSum = sum(fixed);
  const fitness = state.weekEnds.at(-1) ?? 0;
  const addable = addableOf(work, week, fitness, fixed);
  const asked = askedOf(work, week);
  const possible = Math.min(asked, Math.floor(fixedSum + addable));
  const budget =
    isStarted(work, week) && stored !== null ? Math.min(possible, stored.budget) : possible;
  const days = openDays(work, week);
  const loadLeft = Math.max(0, Math.min(budget - fixedSum, addable));
  // A week that already started gets the load of the run days that it still has.
  const share = week.start < input.today ? Math.min(1, days.length / runDays.weekdays.length) : 1;
  return {
    week,
    fitness,
    readiness: readinessOn(week.start, firstRunDay, { fitness, form: 0 }),
    fixed,
    budget,
    isWhole: possible === asked && days.length === runDays.weekdays.length,
    loadLeft,
    room: Math.min(loadLeft, asked * share),
    days,
    runs: [],
  };
};

/**
 * The load path after a week. A light week leaves the normal load as it is. A
 * week that a limit lowered, without all its run days, or with runs that
 * cannot get longer does not lower it.
 */
const nextPath = (
  path: LoadPath,
  { budget: asked, isWhole, week }: WeekDraft,
  budget: number,
): LoadPath =>
  week.role.kind === "normal" && week.factor === 1
    ? {
        ...path,
        normalLoad: isWhole && budget === asked ? budget : Math.max(path.normalLoad, budget),
        highestLoad: Math.max(path.highestLoad, budget),
      }
    : path;

const isHardSlot = (slot: string): boolean => Str.includes(":q")(slot);
const isLongSlot = (slot: string): boolean => Str.includes(":long")(slot);

/** Tells if a stored run can stay: nothing else is on its day or too near to it. */
const hasItsPlace = (
  { state: { marks } }: PlanWork,
  { day, slot }: { readonly day: number; readonly slot: string },
): boolean =>
  !marks.taken.has(day) &&
  !marks.closed.has(day) &&
  (!isHardSlot(slot) || canHoldHard(marks, day)) &&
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
      (run) => isAsStored(stored, run) && hasItsPlace(work, run),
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
    const runs = work.basis.isScaled ? null : yield* storedRuns(work, draft.week, stored);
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
const startedWeek = (work: PlanWork, week: WeekPlan): CourseWeek | null =>
  isStarted(work, week) ? storedWeek(work, week) : null;

/** Chooses the runs of a week. Gives `true` when its easy runs cannot get longer. */
const placeRuns = (
  work: PlanWork,
  draft: WeekDraft,
): Effect.Effect<{ readonly isFull: boolean; readonly longRunKm: number }> =>
  Effect.gen(function* () {
    const stored = startedWeek(work, draft.week);
    if (stored !== null && (yield* keepStartedWeek(work, draft, stored))) {
      return { isFull: false, longRunKm: stored.longKm };
    }
    const longRunKm = yield* placeLongRun(work, draft);
    yield* placeHardRuns(work, draft);
    const isFull = yield* placeEasyRuns(work, draft);
    return { isFull, longRunKm };
  });

/** Hands the longest run of a week to the weeks after it. */
const noteLongest = ({ input, state }: PlanWork, { runs, week }: WeekDraft): void => {
  const longest = Math.max(
    state.longestKm.get(week.start) ?? 0,
    ...Arr.map(runs, (run) => Math.round(distanceKmOf(run.totals))),
    ...Arr.map(
      Arr.filter(input.kept, (run) => isActive(run) && inWeek(week, run.day)),
      (run) => Math.round(run.km ?? 0),
    ),
  );
  state.longestKm.set(week.start, longest);
  if (week.role.kind === "normal" && longest > 0) {
    state.lastNormalKm = longest;
  }
};

/** Moves both paths to the next week. A started week of a plan that goes on leaves them as planned. */
const movePaths = (
  { basis: { next }, state }: PlanWork,
  draft: WeekDraft,
  stored: CourseWeek | null,
  { budget, longRunKm }: { readonly budget: number; readonly longRunKm: number },
): void => {
  if (stored !== null && next !== null) {
    const { highestKm, highestLoad, lastKm, normalLoad } = next;
    state.path = { ...state.path, highestLoad, normalLoad };
    state.long = { ...state.long, highestKm, lastKm };
    return;
  }
  state.path = nextPath(state.path, draft, budget);
  state.long = nextLongRuns(state.long, draft.week, longRunKm);
};

/** What a week holds for the next generation. A started week keeps what it had at its start. */
const contentOf = (
  { input }: PlanWork,
  { runs, week }: WeekDraft,
  load: number,
  stored: CourseWeek | null,
): Pick<CourseWeek, "kept" | "planned" | "runs"> =>
  stored === null
    ? {
        planned: load,
        runs: Arr.map(runs, (run) => ({ slot: run.slot, day: run.day, load: run.load })),
        kept: Arr.filter(input.usedSlots, (slot) => isSlotOf(week, slot)).length,
      }
    : { planned: stored.planned, runs: stored.runs, kept: stored.kept };

const buildWeek = (work: PlanWork, week: WeekPlan): Effect.Effect<GeneratedWeek> =>
  Effect.gen(function* () {
    const { input, state } = work;
    const before = stateOf(state.path, state.long);
    const draft = draftOf(work, week);
    const { isFull, longRunKm } = yield* placeRuns(work, draft);
    const loads = dailyLoads(week, [...input.recorded, ...input.kept, ...draft.runs]);
    // The runs of an untouched week are at their longest, so the plan asks for no more load.
    const isUntouched = week.start >= input.today && sum(draft.fixed) === 0;
    const budget =
      isFull && isUntouched ? Math.min(draft.budget, Math.ceil(sum(loads))) : draft.budget;
    const weekEnd = fitnessAfter(draft.fitness, loads);
    const stored = startedWeek(work, week);
    state.weekEnds.push(weekEnd);
    movePaths(work, draft, stored, { budget, longRunKm });
    noteLongest(work, draft);
    state.courseWeeks.push({
      ...before,
      start: week.start,
      factor: week.factor,
      budget,
      longKm: longRunKm,
      ...contentOf(work, draft, sum(loads), stored),
    });
    return {
      weekNumber: week.number,
      start: week.start,
      phase: week.phase,
      isDeload: week.role.kind === "deload",
      isBRace: week.isBRace,
      loadBudget: budget,
      longRunKm,
      fitnessRise: weekEnd - draft.fitness,
      runs: draft.runs,
    };
  });

/** Each week of the plan, from its first Monday, with its adaptations. */
const weeksOf = (input: PlanInput): ReadonlyArray<WeekPlan> =>
  Arr.map(planCalendar(input.firstMonday, input.raceDay, input.raceDistanceM), (week, index) => ({
    ...week,
    ...adaptationOfWeek(input.adaptations, week.start),
    number: index + 1,
  }));

/** The longest run of the 4 weeks before a Monday. */
const longestBefore = (past: ReadonlyArray<PastWeek>, monday: number): number =>
  Math.max(
    0,
    ...Arr.map(
      Arr.filter(past, ({ start }) => start < monday && start >= monday - 4 * DAYS_PER_WEEK),
      (week) => week.longestKm,
    ),
  );

/** The stored course, or a new one from the real training. */
const basisOf = (input: PlanInput, weeks: ReadonlyArray<WeekPlan>): OpenCourse => {
  const startMonday = mondayOf(input.today);
  const fitness = input.weekEndFitness.at(-1) ?? 0;
  const path = startLoadPath(input.meanWeeklyLoad, fitness, input.raceDistanceM);
  const long = startLongRuns(longestBefore(input.past, startMonday), input.raceDistanceM, weeks);
  return openCourse({
    stored: input.course,
    isSameRace: input.isSameRace,
    past: input.past,
    adaptations: input.adaptations,
    fresh: {
      course: {
        startMonday,
        historyFrom: input.historyFrom ?? input.today,
        ...(input.firstRunDay === null ? {} : { firstRunDay: input.firstRunDay }),
        recentRuns: input.recentRuns,
        runDays: input.runDays,
        ceiling: path.ceiling,
        weeks: [],
      },
      state: stateOf(path, long),
      fitness,
    },
  });
};

/** The longest run of the last normal week of the plan with a run, before this week. */
const lastNormalKmOf = (
  { past }: PlanInput,
  { course }: OpenCourse,
  before: ReadonlyArray<WeekPlan>,
): number => {
  const longest = new Map(Arr.map(past, ({ longestKm, start }) => [start, Math.round(longestKm)]));
  const done = Arr.filter(
    Arr.map(
      Arr.filter(
        before,
        ({ role, start }) => role.kind === "normal" && start >= course.startMonday,
      ),
      ({ start }) => longest.get(start) ?? 0,
    ),
    (km) => km > 0,
  );
  return done.at(-1) ?? 0;
};

/** The next values of each template that a normal week of this plan already had. */
const startSteps = (
  { history }: PlanInput,
  { course: { startMonday }, isContinued }: OpenCourse,
  weeks: ReadonlyArray<WeekPlan>,
): Map<string, TemplateSteps> => {
  const normal = new Set(
    Arr.map(
      Arr.filter(weeks, ({ role }) => role.kind === "normal"),
      ({ start }) => start,
    ),
  );
  return isContinued
    ? stepsAfter(Arr.filter(history, ({ day }) => day >= startMonday && normal.has(mondayOf(day))))
    : new Map();
};

/** The history that a template without a step in this plan starts from. */
const historyBefore = (
  { history }: PlanInput,
  { course, isContinued }: OpenCourse,
): ReadonlyArray<TemplateRun> =>
  isContinued ? Arr.filter(history, ({ day }) => day < course.startMonday) : history;

/**
 * The weeks of the plan from the week of today to the week of the race, and
 * the course for the next generation. `raceRefusal` first tells if the race
 * can have a plan.
 */
export const buildPlan = (input: PlanInput): Effect.Effect<BuiltPlan> =>
  Effect.suspend(() => {
    const all = weeksOf(input);
    const thisMonday = mondayOf(input.today);
    const weeks = Arr.filter(all, ({ start }) => start >= thisMonday);
    const before = Arr.filter(all, ({ start }) => start < thisMonday);
    const basis = basisOf(input, weeks);
    const { ceiling } = basis.course;
    const { highestKm, highestLoad, lastKm, normalLoad } = basis.state;
    const earlier = returnLevelOf(basis.course);
    const state: PlanState = {
      path: returnTo({ ceiling, earlierLoad: 0, highestLoad, normalLoad }, earlier.normalLoad),
      long: {
        ...startLongRuns(0, input.raceDistanceM, weeks),
        earlierKm: Math.floor(earlier.longKm),
        highestKm,
        lastKm,
      },
      weekEnds: [...input.weekEndFitness],
      steps: startSteps(input, basis, before.concat(weeks.slice(0, 1))),
      lastDays: new Map(lastDaysOf(input.history)),
      marks: dayMarks(input.recorded, input.kept, input.adaptations, {
        first: input.today - DAYS_PER_WEEK,
        last: input.raceDay + DAYS_PER_WEEK,
      }),
      usedSlots: new Set(input.usedSlots),
      longestKm: new Map(
        Arr.map(input.past, ({ longestKm, start }) => [start, Math.round(longestKm)]),
      ),
      lastNormalKm: lastNormalKmOf(input, basis, before),
      courseWeeks: [],
    };
    const work: PlanWork = {
      input: { ...input, history: historyBefore(input, basis) },
      bench: makeBench(input.runner),
      basis,
      state,
      firstNormalWeek: Arr.findFirst(
        all,
        ({ role, start }) => role.kind === "normal" && start >= basis.course.startMonday,
      ).pipe(Option.match({ onNone: () => thisMonday, onSome: ({ start }) => start })),
    };
    return Effect.map(
      Effect.forEach(weeks, (week) => buildWeek(work, week)),
      (built) => ({
        weeks: built,
        course: { ...basis.course, weeks: [...basis.course.weeks, ...state.courseWeeks] },
      }),
    );
  });

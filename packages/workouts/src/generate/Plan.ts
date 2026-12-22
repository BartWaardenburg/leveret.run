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
  limitNearRace,
  longRunChoices,
  longRunKmOf,
  type LongRunPath,
  longRunTargetKm,
  nextLongRuns,
  startLongRuns,
} from "./LongRun.ts";
import { type DayMarks, dayMarks, hasNear, type KeptRun, type RecordedRun } from "./Marks.ts";
import {
  halved,
  hardTemplates,
  lastDaysOf,
  lowered,
  nextValues,
  raised,
  type TemplateRun,
  type TemplateValues,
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

/** The shortest, the longest and the race week time of an easy run, in minutes. */
const EASY_MINUTES = { min: 30, max: 75, step: 5, raceWeek: 30 } as const;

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
  /** The longest run of the last 4 weeks. */
  readonly longestRunKm: number;
  /** The number of runs in the last 28 days. */
  readonly recentRuns: number;
  readonly runDays: RunDays;
  readonly recorded: ReadonlyArray<RecordedRun>;
  readonly kept: ReadonlyArray<KeptRun>;
  readonly history: ReadonlyArray<TemplateRun>;
  readonly adaptations: ReadonlyArray<Adaptation>;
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
  /** 0 for the week of today. */
  readonly index: number;
}

/** What one week hands to the next. */
interface PlanState {
  path: LoadPath;
  long: LongRunPath;
  /** The fitness at the end of each week, from 4 weeks before this week on. */
  readonly weekEnds: Array<number>;
  readonly values: Map<string, TemplateValues>;
  readonly lastDays: Map<string, number>;
  readonly marks: DayMarks;
  readonly usedSlots: Set<string>;
}

/** The part of a week that is still open while its runs are chosen. */
interface WeekDraft {
  readonly week: WeekPlan;
  /** The fitness at the start of the week. */
  readonly fitness: number;
  readonly readiness: Readiness;
  readonly fixed: ReadonlyArray<number>;
  readonly budget: number;
  room: number;
  days: ReadonlyArray<number>;
  runs: ReadonlyArray<GeneratedRun>;
}

/** The parts that each step of a week reads. */
interface PlanWork {
  readonly input: PlanInput;
  readonly state: PlanState;
  readonly bench: Bench;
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
const openDays = ({ input, state }: PlanWork, week: WeekPlan): ReadonlyArray<number> =>
  Arr.filter(
    Arr.map(input.runDays.weekdays, (weekday) => week.start + weekday),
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

/**
 * The runs of a week that the generation does not change. A run that the
 * runner moved to another week also keeps its place in the week of its slot.
 */
const presentRuns = (
  { input }: PlanWork,
  week: WeekPlan,
): ReadonlyArray<{ readonly isHard: boolean; readonly isLong: boolean }> => [
  ...Arr.filter(input.recorded, (run) => inWeek(week, run.day)),
  ...Arr.filter(
    input.kept,
    (run) =>
      inWeek(week, run.day) ||
      (run.slot !== undefined && Str.startsWith(`${week.start}:`)(run.slot)),
  ),
];

/**
 * The day of the long run: the usual one, else the latest day that fits.
 * `null` when no day fits, or when the week already has a long run. A long
 * run that the runner skipped counts, so it does not come back.
 */
const longRunDay = (work: PlanWork, { days, week }: WeekDraft): number | null => {
  const { input, state } = work;
  if (Arr.some(presentRuns(work, week), (run) => run.isLong)) {
    return null;
  }
  const fitting = Arr.filter(
    days,
    (day) =>
      day <= input.raceDay - LAST_LONG_RUN_DAYS &&
      !state.marks.easyOnly.has(day) &&
      !hasNear(state.marks.long, day, LONG_RUN_GAP_DAYS) &&
      !hasNear(state.marks.hard, day, HARD_TO_LONG_GAP_DAYS),
  );
  const usual = Arr.findFirst(fitting, (day) => weekdayOf(day) === input.runDays.longDay);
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
    const target = longRunTargetKm(state.long, draft.week);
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

/** The number of hard runs to add to a week. */
const hardRunCount = (work: PlanWork, { readiness, week }: WeekDraft): number => {
  const { recentRuns, runDays } = work.input;
  if (!hasBaseForHardRuns({ ...readiness, recentRuns, weeksOfPlan: week.index })) {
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
      (day) =>
        day <= input.raceDay - LAST_HARD_RUN_DAYS &&
        !state.marks.easyOnly.has(day) &&
        !hasNear(state.marks.hard, day, HARD_RUN_GAP_DAYS) &&
        !hasNear(state.marks.long, day, HARD_TO_LONG_GAP_DAYS),
    ),
  );

/** The values that a template starts from in this week, before the load limits. */
const valuesOfWeek = (
  { input, state }: PlanWork,
  { role }: WeekPlan,
  templateId: string,
  day: number,
): TemplateValues => {
  const last = state.values.get(templateId);
  const values = last ?? nextValues(input.history, templateId, day);
  switch (role.kind) {
    case "normal":
      return last === undefined ? values : raised({ templateId, values });
    case "deload":
      return lowered({ templateId, values }) ?? values;
    case "taper":
    case "race":
      return halved(values);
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
          state.values.set(templateId, made.values);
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
 * The load that a week asks for before its limit. The first week of a short
 * history holds the mean load, because no limit of fitness checks a rise.
 */
const askedOf = ({ input, state }: PlanWork, week: WeekPlan): number => {
  const asked = askedLoad(state.path, week.role);
  const isHeld = week.index === 0 && hasShortHistory(input.firstRunDay, week.start);
  return Math.floor((isHeld ? Math.min(asked, state.path.normalLoad) : asked) * week.factor);
};

/** The load that the limits of fitness let the plan add to a week. A short history has no such limit. */
const addableOf = (
  { input, state }: PlanWork,
  week: WeekPlan,
  fitness: number,
  fixed: ReadonlyArray<number>,
): number =>
  hasShortHistory(input.firstRunDay, week.start)
    ? Number.POSITIVE_INFINITY
    : addableLoad(
        { weekStart: fitness, fourWeeksBefore: state.weekEnds[week.index] ?? fitness },
        fixed,
      );

/** The load that a week asks for and the load that the generation can add to it. */
const draftOf = (work: PlanWork, week: WeekPlan): WeekDraft => {
  const { input, state } = work;
  const fixed = dailyLoads(week, [...input.recorded, ...input.kept]);
  const fixedSum = sum(fixed);
  const fitness = state.weekEnds.at(-1) ?? 0;
  const addable = addableOf(work, week, fitness, fixed);
  const asked = askedOf(work, week);
  const budget = Math.min(asked, Math.floor(fixedSum + addable));
  const days = openDays(work, week);
  // A week that already started gets the load of the run days that it still has.
  const share =
    week.start < input.today ? Math.min(1, days.length / input.runDays.weekdays.length) : 1;
  return {
    week,
    fitness,
    readiness: readinessOn(week.start, input.firstRunDay, { fitness, form: 0 }),
    fixed,
    budget,
    room: Math.max(0, Math.min(budget - fixedSum, addable, asked * share)),
    days,
    runs: [],
  };
};

/** The load path after a week. A light week leaves the normal load as it is. */
const nextPath = (path: LoadPath, week: WeekPlan, budget: number): LoadPath =>
  week.role.kind === "normal" && week.factor === 1
    ? { ...path, normalLoad: budget, highestLoad: Math.max(path.highestLoad, budget) }
    : path;

const buildWeek = (work: PlanWork, week: WeekPlan): Effect.Effect<GeneratedWeek> =>
  Effect.gen(function* () {
    const { input, state } = work;
    const draft = draftOf(work, week);
    const longRunKm = yield* placeLongRun(work, draft);
    yield* placeHardRuns(work, draft);
    const isFull = yield* placeEasyRuns(work, draft);
    const loads = dailyLoads(week, [...input.recorded, ...input.kept, ...draft.runs]);
    // The runs of an untouched week are at their longest, so the plan asks for no more load.
    const isUntouched = week.start >= input.today && sum(draft.fixed) === 0;
    const budget =
      isFull && isUntouched ? Math.min(draft.budget, Math.ceil(sum(loads))) : draft.budget;
    const weekEnd = fitnessAfter(draft.fitness, loads);
    state.weekEnds.push(weekEnd);
    state.path = nextPath(state.path, week, budget);
    state.long = nextLongRuns(state.long, week, longRunKm);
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

/** The weeks from the week of today to the week of the race, with their adaptations. */
const weeksOf = (input: PlanInput): ReadonlyArray<WeekPlan> => {
  const calendar = planCalendar(input.firstMonday, input.raceDay, input.raceDistanceM);
  const thisMonday = mondayOf(input.today);
  const weeks = Arr.map(calendar, (week, index) => ({
    ...week,
    ...adaptationOfWeek(input.adaptations, week.start),
    number: index + 1,
    index: (week.start - thisMonday) / DAYS_PER_WEEK,
  }));
  return Arr.filter(weeks, (week) => week.index >= 0);
};

/**
 * The weeks of the plan from the week of today to the week of the race.
 * `raceRefusal` first tells if the race can have a plan.
 */
export const buildPlan = (input: PlanInput): Effect.Effect<ReadonlyArray<GeneratedWeek>> =>
  Effect.suspend(() => {
    const weeks = weeksOf(input);
    const fitness = input.weekEndFitness.at(-1) ?? 0;
    const work: PlanWork = {
      input,
      bench: makeBench(input.runner),
      state: {
        path: startLoadPath(input.meanWeeklyLoad, fitness, input.raceDistanceM),
        long: startLongRuns(input.longestRunKm, input.raceDistanceM, weeks),
        weekEnds: [...input.weekEndFitness],
        values: new Map(),
        lastDays: new Map(lastDaysOf(input.history)),
        marks: dayMarks(input.recorded, input.kept, input.adaptations, {
          first: input.today - DAYS_PER_WEEK,
          last: input.raceDay + DAYS_PER_WEEK,
        }),
        usedSlots: new Set(
          Arr.flatMap(input.kept, (run) => (run.slot === undefined ? [] : [run.slot])),
        ),
      },
    };
    return Effect.forEach(weeks, (week) => buildWeek(work, week));
  });

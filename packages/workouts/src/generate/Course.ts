/**
 * What a plan hands to its next generation, so a runner who follows the plan
 * gets the same plan again
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * Each number in this file is a choice of Leveret.
 */
import { type Adaptation, adaptationOfWeek } from "@leveret/models/PlanAdaptation";
import {
  DAYS_PER_WEEK,
  type LoadPath,
  MIN_START_LOAD,
  returnStartLoad,
} from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import type { RunDays } from "./Calendar.ts";
import { type LongRunPath, longRunsAfterGap } from "./LongRun.ts";

/** The most weeks that tell how much of the plan the runner does. */
const COMPARED_WEEKS = 4;

/** The part of the planned load from which the plan goes on without a change. */
const AS_PLANNED_FROM_SHARE = 0.9;

/** The part of the planned load below which a week counts as missed. */
const MISSED_BELOW_SHARE = 0.5;

/** The missed weeks in a row after which the plan starts again from the real training. */
const RESTART_FROM_WEEKS = 3;

/** The most weeks without a hard run after missed weeks. */
const MAX_EASY_WEEKS = 3;

/** The weeks for which the training before a break counts as the level of the runner. */
const LEVEL_WEEKS = 26;

/** The loads and the lengths that the next week starts from. */
export interface CourseState {
  readonly normalLoad: number;
  readonly highestLoad: number;
  readonly lastKm: number;
  readonly highestKm: number;
}

/** A run that a generation gave to a week. */
export interface CourseRun {
  readonly slot: string;
  readonly day: number;
  readonly load: number;
}

/** One week of a generated plan, with the state at its start. */
export interface CourseWeek extends CourseState {
  /** The Monday. */
  readonly start: number;
  /** The part of the normal load that the adaptations left. */
  readonly factor: number;
  readonly budget: number;
  readonly longKm: number;
  /** The load of all runs of the week. The budget can be higher. */
  readonly planned: number;
  readonly runs: ReadonlyArray<CourseRun>;
  /** The number of slots of this week that the generation did not change. */
  readonly kept: number;
}

/** How far a plan went down with a runner who did less than planned. */
interface CourseCut {
  readonly share: number;
  readonly from: number;
}

/** Missed weeks in a row, and the way back to the level before them. */
interface CourseGap {
  /** The state of the plan before the missed weeks. */
  readonly level: CourseState;
  /** The first Monday below that level. */
  readonly since: number;
  /** The Monday of each missed week. */
  readonly missed: ReadonlyArray<number>;
  /** The Monday on which the way back started. */
  readonly from: number;
}

/** What a plan started from, and each of its weeks since then. */
export interface PlanCourse {
  /** The Monday from which the plan counts its own weeks. `weeks` can also hold the gap before it. */
  readonly startMonday: number;
  /** The first day with a load at that time, or the day of the generation. */
  readonly historyFrom: number;
  /** The start of a short history. Absent with fewer than 2 full weeks before the plan. */
  readonly firstRunDay?: number;
  /** The number of runs in the 28 days before the plan. */
  readonly recentRuns: number;
  readonly runDays: RunDays;
  readonly ceiling: number;
  /** The part of the first plan that is left, and the Monday that lowered it. Absent for all of it. */
  readonly cut?: CourseCut;
  /** The last missed weeks. Absent for a runner without one. */
  readonly gap?: CourseGap;
  readonly weeks: ReadonlyArray<CourseWeek>;
}

/** What the runner did in one week. */
export interface PastWeek {
  /** The Monday. */
  readonly start: number;
  readonly load: number;
  /** The distance of the longest run. */
  readonly longestKm: number;
}

/** The basis of a generation: the stored course or a new one. */
export interface OpenCourse {
  /** The course without the weeks from this week on. */
  readonly course: PlanCourse;
  readonly state: CourseState;
  /** The week of today and the week after it in the stored course. `null` for a new course. */
  readonly current: CourseWeek | null;
  readonly next: CourseWeek | null;
  readonly isContinued: boolean;
  /** Tells if this generation goes on with less or more than the stored course. */
  readonly isScaled: boolean;
}

/** The state of the two paths of a plan. */
export const stateOf = (path: LoadPath, long: LongRunPath): CourseState => ({
  normalLoad: path.normalLoad,
  highestLoad: path.highestLoad,
  lastKm: long.lastKm,
  highestKm: long.highestKm,
});

/** Keeps parts of a kilometre, so the full length comes back when a cut ends. */
const scaledKm = (km: number, share: number): number => Math.round(km * share * 1e6) / 1e6;

const scaledState = (
  { highestKm, highestLoad, lastKm, normalLoad }: CourseState,
  share: number,
): CourseState => ({
  // A new runner stays at the lowest load of a plan.
  normalLoad: Math.max(Math.min(MIN_START_LOAD, normalLoad), normalLoad * share),
  highestLoad: highestLoad * share,
  lastKm: scaledKm(lastKm, share),
  highestKm: scaledKm(highestKm, share),
});

const stateIn = ({ highestKm, highestLoad, lastKm, normalLoad }: CourseState): CourseState => ({
  highestKm,
  highestLoad,
  lastKm,
  normalLoad,
});

const scaledWeek = (week: CourseWeek, share: number): CourseWeek =>
  share === 1
    ? week
    : { ...week, ...scaledState(week, share), budget: Math.floor(week.budget * share) };

/** The planned load of a week with the adaptations of now. The runner can add an illness later. */
const adaptedLoad = (
  { factor, planned, start }: CourseWeek,
  adaptations: ReadonlyArray<Adaptation>,
): number =>
  factor === 0 ? planned : (planned * adaptationOfWeek(adaptations, start).factor) / factor;

/** What a generation knows about the weeks behind it. */
interface Behind {
  readonly thisMonday: number;
  /** The weeks that are over, oldest first. */
  readonly ended: ReadonlyArray<CourseWeek>;
  readonly plannedIn: (week: CourseWeek) => number;
  readonly doneIn: (week: CourseWeek) => number;
  readonly isMissed: (week: CourseWeek) => boolean;
}

const behindOf = ({ adaptations, fresh, past }: CourseInput, { weeks }: PlanCourse): Behind => {
  const thisMonday = fresh.course.startMonday;
  const loads = new Map(Arr.map(past, ({ load, start }) => [start, load]));
  const plannedIn = (week: CourseWeek): number => adaptedLoad(week, adaptations);
  const doneIn = ({ start }: CourseWeek): number => loads.get(start) ?? 0;
  return {
    thisMonday,
    ended: Arr.filter(weeks, ({ start }) => start < thisMonday),
    plannedIn,
    doneIn,
    isMissed: (week) => doneIn(week) < plannedIn(week) * MISSED_BELOW_SHARE,
  };
};

/** The last weeks with a planned load, 4 at most. */
const lastPlanned = (
  { plannedIn }: Behind,
  weeks: ReadonlyArray<CourseWeek>,
): ReadonlyArray<CourseWeek> =>
  Arr.takeRight(
    Arr.filter(weeks, (week) => plannedIn(week) > 0),
    COMPARED_WEEKS,
  );

const sumOver = (weeks: ReadonlyArray<CourseWeek>, loadOf: (week: CourseWeek) => number): number =>
  Arr.reduce(weeks, 0, (sum, week) => sum + loadOf(week));

/**
 * The part of the planned load that the runner did in the last weeks. A missed
 * week does not count here: it gives a gap. `null` without a week to compare.
 */
const doneShare = (behind: Behind, weeks: ReadonlyArray<CourseWeek>): number | null => {
  const trained = Arr.filter(lastPlanned(behind, weeks), (week) => !behind.isMissed(week));
  return trained.length === 0
    ? null
    : sumOver(trained, behind.doneIn) / sumOver(trained, behind.plannedIn);
};

/**
 * The cut that still has its reason. A recording can arrive late, and a runner
 * can enter an illness after it, so the weeks before the cut are compared again.
 */
const validCut = (behind: Behind, cut: CourseCut | undefined): CourseCut | undefined => {
  const before = Arr.filter(behind.ended, ({ start }) => start < (cut?.from ?? 0));
  return (doneShare(behind, before) ?? 1) < AS_PLANNED_FROM_SHARE ? cut : undefined;
};

/**
 * The cut of a plan after a comparison. The same shortfall stays in the
 * comparison for 4 weeks, so a new share replaces a higher one and does not
 * multiply it. After 4 weeks as planned the lower plan counts as the plan.
 */
const nextCut = (behind: Behind, cut: CourseCut | undefined): CourseCut | undefined => {
  const share = doneShare(behind, behind.ended) ?? 1;
  if (share < AS_PLANNED_FROM_SHARE) {
    return cut !== undefined && cut.share <= share ? cut : { share, from: behind.thisMonday };
  }
  const last = lastPlanned(behind, behind.ended);
  const isProven =
    last.length === COMPARED_WEEKS &&
    Arr.every(last, (week) => week.start >= (cut?.from ?? 0) && !behind.isMissed(week));
  return isProven ? undefined : cut;
};

/** The cut of this generation, and what it leaves of the stored course. */
const cutOf = (
  behind: Behind,
  before: CourseCut | undefined,
): { readonly cut: CourseCut | undefined; readonly share: number } => {
  const valid = validCut(behind, before);
  const cut = nextCut(behind, valid);
  // A cut that ends after weeks as planned leaves the lower plan. One without its reason goes back.
  const held = valid === undefined ? 1 : valid.share;
  return { cut, share: (cut?.share ?? held) / (before?.share ?? 1) };
};

/** The missed weeks in a row up to the last one. A week without a planned load does not end them. */
const lastMissed = (
  behind: Behind,
  weeks: ReadonlyArray<CourseWeek>,
): ReadonlyArray<CourseWeek> => {
  const planned = Arr.filter(weeks, (week) => behind.plannedIn(week) > 0);
  const end = Arr.findLastIndex(planned, behind.isMissed).pipe(Option.getOrElse(() => -1));
  const upTo = Arr.take(planned, end + 1);
  const lastTrained = Arr.findLastIndex(upTo, (week) => !behind.isMissed(week));
  return Arr.drop(upTo, Option.getOrElse(lastTrained, () => -1) + 1);
};

/** The state before missed weeks, and the first Monday without it. */
type Level = Pick<CourseGap, "level" | "since">;

/**
 * The level before missed weeks. It is the higher one of the state before
 * them and the level of an earlier gap, when that is at most 26 weeks old.
 */
const levelBefore = (
  { fresh }: CourseInput,
  thisMonday: number,
  levels: ReadonlyArray<Level>,
): Level =>
  Arr.last(
    Arr.sortWith(
      Arr.filter(levels, ({ since }) => since >= thisMonday - LEVEL_WEEKS * DAYS_PER_WEEK),
      ({ level }: Level) => level.normalLoad,
      Order.Number,
    ),
  ).pipe(Option.getOrElse(() => ({ level: fresh.state, since: thisMonday })));

/** The gap of the last 4 weeks that the stored course does not know yet. */
const newGap = (
  input: CourseInput,
  behind: Behind,
  known: CourseGap | undefined,
  share: number,
): CourseGap | null => {
  const { ended, isMissed, thisMonday } = behind;
  const isNew = ({ start }: CourseWeek): boolean => start >= (known?.from ?? 0);
  const missed = lastMissed(behind, ended);
  if (!Arr.some(lastPlanned(behind, ended), (week) => isNew(week) && isMissed(week))) {
    return null;
  }
  const levels = [
    ...(known === undefined ? [] : [known]),
    ...Arr.map(Arr.filter(Arr.take(missed, 1), isNew), (week) => ({
      level: scaledState(week, share),
      since: week.start,
    })),
  ];
  const { level, since } = levelBefore(input, thisMonday, levels);
  return { level, since, missed: Arr.map(missed, ({ start }) => start), from: thisMonday };
};

/** The known gap without the weeks that a late recording or an illness explains. */
const checkedGap = (behind: Behind, gap: CourseGap): CourseGap => {
  const still = new Set(Arr.map(Arr.filter(behind.ended, behind.isMissed), (week) => week.start));
  return { ...gap, missed: Arr.filter(gap.missed, (start) => still.has(start)) };
};

/** What decides between the stored course and a new one. */
export interface CourseInput {
  readonly stored: PlanCourse | null;
  /** Tells if the stored course is for the race of now. Only then can it go on. */
  readonly isSameRace: boolean;
  /** The course from the real training, without weeks, its state and the fitness at its start. */
  readonly fresh: {
    readonly course: PlanCourse;
    readonly state: CourseState;
    readonly fitness: number;
  };
  readonly past: ReadonlyArray<PastWeek>;
  readonly adaptations: ReadonlyArray<Adaptation>;
}

const weekAt = (weeks: ReadonlyArray<CourseWeek>, start: number): CourseWeek | null =>
  Option.getOrNull(Arr.findFirst(weeks, (week) => week.start === start));

/**
 * The state at the start of the way back, from the real training. The fitness
 * counts as it is, also for a short history. It is then too low, and the start
 * stays careful.
 */
const stateAfter = (
  { fitness, state }: CourseInput["fresh"],
  { level }: CourseGap,
): CourseState => {
  const normalLoad = returnStartLoad(state.normalLoad, fitness, level.normalLoad);
  return { ...state, normalLoad, highestLoad: normalLoad };
};

/**
 * The same on the first Monday after the missed weeks, with a shorter long run.
 * It is never above the level, also after weeks with more load than planned.
 */
const stateAfterGap = (fresh: CourseInput["fresh"], gap: CourseGap): CourseState => {
  const normalLoad = Math.min(gap.level.normalLoad, stateAfter(fresh, gap).normalLoad);
  return {
    normalLoad,
    highestLoad: normalLoad,
    ...longRunsAfterGap(gap.level.lastKm, fresh.state.lastKm, gap.missed.length),
  };
};

/** The state at the start of a new course. A new course during the way back goes on with it. */
const startState = (fresh: CourseInput["fresh"], gap: CourseGap | undefined): CourseState => {
  if (gap === undefined) {
    return fresh.state;
  }
  return gap.from === fresh.course.startMonday ? stateAfterGap(fresh, gap) : stateAfter(fresh, gap);
};

/** Tells if a new course would start as the stored one did, so its first week can go on. */
const startsTheSame = (
  stored: PlanCourse,
  current: CourseWeek,
  fresh: CourseInput["fresh"],
): boolean =>
  Equal.equals(
    { ...stored, gap: undefined, historyFrom: 0, weeks: [] },
    { ...fresh.course, gap: undefined, historyFrom: 0 },
  ) && Equal.equals(stateIn(current), startState(fresh, stored.gap));

/** Tells if the stored course can go on: the same race and history, and no long gap. */
const canGoOn = (
  { fresh, isSameRace }: CourseInput,
  stored: PlanCourse,
  current: CourseWeek,
  behind: Behind,
  gap: CourseGap | null,
): boolean => {
  if (!isSameRace || fresh.course.historyFrom < stored.historyFrom) {
    return false;
  }
  if (gap !== null) {
    return gap.missed.length < RESTART_FROM_WEEKS;
  }
  const own = Arr.filter(behind.ended, ({ start }) => start >= stored.startMonday);
  return lastPlanned(behind, own).length > 0 || startsTheSame(stored, current, fresh);
};

/** A course from the real training. It keeps the weeks of a gap, to check them again. */
const newCourse = (
  fresh: CourseInput["fresh"],
  ended: ReadonlyArray<CourseWeek>,
  gap: CourseGap | undefined,
): OpenCourse => ({
  course:
    gap === undefined
      ? fresh.course
      : {
          ...fresh.course,
          gap,
          weeks: Arr.filter(ended, ({ start }) => start >= (gap.missed[0] ?? gap.from)),
        },
  state: startState(fresh, gap),
  current: null,
  next: null,
  isContinued: false,
  isScaled: false,
});

/**
 * The real training as a load of the plan. A runner who does 70 % of the plan
 * would else start at 70 % of what they need, and go down with each gap.
 */
const asPlanned = (
  { course, fitness, state }: CourseInput["fresh"],
  cut: CourseCut | undefined,
): CourseInput["fresh"] => {
  const share = cut?.share ?? 1;
  return {
    course,
    fitness: fitness / share,
    state: { ...state, normalLoad: state.normalLoad / share },
  };
};

/** A course that goes on from another state. No week of the stored plan fits it any more. */
const turned = (course: PlanCourse, state: CourseState): OpenCourse => ({
  course,
  state,
  current: null,
  next: null,
  isContinued: true,
  isScaled: true,
});

/** The higher value of each part of two states. */
const highestOf = (one: CourseState, other: CourseState): CourseState => ({
  normalLoad: Math.max(one.normalLoad, other.normalLoad),
  highestLoad: Math.max(one.highestLoad, other.highestLoad),
  lastKm: Math.max(one.lastKm, other.lastKm),
  highestKm: Math.max(one.highestKm, other.highestKm),
});

/** The gap that is left, or `undefined` when no week of it is missed any more. */
const openGap = (gap: CourseGap | undefined): CourseGap | undefined =>
  gap === undefined || gap.missed.length === 0 ? undefined : gap;

/**
 * Goes on with the stored course, or starts a new one from the real training.
 * A new one is necessary for another race, after 3 missed weeks in a row, or
 * when the store got runs from before the known history.
 */
export const openCourse = (input: CourseInput): OpenCourse => {
  const { fresh, stored } = input;
  if (stored === null) {
    return newCourse(fresh, [], undefined);
  }
  const behind = behindOf(input, stored);
  const { ended, thisMonday } = behind;
  const { cut, share } = cutOf(behind, stored.cut);
  const known =
    stored.gap === undefined
      ? undefined
      : { ...stored.gap, level: scaledState(stored.gap.level, share) };
  const checked = known === undefined ? undefined : checkedGap(behind, known);
  const opened = newGap(input, behind, known, share);
  const gap = opened ?? openGap(checked);
  const current = weekAt(stored.weeks, thisMonday);
  if (current === null || !canGoOn(input, stored, current, behind, opened)) {
    return newCourse(fresh, ended, gap);
  }
  const { cut: _cut, gap: _gap, ...kept } = stored;
  const course = {
    ...kept,
    ...(cut === undefined ? {} : { cut }),
    ...(gap === undefined ? {} : { gap }),
    weeks: ended,
  };
  const now = scaledWeek(current, share);
  const isFilled = checked?.missed.length !== known?.missed.length;
  if (opened !== null) {
    return turned(course, stateAfterGap(asPlanned(fresh, cut), opened));
  }
  if (checked !== undefined && isFilled) {
    const back = gap === undefined ? checked.level : stateAfterGap(asPlanned(fresh, cut), gap);
    return turned(course, highestOf(now, back));
  }
  const next = weekAt(stored.weeks, thisMonday + DAYS_PER_WEEK);
  return {
    course,
    state: stateIn(now),
    current: now,
    next: next === null ? null : scaledWeek(next, share),
    isContinued: true,
    isScaled: share !== 1,
  };
};

/**
 * The Mondays from which a runner can do hard runs again. One missed week
 * needs no wait. A longer gap needs as many weeks as it had, 3 at most.
 */
export const hardRunsFrom = ({ gap, startMonday }: PlanCourse): number => {
  if (gap === undefined || gap.missed.length === 1) {
    return startMonday;
  }
  return gap.from + Math.min(MAX_EASY_WEEKS, gap.missed.length) * DAYS_PER_WEEK;
};

/**
 * What a plan hands to its next generation, so a runner who follows the plan
 * gets the same plan again
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * Each number in this file is a choice of Leveret.
 */
import { type Adaptation, adaptationOfWeek } from "@leveret/models/PlanAdaptation";
import { DAYS_PER_WEEK, type LoadPath, MIN_START_LOAD } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import type { RunDays } from "./Calendar.ts";
import type { LongRunPath } from "./LongRun.ts";

/** The most weeks that tell how much of the plan the runner does. */
const COMPARED_WEEKS = 4;

/** The part of the planned load from which the plan goes on without a change. */
const AS_PLANNED_FROM_SHARE = 0.9;

/** The part of the planned load below which the plan starts again from the real training. */
const RESTART_BELOW_SHARE = 0.5;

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

/** What a plan started from, and each of its weeks since then. */
export interface PlanCourse {
  /** The Monday from which the plan counts its own weeks. */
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

/** The part of a course. A new runner stays at the lowest load of a plan. */
const scaledWeek = (week: CourseWeek, share: number): CourseWeek =>
  share === 1
    ? week
    : {
        ...week,
        normalLoad: Math.max(Math.min(MIN_START_LOAD, week.normalLoad), week.normalLoad * share),
        highestLoad: week.highestLoad * share,
        lastKm: scaledKm(week.lastKm, share),
        highestKm: scaledKm(week.highestKm, share),
        budget: Math.floor(week.budget * share),
      };

/** The planned load of a week with the adaptations of now. The runner can add an illness later. */
const adaptedLoad = (
  { factor, planned, start }: CourseWeek,
  adaptations: ReadonlyArray<Adaptation>,
): number =>
  factor === 0 ? planned : (planned * adaptationOfWeek(adaptations, start).factor) / factor;

/** The part of the planned load that the runner did, and the weeks that show it. */
interface DoneShare {
  readonly share: number;
  readonly weeks: ReadonlyArray<CourseWeek>;
}

/** Compares the last weeks of a plan with a load. `null` when no such week is over. */
const doneShare = (
  ended: ReadonlyArray<CourseWeek>,
  past: ReadonlyArray<PastWeek>,
  adaptations: ReadonlyArray<Adaptation>,
): DoneShare | null => {
  const weeks = Arr.takeRight(
    Arr.filter(ended, (week) => adaptedLoad(week, adaptations) > 0),
    COMPARED_WEEKS,
  );
  if (weeks.length === 0) {
    return null;
  }
  const starts = new Set(Arr.map(weeks, ({ start }) => start));
  const done = Arr.reduce(
    Arr.filter(past, ({ start }) => starts.has(start)),
    0,
    (sum, { load }) => sum + load,
  );
  const planned = Arr.reduce(weeks, 0, (sum, week) => sum + adaptedLoad(week, adaptations));
  return { share: done / planned, weeks };
};

/**
 * The cut that still has its reason. A recording can arrive late, and a runner
 * can enter an illness after it, so the weeks before the cut are compared again.
 */
const validCut = (
  { cut, weeks }: PlanCourse,
  { adaptations, past }: CourseInput,
): CourseCut | undefined => {
  const before = Arr.filter(weeks, ({ start }) => start < (cut?.from ?? 0));
  const share = doneShare(before, past, adaptations)?.share ?? 0;
  return share < AS_PLANNED_FROM_SHARE ? cut : undefined;
};

/**
 * The cut of a plan after a comparison. The same shortfall stays in the
 * comparison for 4 weeks, so a new share replaces a higher one and does not
 * multiply it. After 4 weeks as planned the lower plan counts as the plan.
 */
const nextCut = (
  cut: CourseCut | undefined,
  { share, weeks }: DoneShare,
  thisMonday: number,
): CourseCut | undefined => {
  if (share < AS_PLANNED_FROM_SHARE) {
    return cut !== undefined && cut.share <= share ? cut : { share, from: thisMonday };
  }
  const isProven =
    weeks.length === COMPARED_WEEKS && Arr.every(weeks, ({ start }) => start >= (cut?.from ?? 0));
  return isProven ? undefined : cut;
};

/** What decides between the stored course and a new one. */
export interface CourseInput {
  readonly stored: PlanCourse | null;
  /** The course from the real training, without weeks, and its state. */
  readonly fresh: { readonly course: PlanCourse; readonly state: CourseState };
  readonly past: ReadonlyArray<PastWeek>;
  readonly adaptations: ReadonlyArray<Adaptation>;
}

const weekAt = (weeks: ReadonlyArray<CourseWeek>, start: number): CourseWeek | null =>
  Option.getOrNull(Arr.findFirst(weeks, (week) => week.start === start));

/** Tells if a new course would start as the stored one did, so its first week can go on. */
const startsTheSame = (
  stored: PlanCourse,
  current: CourseWeek,
  { course, state }: CourseInput["fresh"],
): boolean => {
  const { highestKm, highestLoad, lastKm, normalLoad } = current;
  return (
    Equal.equals({ ...stored, historyFrom: 0, weeks: [] }, { ...course, historyFrom: 0 }) &&
    Equal.equals({ highestKm, highestLoad, lastKm, normalLoad }, state)
  );
};

/** The comparison to go on with, or `null` for a new course. */
const continuation = (
  { adaptations, fresh, past }: CourseInput,
  stored: PlanCourse,
  current: CourseWeek,
): DoneShare | null => {
  if (fresh.course.historyFrom < stored.historyFrom) {
    return null;
  }
  const ended = Arr.filter(stored.weeks, ({ start }) => start < current.start);
  const done = doneShare(ended, past, adaptations);
  if (done === null) {
    return startsTheSame(stored, current, fresh) ? { share: 1, weeks: [] } : null;
  }
  return done.share < RESTART_BELOW_SHARE ? null : done;
};

/**
 * Goes on with the stored course, or starts a new one from the real training.
 * A new one is necessary when the runner did less than half of the plan, or
 * when the store got runs from before the known history.
 */
export const openCourse = (input: CourseInput): OpenCourse => {
  const { fresh, stored } = input;
  const thisMonday = fresh.course.startMonday;
  const current = stored === null ? null : weekAt(stored.weeks, thisMonday);
  const done = stored === null || current === null ? null : continuation(input, stored, current);
  if (stored === null || current === null || done === null) {
    return { ...fresh, current: null, next: null, isContinued: false, isScaled: false };
  }
  const { cut: before, ...kept } = stored;
  const valid = validCut(stored, input);
  const cut = nextCut(valid, done, thisMonday);
  // A cut that ends after weeks as planned leaves the lower plan. One without its reason goes back.
  const held = valid === undefined ? 1 : valid.share;
  const share = (cut?.share ?? held) / (before?.share ?? 1);
  const next = weekAt(stored.weeks, thisMonday + DAYS_PER_WEEK);
  const { highestKm, highestLoad, lastKm, normalLoad } = scaledWeek(current, share);
  return {
    course: {
      ...kept,
      ...(cut === undefined ? {} : { cut }),
      weeks: Arr.filter(stored.weeks, ({ start }) => start < thisMonday),
    },
    state: { highestKm, highestLoad, lastKm, normalLoad },
    current: scaledWeek(current, share),
    next: next === null ? null : scaledWeek(next, share),
    isContinued: true,
    isScaled: share !== 1,
  };
};

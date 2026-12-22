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
import type { RunDays } from "./Calendar.ts";
import type { LongRunPath } from "./LongRun.ts";

/** The most weeks that tell how much of the plan the runner does. */
const COMPARED_WEEKS = 4;

/** The part of the planned load from which the plan goes on without a change. */
const AS_PLANNED_FROM_SHARE = 0.9;

/** The part of the planned load below which the plan starts again from the real training. */
const RESTART_BELOW_SHARE = 0.5;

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

/** The training of a runner before a break. A plan that starts again goes back to it. */
interface EarlierLevel {
  readonly normalLoad: number;
  readonly longKm: number;
  /** The Monday of the last week at this load. */
  readonly seen: number;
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
  /** The training before a break, without the cut. Absent for a runner who does not come back from one. */
  readonly earlier?: EarlierLevel;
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
 * The state at the start of a new course. The fitness counts as it is, also
 * for a short history. It is then too low, and the start stays careful.
 */
const startState = (
  { fitness, state }: CourseInput["fresh"],
  earlier: EarlierLevel | undefined,
): CourseState => {
  if (earlier === undefined) {
    return state;
  }
  const normalLoad = returnStartLoad(state.normalLoad, fitness, earlier.normalLoad);
  return { ...state, normalLoad, highestLoad: Math.max(state.highestLoad, normalLoad) };
};

/** Tells if a new course would start as the stored one did, so its first week can go on. */
const startsTheSame = (
  stored: PlanCourse,
  current: CourseWeek,
  fresh: CourseInput["fresh"],
): boolean => {
  const { highestKm, highestLoad, lastKm, normalLoad } = current;
  return (
    Equal.equals(
      { ...stored, earlier: undefined, historyFrom: 0, weeks: [] },
      { ...fresh.course, earlier: undefined, historyFrom: 0 },
    ) &&
    Equal.equals({ highestKm, highestLoad, lastKm, normalLoad }, startState(fresh, stored.earlier))
  );
};

const isBreak = (done: DoneShare | null): boolean =>
  done !== null && done.share < RESTART_BELOW_SHARE;

/** The comparison to go on with, or `null` for a new course. */
const continuation = (
  { fresh, isSameRace }: CourseInput,
  stored: PlanCourse,
  current: CourseWeek,
  done: DoneShare | null,
): DoneShare | null => {
  if (!isSameRace || fresh.course.historyFrom < stored.historyFrom || isBreak(done)) {
    return null;
  }
  return done === null && startsTheSame(stored, current, fresh) ? { share: 1, weeks: [] } : done;
};

/** The normal load that fits what the runner did in a week. More than planned counts as planned. */
const trainedLoad = (
  { factor, normalLoad, planned }: CourseWeek,
  done: PastWeek | undefined,
): number =>
  planned === 0 ? 0 : normalLoad * Math.min(factor, ((done?.load ?? 0) * factor) / planned);

/**
 * The levels that a course shows: its start, which comes from real training,
 * and each 4 weeks in a row. One good week is not a level.
 */
const levelsOf = (
  weeks: ReadonlyArray<CourseWeek>,
  past: ReadonlyArray<PastWeek>,
): ReadonlyArray<EarlierLevel> => {
  const doneIn = new Map(Arr.map(past, (week) => [week.start, week]));
  const start = Arr.map(Arr.take(weeks, 1), ({ lastKm, normalLoad, start: seen }) => ({
    normalLoad,
    longKm: lastKm,
    seen,
  }));
  const trained = Arr.map(weeks, (week) => {
    const done = doneIn.get(week.start);
    return {
      normalLoad: trainedLoad(week, done),
      longKm: Math.min(week.longKm, Math.round(done?.longestKm ?? 0)),
      seen: week.start,
    };
  });
  const rows = Arr.map(trained.slice(COMPARED_WEEKS - 1), ({ seen }, index) => {
    const row = trained.slice(index, index + COMPARED_WEEKS);
    return {
      normalLoad: Arr.reduce(row, 0, (sum, week) => sum + week.normalLoad) / COMPARED_WEEKS,
      longKm: Math.max(...Arr.map(row, (week) => week.longKm)),
      seen,
    };
  });
  return [...start, ...rows];
};

/**
 * The level that a new course goes back to. After a break it is the highest
 * load and the longest long run of the last 26 weeks. Without a break only a
 * return that was not over stays. `undefined` when the runner is at the level.
 */
const earlierLevel = (
  { fresh: { course, state }, past }: CourseInput,
  stored: PlanCourse,
  ended: ReadonlyArray<CourseWeek>,
  afterBreak: boolean,
): EarlierLevel | undefined => {
  const levels = Arr.filter(
    [
      ...(stored.earlier === undefined ? [] : [stored.earlier]),
      ...(afterBreak ? levelsOf(ended, past) : []),
    ],
    ({ seen }) => seen >= course.startMonday - LEVEL_WEEKS * DAYS_PER_WEEK,
  );
  const normalLoad = Math.max(0, ...Arr.map(levels, (level) => level.normalLoad));
  const longKm = Math.max(0, ...Arr.map(levels, (level) => level.longKm));
  if (normalLoad <= state.normalLoad && longKm <= state.lastKm) {
    return undefined;
  }
  const last = Arr.findLast(levels, (level) => level.normalLoad === normalLoad);
  return Option.getOrUndefined(Option.map(last, ({ seen }) => ({ normalLoad, longKm, seen })));
};

const newCourse = (fresh: CourseInput["fresh"], earlier: EarlierLevel | undefined): OpenCourse => ({
  course: { ...fresh.course, ...(earlier === undefined ? {} : { earlier }) },
  state: startState(fresh, earlier),
  current: null,
  next: null,
  isContinued: false,
  isScaled: false,
});

const scaledLevel = (level: EarlierLevel, share: number): EarlierLevel => ({
  ...level,
  normalLoad: level.normalLoad * share,
  longKm: scaledKm(level.longKm, share),
});

/** The load and the long run that a course goes back to, with its cut. 0 for a course without a break. */
export const returnLevelOf = ({
  cut,
  earlier,
}: PlanCourse): Pick<EarlierLevel, "longKm" | "normalLoad"> =>
  earlier === undefined
    ? { longKm: 0, normalLoad: 0 }
    : scaledLevel(earlier, cut === undefined ? 1 : cut.share);

/** The level of a course that goes on. `share` is the part that is left after a cut that ended. */
const levelAfter = (
  earlier: EarlierLevel | undefined,
  share: number,
): Pick<PlanCourse, "earlier"> =>
  earlier === undefined ? {} : { earlier: scaledLevel(earlier, share) };

/** Goes on with a stored course, with the part of it that the comparison leaves. */
const goOn = (
  input: CourseInput,
  stored: PlanCourse,
  current: CourseWeek,
  done: DoneShare,
): OpenCourse => {
  const thisMonday = current.start;
  const { cut: before, earlier, ...kept } = stored;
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
      ...levelAfter(earlier, cut === undefined ? held : 1),
      weeks: Arr.filter(stored.weeks, ({ start }) => start < thisMonday),
    },
    state: { highestKm, highestLoad, lastKm, normalLoad },
    current: scaledWeek(current, share),
    next: next === null ? null : scaledWeek(next, share),
    isContinued: true,
    isScaled: share !== 1,
  };
};

/**
 * Goes on with the stored course, or starts a new one from the real training.
 * A new one is necessary for another race, when the runner did less than half
 * of the plan, or when the store got runs from before the known history.
 */
export const openCourse = (input: CourseInput): OpenCourse => {
  const { adaptations, fresh, past, stored } = input;
  if (stored === null) {
    return newCourse(fresh, undefined);
  }
  const thisMonday = fresh.course.startMonday;
  const ended = Arr.filter(stored.weeks, ({ start }) => start < thisMonday);
  const compared = doneShare(ended, past, adaptations);
  const current = weekAt(stored.weeks, thisMonday);
  const done = current === null ? null : continuation(input, stored, current, compared);
  return current === null || done === null
    ? newCourse(fresh, earlierLevel(input, stored, ended, isBreak(compared)))
    : goOn(input, stored, current, done);
};

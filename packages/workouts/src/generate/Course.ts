/**
 * What a plan hands to its next generation, and what the real training of the
 * runner leaves of that plan
 * (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 *
 * The course holds facts only: what the plan started from, and the full plan
 * from that start. Each generation computes the rest again from the real
 * training, so a late recording or illness needs no correction.
 */
import {
  DAYS_PER_WEEK,
  type FullWeek,
  hasShortHistory,
  startSupport,
  type Support,
  supportAfter,
  supportedLoad,
  wholeLoad,
} from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import type { CalendarWeek, RunDays } from "./Calendar.ts";
import { carriedKmAfter, carriedKmOf, longRunTargetKm } from "./LongRun.ts";

/** The weeks before a plan in which the best training counts as the level of the runner. A choice. */
export const LEVEL_WEEKS = 26;

/** The weeks of a mean load. */
const MEAN_WEEKS = 4;

/** A run that a generation gave to a week. */
export interface CourseRun {
  readonly slot: string;
  readonly day: number;
  readonly load: number;
}

/** One week as the last generation planned it. */
export interface CourseWeek {
  /** The Monday. */
  readonly start: number;
  /** The part of the normal load that the adaptations left. */
  readonly factor: number;
  /** The load that the week asked for, before the limits of fitness and of its runs. */
  readonly asked: number;
  readonly budget: number;
  readonly longKm: number;
  /** The load of all runs of the week. The budget can be higher. */
  readonly planned: number;
  /** The distance of its longest run. */
  readonly longestKm: number;
  readonly runs: ReadonlyArray<CourseRun>;
  /** The number of slots of this week that the generation did not change. */
  readonly kept: number;
}

/** One week of the full plan: without an adaptation, for a runner who did each week before it. */
export interface FullCourseWeek extends FullWeek {
  readonly start: number;
  readonly longKm: number;
}

/** What a plan started from. It stays the same for each generation of the plan. */
export interface CourseBasis {
  readonly startMonday: number;
  /** The day of the first generation. */
  readonly startDay: number;
  /** The first day with a load at that time, or the day of the generation. */
  readonly historyFrom: number;
  /** The start of a short history. Absent with fewer than 2 full weeks before the plan. */
  readonly firstRunDay?: number;
  /** The number of runs in the 28 days before the plan. */
  readonly recentRuns: number;
  readonly runDays: RunDays;
  /** The weekly load before the plan, and the fitness. */
  readonly startLoad: number;
  readonly fitness: number;
  /** The load that the full plan starts from. It is higher than `startLoad` after a break. */
  readonly level: number;
  /** The length of a long run that the weeks before the plan carry. */
  readonly longestKm: number;
}

/** The start of a plan, its full weeks, and the weeks that the next generation can still need. */
export interface PlanCourse extends CourseBasis {
  readonly full: ReadonlyArray<FullCourseWeek>;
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

/**
 * The highest mean load of 4 full weeks in the 26 weeks before a Monday, or 0
 * with a shorter history.
 */
export const bestLoad = (
  past: ReadonlyArray<PastWeek>,
  monday: number,
  historyFrom: number,
): number => {
  const first = Math.max(historyFrom, monday - LEVEL_WEEKS * DAYS_PER_WEEK);
  const loads = Arr.map(
    Arr.filter(past, ({ start }) => start >= first && start < monday),
    (week) => week.load,
  );
  const means = Arr.map(
    Arr.filter(Arr.window(loads, MEAN_WEEKS), (weeks) => weeks.length === MEAN_WEEKS),
    (weeks) => Arr.reduce(weeks, 0, (total, load) => total + load) / MEAN_WEEKS,
  );
  return Math.max(0, ...means);
};

/** The longest run of a past week. */
export const longestIn = (past: ReadonlyArray<PastWeek>, monday: number): number =>
  Arr.findFirst(past, ({ start }) => start === monday).pipe(
    Option.match({ onNone: () => 0, onSome: (week) => week.longestKm }),
  );

/**
 * The length of a long run that the training before a Monday carries. It reads
 * the last 4 weeks with a run and each week off after them.
 */
export const carriedKmBefore = (past: ReadonlyArray<PastWeek>, monday: number): number => {
  const trained = Arr.filter(
    past,
    ({ longestKm, start }) =>
      longestKm > 0 && start < monday && start >= monday - LEVEL_WEEKS * DAYS_PER_WEEK,
  );
  const first = trained.at(-MEAN_WEEKS) ?? trained[0];
  return first === undefined
    ? 0
    : carriedKmOf(
        Arr.makeBy((monday - first.start) / DAYS_PER_WEEK, (index) =>
          longestIn(past, first.start + index * DAYS_PER_WEEK),
        ),
      );
};

/**
 * The stored course when it goes on, else `null`. Another race and runs from
 * before the known history need a new one. In its first week a plan starts
 * again when its start values changed.
 */
export const courseToContinue = (
  stored: PlanCourse | null,
  fresh: CourseBasis,
): PlanCourse | null => {
  if (stored === null || fresh.historyFrom < stored.historyFrom) {
    return null;
  }
  const { full: _full, weeks: _weeks, ...basis } = stored;
  return stored.startMonday < fresh.startMonday ||
    Equal.equals(
      { ...basis, historyFrom: 0, startDay: 0 },
      { ...fresh, historyFrom: 0, startDay: 0 },
    )
    ? stored
    : null;
};

/** A week of the calendar with its adaptations. */
export type CourseCalendarWeek = CalendarWeek & { readonly factor: number };

/** Tells if a week comes after a taper week. It never asks for more than that week. */
export const isAfterTaperWeek = ({ role }: Pick<CalendarWeek, "role">): boolean =>
  role.kind === "race" || (role.kind === "taper" && role.index === 1);

/** What the runner did, or will do, in a week. */
interface WeekDone {
  readonly load: number;
  readonly longestKm: number;
}

/** The part of the full plan that the training supports, from week to week. */
export interface Follower {
  /** The load and the long run that a week asks for. */
  readonly aimOf: (week: CourseCalendarWeek) => { readonly load: number; readonly km: number };
  /** Counts a week. */
  readonly advance: (week: CourseCalendarWeek, done: WeekDone) => void;
  /** The length of a long run that the training carries now. */
  readonly carriedKm: () => number;
}

const NO_WEEK = { load: 0, planned: 0, longKm: 0 } as const;

/** Follows a course from its first week. */
export const followCourse = (
  course: PlanCourse,
  calendar: ReadonlyArray<CourseCalendarWeek>,
): Follower => {
  const {
    firstRunDay = null,
    fitness,
    full,
    level,
    longestKm,
    startDay,
    startLoad,
    startMonday,
  } = course;
  const fullWeeks = new Map(Arr.map(full, (week) => [week.start, week]));
  const fullOf = ({ start }: CalendarWeek): Omit<FullCourseWeek, "start"> =>
    fullWeeks.get(start) ?? NO_WEEK;
  const firstNormal = Arr.findFirst(
    calendar,
    ({ role, start }) => role.kind === "normal" && start >= startMonday,
  ).pipe(Option.getOrUndefined)?.start;
  let support: Support = startSupport(startLoad, fitness, level);
  let carriedKm = longestKm;
  // The load of the taper week before, without its adaptations.
  let taperLoad = Number.POSITIVE_INFINITY;
  const supportedOf = (week: CourseCalendarWeek): number =>
    supportedLoad(support, fullOf(week), {
      isNormal: week.role.kind === "normal",
      isFirst: week.start === firstNormal,
      isShortHistory: hasShortHistory(firstRunDay, week.start),
    });
  const askedOf = (week: CourseCalendarWeek): number =>
    isAfterTaperWeek(week) ? Math.min(supportedOf(week), taperLoad) : supportedOf(week);
  return {
    aimOf: (week) => ({
      load: wholeLoad(askedOf(week) * week.factor),
      km: longRunTargetKm(fullOf(week).longKm, week, carriedKm),
    }),
    advance: (week, { load, longestKm: doneKm }) => {
      // A plan that starts inside a week does not judge that week.
      const isPartial = week.start === startMonday && startDay > startMonday;
      const km = isPartial ? Math.max(carriedKm, doneKm) : doneKm;
      taperLoad = week.role.kind === "taper" ? askedOf(week) : Number.POSITIVE_INFINITY;
      carriedKm = carriedKmAfter(carriedKm, km, week, support.lastShare);
      support = supportAfter(support, fullOf(week), {
        isNormal: week.role.kind === "normal",
        factor: week.factor,
        supported: supportedOf(week),
        done: isPartial ? Number.POSITIVE_INFINITY : load,
      });
    },
    carriedKm: () => carriedKm,
  };
};

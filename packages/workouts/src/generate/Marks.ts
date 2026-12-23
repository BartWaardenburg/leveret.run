/**
 * What the days around a generated run already hold. The plan reads it to
 * keep hard and long runs apart.
 */
import { type Adaptation } from "@leveret/models/PlanAdaptation";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";

/**
 * The largest part of the load of a week in one run. A choice. A run with an
 * unknown load holds this part of its week.
 */
export const LARGEST_RUN_SHARE = 0.6;

/** A run that the runner did. */
export interface RecordedRun {
  readonly day: number;
  readonly load: number;
  readonly isHard: boolean;
  readonly isLong: boolean;
  /** The slot of the plan that the run filled. */
  readonly slot?: string;
}

/** A scheduled run that the generation does not change. */
export interface KeptRun {
  readonly day: number;
  /** The load that is still to come: 0 for a done or a skipped run. */
  readonly load: number;
  /** The stored run does not read, so `load` is 0 and says nothing. */
  readonly hasUnknownLoad?: boolean;
  readonly isHard: boolean;
  readonly isLong: boolean;
  readonly isSkipped: boolean;
  /**
   * The run is done, or its new day before the week of its slot is over. It
   * keeps its place in the week of its slot and marks no day.
   */
  readonly isOver?: boolean;
  /** The planned distance. */
  readonly km?: number;
  /** The slot of a run that a generation made. */
  readonly slot?: string;
}

/** The epoch days with something that limits a generated run. */
export interface DayMarks {
  readonly hard: Set<number>;
  readonly long: Set<number>;
  /** The days with a recorded or a kept run. */
  readonly taken: Set<number>;
  /** The days without any run: an adaptation without capacity, and a B-race. */
  readonly closed: Set<number>;
  /** The days of a vacation. A plan has no run there, but the runner can ask for one. */
  readonly vacation: Set<number>;
  /** The days of an illness, a vacation or a missed week. */
  readonly easyOnly: Set<number>;
}

/** The first and the last day that the rules look at. */
export interface DayWindow {
  readonly first: number;
  readonly last: number;
}

/** The days of an adaptation inside the window. Its dates can lie thousands of years apart. */
const adaptationDays = (
  { endDate, startDate }: Adaptation,
  window: DayWindow,
): ReadonlyArray<number> => {
  const start = parseIsoDateToEpochDay(startDate);
  const end = parseIsoDateToEpochDay(endDate);
  if (start === null || end === null) {
    return [];
  }
  const first = Math.max(start, window.first);
  const last = Math.min(end, window.last);
  return first > last ? [] : Arr.range(first, last);
};

/** The marks that the days of an adaptation get. A B-race is a hard and a long run. */
const marksOfAdaptation = (
  { capacityPct, kind }: Adaptation,
  marks: DayMarks,
): ReadonlyArray<Set<number>> => {
  if (kind === "b_race") {
    return [marks.hard, marks.long, marks.closed];
  }
  return [
    marks.easyOnly,
    ...(capacityPct > 0 ? [] : [marks.closed]),
    ...(kind === "vacation" ? [marks.vacation] : []),
  ];
};

/** Tells if a kept run still comes on its day. */
export const isActive = ({ isOver = false, isSkipped }: KeptRun): boolean => !isSkipped && !isOver;

/** The part of the load of a week that its runs with an unknown load can take. */
export const unknownLoadShare = (
  kept: ReadonlyArray<KeptRun>,
  firstDay: number,
  lastDay: number,
): number =>
  LARGEST_RUN_SHARE *
  Arr.filter(
    kept,
    (run) =>
      run.hasUnknownLoad === true && isActive(run) && run.day >= firstDay && run.day <= lastDay,
  ).length;

/** The marks of the recorded runs, the kept runs and the adaptations. */
export const dayMarks = (
  recorded: ReadonlyArray<RecordedRun>,
  kept: ReadonlyArray<KeptRun>,
  adaptations: ReadonlyArray<Adaptation>,
  window: DayWindow,
): DayMarks => {
  const active = [...recorded, ...Arr.filter(kept, isActive)];
  const daysOf = (runs: ReadonlyArray<{ readonly day: number }>): Set<number> =>
    new Set(Arr.map(runs, (run) => run.day));
  const marks: DayMarks = {
    hard: daysOf(Arr.filter(active, (run) => run.isHard)),
    long: daysOf(Arr.filter(active, (run) => run.isLong)),
    taken: daysOf([...recorded, ...kept]),
    closed: new Set(),
    vacation: new Set(),
    easyOnly: new Set(),
  };
  for (const adaptation of adaptations) {
    for (const target of marksOfAdaptation(adaptation, marks)) {
      for (const day of adaptationDays(adaptation, window)) {
        target.add(day);
      }
    }
  }
  return marks;
};

/** Tells if a mark lies fewer than `gap` days from a day. */
export const hasNear = (marks: ReadonlySet<number>, day: number, gap: number): boolean =>
  Arr.some(Arr.range(day - gap + 1, day + gap - 1), (near) => marks.has(near));

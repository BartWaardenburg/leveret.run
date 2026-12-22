/**
 * What the days around a generated run already hold. The plan reads it to
 * keep hard and long runs apart.
 */
import { type Adaptation } from "@leveret/models/PlanAdaptation";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";

/** A run that the runner did. */
export interface RecordedRun {
  readonly day: number;
  readonly load: number;
  readonly isHard: boolean;
  readonly isLong: boolean;
}

/** A scheduled run that the generation does not change. */
export interface KeptRun {
  readonly day: number;
  /** The load that is still to come: 0 for a done or a skipped run. */
  readonly load: number;
  readonly isHard: boolean;
  readonly isLong: boolean;
  readonly isSkipped: boolean;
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
  /** The days of an illness, a vacation or a missed week. */
  readonly easyOnly: Set<number>;
}

const adaptationDays = ({ endDate, startDate }: Adaptation): ReadonlyArray<number> => {
  const first = parseIsoDateToEpochDay(startDate);
  const last = parseIsoDateToEpochDay(endDate);
  return first === null || last === null || first > last ? [] : Arr.range(first, last);
};

/** The marks that the days of an adaptation get. A B-race is a hard and a long run. */
const marksOfAdaptation = (
  { capacityPct, kind }: Adaptation,
  marks: DayMarks,
): ReadonlyArray<Set<number>> => {
  if (kind === "b_race") {
    return [marks.hard, marks.long, marks.closed];
  }
  return capacityPct > 0 ? [marks.easyOnly] : [marks.easyOnly, marks.closed];
};

/** The marks of the recorded runs, the kept runs and the adaptations. */
export const dayMarks = (
  recorded: ReadonlyArray<RecordedRun>,
  kept: ReadonlyArray<KeptRun>,
  adaptations: ReadonlyArray<Adaptation>,
): DayMarks => {
  const active = [...recorded, ...Arr.filter(kept, (run) => !run.isSkipped)];
  const daysOf = (runs: ReadonlyArray<{ readonly day: number }>): Set<number> =>
    new Set(Arr.map(runs, (run) => run.day));
  const marks: DayMarks = {
    hard: daysOf(Arr.filter(active, (run) => run.isHard)),
    long: daysOf(Arr.filter(active, (run) => run.isLong)),
    taken: daysOf([...recorded, ...kept]),
    closed: new Set(),
    easyOnly: new Set(),
  };
  for (const adaptation of adaptations) {
    for (const target of marksOfAdaptation(adaptation, marks)) {
      for (const day of adaptationDays(adaptation)) {
        target.add(day);
      }
    }
  }
  return marks;
};

/** Tells if a mark lies fewer than `gap` days from a day. */
export const hasNear = (marks: ReadonlySet<number>, day: number, gap: number): boolean =>
  Arr.some(Arr.range(day - gap + 1, day + gap - 1), (near) => marks.has(near));

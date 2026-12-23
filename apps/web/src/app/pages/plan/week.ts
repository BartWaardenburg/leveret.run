/**
 * The days of the week plan: the scheduled runs and the recorded runs of
 * each day, and the sums of a week. The functions are pure.
 */
import type { PlanBlockWeek } from "@leveret/contract/Plan";
import type { SavedRoute } from "@leveret/contract/Routes";
import type { RunSummary } from "@leveret/contract/Runs";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { Workout, WorkoutFamily } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { runDay } from "../../days.ts";
import { finite, runTitle } from "../../format.ts";
import { addDays, dateMillis, mondayOf } from "../../plan.ts";
import { type RunLoad, sumLoads } from "../../runStats.ts";
import { plannedName } from "../../plannedName.ts";
import type { DayRange } from "./scheduleFields.ts";

/** A distance in metres and a load. A missing value is `null`. */
interface Volume {
  readonly metres: number | null;
  readonly load: RunLoad | null;
}

/** One run of a day: a scheduled run, a recorded run, or both when the plan is done. */
export interface WeekEntry {
  readonly key: string;
  readonly state: "planned" | "skipped" | "done";
  readonly name: string;
  readonly family: WorkoutFamily | null;
  /** The planned workout, or `null` for a run without a plan. */
  readonly workout: Workout | null;
  readonly routeName: string | null;
  readonly planned: Volume | null;
  readonly done: Volume | null;
  /** The recorded run, or `null` before the run. */
  readonly runId: string | null;
  /** The scheduled run that the runner can change, or `null`. */
  readonly scheduled: ScheduledRun | null;
}

/** One day of the week plan. */
export interface WeekDay {
  readonly date: string;
  readonly isToday: boolean;
  readonly entries: ReadonlyArray<WeekEntry>;
  /** The sums of the recorded runs of this local date, also of a run whose plan has another day. */
  readonly done: Volume;
  /** The recorded run that can become the done run of the one workout of the day, or `null`. */
  readonly link: PlanLink | null;
}

/** A recorded run without a plan and the scheduled run of its day. */
interface PlanLink {
  readonly scheduled: ScheduledRun;
  readonly runId: string;
}

/** What the week plan reads. */
export interface WeekSources {
  readonly today: string;
  /** The unit of the distances in the workout names. */
  readonly unit: DistanceUnit;
  /** The saved workouts, which tell the typed names. */
  readonly saved: ReadonlyArray<SavedWorkout>;
  readonly scheduled: ReadonlyArray<ScheduledRun>;
  readonly runs: ReadonlyArray<RunSummary>;
  readonly loads: ReadonlyMap<string, RunLoad | null>;
  readonly routes: ReadonlyArray<SavedRoute>;
}

/** The days of one week. */
const WEEK = [0, 1, 2, 3, 4, 5, 6];

/** The number of weeks in which a new run looks for a free day. The read of this week holds them all. */
export const FREE_DAY_WEEKS = 4;

/** The Monday of the week that holds a day. */
export const mondayOfDay = (day: string): string => mondayOf(dateMillis(day) ?? 0);

/** The distance and the load of a recorded run. */
const doneVolume = (run: RunSummary, loads: WeekSources["loads"]): Volume => ({
  metres: finite(run.distanceM),
  load: loads.get(run.id) ?? null,
});

/** The entry of a scheduled run, with its recorded run when it is done. */
const scheduledEntry = (run: ScheduledRun, sources: WeekSources): WeekEntry => {
  const { distanceM, load } = run.totals;
  const recorded = Option.getOrNull(Arr.findFirst(sources.runs, ({ id }) => id === run.runId));
  const route = Option.getOrNull(Arr.findFirst(sources.routes, ({ id }) => id === run.routeId));
  return {
    key: run.id,
    state: run.status,
    name: plannedName(run.workout, sources.saved, sources.unit),
    family: run.workout.family,
    workout: run.workout,
    routeName: route?.name ?? null,
    planned: {
      metres: distanceM ?? null,
      load: load === undefined ? null : { value: load, estimated: false },
    },
    done: recorded === null ? null : doneVolume(recorded, sources.loads),
    runId: run.runId ?? null,
    scheduled: run.status === "done" ? null : run,
  };
};

/** The entry of a recorded run without a plan. */
const recordedEntry = (run: RunSummary, sources: WeekSources): WeekEntry => ({
  key: run.id,
  state: "done",
  name: runTitle(run),
  family: run.family ?? null,
  workout: null,
  routeName: null,
  planned: null,
  done: doneVolume(run, sources.loads),
  runId: run.id,
  scheduled: null,
});

/** The link of a day with exactly one recorded run without a plan and one scheduled run that is not done. */
const linkOf = (
  scheduled: ReadonlyArray<ScheduledRun>,
  recorded: ReadonlyArray<RunSummary>,
): PlanLink | null => {
  const [open, ...others] = Arr.filter(scheduled, ({ status }) => status !== "done");
  const [run, ...runs] = recorded;
  return open === undefined || run === undefined || others.length > 0 || runs.length > 0
    ? null
    : { scheduled: open, runId: run.id };
};

/** The days that the week plan reads: the week before, the two shown weeks and three more to move to. */
export const readRange = (monday: string): DayRange => ({
  from: addDays(monday, -7),
  to: addDays(monday, 34),
});

/**
 * The read of the week plan that starts a number of weeks from the week of
 * today, or none before the day is known. The cards share the read of this week.
 */
export const weekArgs = (
  userId: string,
  today: string | null,
  offset: number,
): (DayRange & { readonly userId: string }) | undefined =>
  today === null ? undefined : { userId, ...readRange(addDays(mondayOfDay(today), offset * 7)) };

/** The seven days from a Monday. A recorded run with a plan shows on the day of its plan only. */
export const weekDays = (monday: string, sources: WeekSources): ReadonlyArray<WeekDay> => {
  const linked = Arr.map(sources.scheduled, (run) => run.runId);
  const free = Arr.filter(sources.runs, (run) => !Arr.contains(linked, run.id));
  return Arr.map(WEEK, (offset) => {
    const date = addDays(monday, offset);
    const planned = Arr.filter(sources.scheduled, (run) => run.date === date);
    const recorded = Arr.filter(free, (run) => runDay(run) === date);
    const done = Arr.map(
      Arr.filter(sources.runs, (run) => runDay(run) === date),
      (run) => doneVolume(run, sources.loads),
    );
    return {
      date,
      isToday: date === sources.today,
      entries: [
        ...Arr.map(planned, (run) => scheduledEntry(run, sources)),
        ...Arr.map(recorded, (run) => recordedEntry(run, sources)),
      ],
      done: {
        metres: sumOf(Arr.map(done, ({ metres }) => metres)),
        load: sumLoads(Arr.map(done, ({ load }) => load)),
      },
      link: linkOf(planned, recorded),
    };
  });
};

/** The first day from today on that has no run yet, or `null` when each day of the next weeks has one. */
export const firstFreeDay = (
  today: string,
  scheduled: ReadonlyArray<ScheduledRun>,
  runs: ReadonlyArray<RunSummary>,
): string | null => {
  const taken = [
    ...Arr.map(
      Arr.filter(scheduled, ({ status }) => status !== "skipped"),
      ({ date }) => date,
    ),
    ...Arr.map(runs, runDay),
  ];
  return Option.getOrNull(
    Arr.findFirst(
      Arr.makeBy(FREE_DAY_WEEKS * 7, (offset) => addDays(today, offset)),
      (day) => !Arr.contains(taken, day),
    ),
  );
};

/** The sum of the known values, or `null` when no value is known. */
const sumOf = (values: ReadonlyArray<number | null | undefined>): number | null => {
  const known = Arr.filter(values, (value) => value !== null && value !== undefined);
  return known.length === 0 ? null : Arr.reduce(known, 0, (sum, value) => sum + value);
};

/** The sums of one week. A sum without a known value is `null`. */
export interface WeekTotals {
  readonly plannedMetres: number | null;
  readonly doneMetres: number | null;
  readonly plannedLoad: RunLoad | null;
  readonly doneLoad: RunLoad | null;
  /** The load of the runs of the week and of the plans that are still to come. */
  readonly expectedLoad: RunLoad | null;
}

/** The sums of a week. A skipped run counts for nothing, and a missed plan is not expected any more. */
export const weekTotals = (days: ReadonlyArray<WeekDay>, today: string): WeekTotals => {
  const kept = Arr.filter(
    Arr.flatMap(days, ({ date, entries }) => Arr.map(entries, (entry) => ({ date, entry }))),
    ({ entry }) => entry.state !== "skipped",
  );
  const doneLoad = sumLoads(Arr.map(days, ({ done }) => done.load));
  const ahead = Arr.filter(kept, ({ date, entry }) => entry.state === "planned" && date >= today);
  return {
    plannedMetres: sumOf(Arr.map(kept, ({ entry }) => entry.planned?.metres)),
    doneMetres: sumOf(Arr.map(days, ({ done }) => done.metres)),
    plannedLoad: sumLoads(Arr.map(kept, ({ entry }) => entry.planned?.load)),
    doneLoad,
    expectedLoad: sumLoads([doneLoad, ...Arr.map(ahead, ({ entry }) => entry.planned?.load)]),
  };
};

/** The load budget of the block week that holds a Monday, or `null` outside the plan. */
export const budgetOf = (weeks: ReadonlyArray<PlanBlockWeek>, monday: string): number | null =>
  Option.getOrNull(
    Option.map(
      Arr.findFirst(weeks, ({ startDate }) => mondayOfDay(startDate) === monday),
      (week) => week.loadBudget,
    ),
  );

/** The change from one load to the next in percent, or `null` without both. */
export const rampOf = (before: number | null, after: number | null): number | null =>
  before === null || after === null || before <= 0 ? null : ((after - before) / before) * 100;

/** The ISO 8601 number of the week of a Monday. */
export const weekNumberOf = (monday: string): number => {
  const thursday = dateMillis(addDays(monday, 3)) ?? 0;
  const year = Number(Str.slice(0, 4)(addDays(monday, 3)));
  const first = dateMillis(`${year}-01-01`) ?? 0;
  return Math.floor((thursday - first) / (7 * 86_400_000)) + 1;
};

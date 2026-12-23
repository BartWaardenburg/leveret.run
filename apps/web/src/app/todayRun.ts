/**
 * The runs of a day on the plan page: the planned and the recorded ones, and
 * the earlier run of the same workout. The functions are pure.
 */
import type { RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { runDay } from "./days.ts";
import { finite, isRep } from "./format.ts";
import { addDays } from "./plan.ts";

/** One run of the day: a plan, a recorded run, or a plan with its recorded run. */
export const DayRun = Schema.Struct({
  key: Schema.String,
  scheduled: Schema.NullOr(ScheduledRun),
  runId: Schema.NullOr(Schema.String),
});

export type DayRun = typeof DayRun.Type;

/** The runs of a day that the runner did not skip. A recorded run with a plan is one run with it. */
export const runsOfDay = (
  day: string,
  scheduled: ReadonlyArray<ScheduledRun>,
  runs: ReadonlyArray<RunSummary>,
): ReadonlyArray<DayRun> => {
  const linked = Arr.map(scheduled, ({ runId }) => runId);
  return [
    ...Arr.map(
      Arr.filter(scheduled, ({ date, status }) => date === day && status !== "skipped"),
      (run): DayRun => ({ key: run.id, scheduled: run, runId: run.runId ?? null }),
    ),
    ...Arr.map(
      Arr.filter(runs, (run) => runDay(run) === day && !Arr.contains(linked, run.id)),
      ({ id }): DayRun => ({ key: id, scheduled: null, runId: id }),
    ),
  ];
};

/** The days before a run in which the card looks for the same workout. */
export const LAST_TIME_DAYS = 180;

/** The days before a day, for the read of the earlier runs. */
export const daysBefore = (day: string): { readonly from: string; readonly to: string } => ({
  from: addDays(day, -LAST_TIME_DAYS),
  to: addDays(day, -1),
});

/** The steps of a workout without their targets, because a progression moves only the targets. */
const structureOf = ({ elements }: Workout): ReadonlyArray<unknown> =>
  Arr.map(elements, (element) =>
    element.type === "step"
      ? { kind: element.kind, end: element.end }
      : {
          count: element.count,
          steps: Arr.map(element.steps, ({ kind, end }) => ({ kind, end })),
        },
  );

/** Tells if two scheduled runs come from the same saved workout or from the same template. */
const isSameSource = (left: ScheduledRun["source"], right: ScheduledRun["source"]): boolean =>
  left.type === "saved"
    ? right.type === "saved" && left.workoutId === right.workoutId
    : right.type === "template" && left.templateId === right.templateId;

/**
 * The last time that the runner did a workout: the newest earlier done run
 * from the same source with the same steps. `null` without one.
 */
export const lastTimeOf = (
  run: ScheduledRun,
  earlier: ReadonlyArray<ScheduledRun>,
): ScheduledRun | null => {
  const structure = structureOf(run.workout);
  const same = Arr.filter(
    earlier,
    (other) =>
      other.status === "done" &&
      other.runId !== undefined &&
      other.date < run.date &&
      isSameSource(run.source, other.source) &&
      Equal.equals(structureOf(other.workout), structure),
  );
  return (
    Arr.sort(same, Order.flip(Order.mapInput(Order.String, ({ date }: ScheduledRun) => date)))[0] ??
    null
  );
};

/** What the runner did in the work steps of a run. */
export interface WorkResult {
  /** The target on the day of the run, in watts. */
  readonly lowWatts: number | null;
  readonly highWatts: number | null;
  readonly doneWatts: number | null;
  readonly inTargetPct: number | null;
}

/** The mean of a value over the time of the steps that have it, or `null`. */
const timedMean = (
  steps: ReadonlyArray<RunStepResult>,
  value: (step: RunStepResult) => number | null,
): number | null => {
  const known = Arr.filter(steps, (step) => finite(value(step)) !== null);
  const seconds = Arr.reduce(known, 0, (sum, step) => sum + step.actualDurationSec);
  return seconds <= 0
    ? null
    : Arr.reduce(known, 0, (sum, step) => sum + (value(step) ?? 0) * step.actualDurationSec) /
        seconds;
};

/** The work steps of a run together, or `null` for a run without work steps. */
export const workResultOf = (
  steps: ReadonlyArray<RunStepResult> | undefined,
): WorkResult | null => {
  const work = Arr.filter(steps ?? [], isRep);
  const [first] = work;
  return first === undefined
    ? null
    : {
        lowWatts: finite(first.plannedMinPowerW),
        highWatts: finite(first.plannedMaxPowerW),
        doneWatts: timedMean(work, ({ averagePowerW }) => averagePowerW),
        inTargetPct: timedMean(work, ({ inTargetPct }) => inTargetPct),
      };
};

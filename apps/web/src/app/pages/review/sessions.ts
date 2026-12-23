/**
 * A workout as a list of planned reps with what the runner did of each one.
 * The run on the page and the equal sessions of the comparison have the same
 * shape, so the tables and the charts of the review read them the same way.
 */
import type {
  EqualSession,
  RunComparisonDocument,
  RunDetailDocument,
  RunStepResult,
  RunSummary,
} from "@leveret/contract/Runs";
import { repState } from "@leveret/models/Comparison";
import { computeEfficiency } from "@leveret/models/Load";
import { plannedWork } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { runClock } from "../../days.ts";
import { averagePace, finite, isRep, numberText, stepPace } from "../../format.ts";
import { type PowerDisplay, powerIn } from "../../units.ts";
import { plannedSteps, STATE_NAMES, type StepState } from "./planSteps.ts";
import { type PowerRange, stepRange, weightedMean } from "./steps.ts";

/** One rep: its values, or only its name when the runner did not do it. */
export interface SessionRep {
  readonly name: string;
  readonly target: PowerRange | null;
  readonly power: number | null;
  readonly heartRateBpm: number | null;
  readonly paceSecPerKm: number | null;
  readonly state: StepState;
}

/** The reps of a run and their averages. The powers are in the unit of the page. */
export interface Session {
  readonly runId: string;
  /** The start on the wall clock of the run. */
  readonly startedAt: number;
  readonly reps: ReadonlyArray<SessionRep>;
  /** The reps that are done. A rep that is cut short does not count. */
  readonly doneCount: number;
  readonly power: number | null;
  readonly heartRateBpm: number | null;
  readonly paceSecPerKm: number | null;
  /** The mean power in watts over the mean heart rate of the reps. */
  readonly efficiency: number | null;
  readonly inTargetPct: number | null;
  readonly tempC: number | null;
  /** The target that each rep with a target has, or `null` when they differ. */
  readonly target: PowerRange | null;
  readonly hasTarget: boolean;
}

/** The pace of the reps together. A rep without a distance does not count. */
const pacePerKm = (steps: ReadonlyArray<RunStepResult>): number | null => {
  const measured = Arr.filter(steps, (step) => step.actualDistanceM > 0);
  return averagePace(
    Arr.reduce(measured, 0, (sum, step) => sum + step.actualDistanceM),
    Arr.reduce(measured, 0, (sum, step) => sum + step.actualDurationSec),
    null,
  );
};

const rangeIn = (range: PowerRange | null, display: PowerDisplay): PowerRange | null => {
  const min = powerIn(range?.min, display);
  const max = powerIn(range?.max, display);
  return min === null || max === null ? null : { min, max };
};

/** The place of a planned rep in its plan, and what the plan of the page says about it. */
interface PlannedRep {
  readonly stepIndex: number;
  /** `null` for a run that the page has no plan of. Its result then gives the state. */
  readonly state: StepState | null;
}

const repOf = (
  step: RunStepResult | undefined,
  state: StepState | null,
  name: string,
  display: PowerDisplay,
): SessionRep =>
  step === undefined
    ? {
        name,
        target: null,
        power: null,
        heartRateBpm: null,
        paceSecPerKm: null,
        state: state ?? "not-done",
      }
    : {
        name: step.name,
        target: rangeIn(stepRange(step), display),
        power: powerIn(step.averagePowerW, display),
        heartRateBpm: finite(step.averageHeartRateBpm),
        paceSecPerKm: step.actualDistanceM > 0 ? stepPace(step) : null,
        state:
          state ??
          repState(
            { durationSec: step.plannedDurationSec, distanceM: step.plannedDistanceM },
            { durationSec: step.actualDurationSec, distanceM: step.actualDistanceM },
          ),
      };

/** The one target of the reps, or `null` when they differ or have none. */
const sharedTarget = (reps: ReadonlyArray<SessionRep>): PowerRange | null => {
  const targets = Arr.flatMap(reps, ({ target }) => (target === null ? [] : [target]));
  return Option.getOrNull(
    Option.filter(Arr.head(targets), (first) =>
      Arr.every(targets, ({ max, min }) => min === first.min && max === first.max),
    ),
  );
};

/** The session of a run from its planned reps and the results of its work steps, in watts. */
export const sessionOf = (
  run: RunSummary,
  plannedReps: ReadonlyArray<PlannedRep>,
  steps: ReadonlyArray<RunStepResult>,
  unit: PowerDisplay["unit"],
): Session => {
  const display = { unit, cpWatts: run.cpWatts ?? null };
  const reps = Arr.map(plannedReps, ({ state, stepIndex }, index) =>
    repOf(
      Option.getOrUndefined(Arr.findFirst(steps, (step) => step.stepIndex === stepIndex)),
      state,
      `Rep ${index + 1} / ${plannedReps.length}`,
      display,
    ),
  );
  const powerW = weightedMean(steps, (step) => step.averagePowerW);
  const heartRateBpm = weightedMean(steps, (step) => step.averageHeartRateBpm);
  return {
    runId: run.id,
    startedAt: runClock(run),
    reps,
    doneCount: Arr.filter(reps, ({ state }) => state === "done").length,
    power: powerIn(powerW, display),
    heartRateBpm,
    paceSecPerKm: pacePerKm(steps),
    efficiency:
      powerW === null || heartRateBpm === null ? null : computeEfficiency(powerW, heartRateBpm),
    inTargetPct: weightedMean(steps, (step) => step.inTargetPct),
    tempC: finite(run.weather?.tempC),
    target: sharedTarget(reps),
    hasTarget: Arr.some(reps, ({ target }) => target !== null),
  };
};

/**
 * The run on the page as a session, on the steps of its trim. Each rep has the
 * state of the steps table, which counts against the plan before the trim.
 */
export const shownSession = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  unit: PowerDisplay["unit"],
): Session => {
  const planned =
    detail.planned === undefined
      ? Arr.filter(detail.stepResults ?? [], isRep)
      : plannedWork(detail.planned.workout);
  const states = new Map(
    Arr.map(plannedSteps(detail, steps), ({ state, step }) => [step.stepIndex, state]),
  );
  return sessionOf(
    detail.run,
    Arr.map(planned, ({ stepIndex }) => ({
      stepIndex,
      state: states.get(stepIndex) ?? "not-done",
    })),
    Arr.filter(steps, isRep),
    unit,
  );
};

/** The equal earlier sessions, newest first. A run that the run list does not hold is left out. */
export const earlierSessions = (
  sessions: RunComparisonDocument["sessions"],
  runs: ReadonlyArray<RunSummary>,
  unit: PowerDisplay["unit"],
): ReadonlyArray<Session> =>
  Arr.flatMap(sessions, ({ plannedStepIndexes, runId, steps }: EqualSession) =>
    Option.match(
      Arr.findFirst(runs, ({ id }) => id === runId),
      {
        onNone: () => [],
        onSome: (run) => [
          sessionOf(
            run,
            Arr.map(plannedStepIndexes, (stepIndex) => ({ stepIndex, state: null })),
            steps,
            unit,
          ),
        ],
      },
    ),
  );

/** Tells if two sessions did the same reps in full, so their averages compare. */
export const hasSameReps = (one: Session, other: Session): boolean =>
  Arr.every(
    one.reps,
    ({ state }, index) =>
      (state === "done" || state === "not-done") && state === other.reps[index]?.state,
  );

/** The newest earlier session when it did the same reps as the first one, for the changes of the averages. */
export const sameRepsBefore = ([now, before]: ReadonlyArray<Session>): Session | null =>
  now !== undefined && before !== undefined && hasSameReps(now, before) ? before : null;

/** The value of a rep as text, or the state of a rep without a result. */
export const repText = (rep: SessionRep | undefined, value: number | null): string =>
  rep === undefined || rep.state === "not-done"
    ? STATE_NAMES["not-done"]
    : rep.state === "trimmed" && value === null
      ? STATE_NAMES.trimmed
      : numberText(value);

/** The target of a session as text: its range, `Mixed` for reps with different targets, or `-`. */
export const targetText = ({ hasTarget, target }: Session): string =>
  target !== null
    ? `${numberText(target.min)}\u2013${numberText(target.max)}`
    : hasTarget
      ? "Mixed"
      : "-";

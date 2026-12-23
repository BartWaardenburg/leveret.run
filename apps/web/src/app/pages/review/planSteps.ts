/**
 * The plan of a run step by step, with what the runner did of each step. The
 * watch records only the steps that it started, so the other steps come from
 * the planned workout.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import type { WorkoutStepTarget } from "@leveret/contract/Workout";
import { type PlannedExtent, repState, type RepState } from "@leveret/models/Comparison";
import { flattenSteps, plannedWork, workNames } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { isRep } from "../../format.ts";
import { stripSteps } from "../../workoutCatalogue.ts";
import { type PowerRange, stepRange } from "./steps.ts";

/** What became of a planned step. The trim of the run removed a step that is `trimmed`. */
export type StepState = RepState | "trimmed";

/** The name of each state that is not a full step. */
export const STATE_NAMES: Readonly<Record<Exclude<StepState, "done">, string>> = {
  "not-done": "Not done",
  "cut-short": "Cut short",
  trimmed: "Trimmed",
};

/** A step of the plan with its result in the run, or with a result without values. */
export interface PlannedStep {
  readonly state: StepState;
  readonly step: RunStepResult;
  /** The planned time or distance. The trim of a run can shorten the ones of `step`. */
  readonly planned: PlannedExtent;
  /** The target of the scheduled workout, or the recorded one of a run without a scheduled run. */
  readonly target: WorkoutStepTarget | PowerRange | null;
  /** The time that a drawing gives to the planned step, in seconds. */
  readonly drawnSeconds: number;
}

/** What the runner did of a step, on the original timeline and after the trim. */
const stepState = (
  planned: PlannedExtent,
  recorded: RunStepResult | null,
  shown: RunStepResult | null,
): StepState => {
  const stateOf = (step: RunStepResult | null): RepState =>
    repState(
      planned,
      step === null
        ? null
        : { durationSec: step.actualDurationSec, distanceM: step.actualDistanceM },
    );
  const state = stateOf(shown);
  return state !== "done" && stateOf(recorded) !== state ? "trimmed" : state;
};

/** The result of a step that the runner did not do. */
const NO_VALUES = {
  startedAtSec: 0,
  endedAtSec: 0,
  actualDurationSec: 0,
  actualDistanceM: 0,
  averagePowerW: null,
  averageHeartRateBpm: null,
  averageSpeedMps: null,
  plannedMinPowerW: null,
  plannedMaxPowerW: null,
  inTargetPct: null,
} as const;

const atIndex = (steps: ReadonlyArray<RunStepResult>, stepIndex: number): RunStepResult | null =>
  Option.getOrNull(Arr.findFirst(steps, (step) => step.stepIndex === stepIndex));

/** The steps of a run without a scheduled run: only the ones that it recorded. */
const recordedSteps = (
  recorded: ReadonlyArray<RunStepResult>,
  steps: ReadonlyArray<RunStepResult>,
): ReadonlyArray<PlannedStep> =>
  Arr.map(steps, (step) => {
    const before = atIndex(recorded, step.stepIndex) ?? step;
    const planned = { durationSec: before.plannedDurationSec, distanceM: before.plannedDistanceM };
    return {
      state: stepState(planned, before, step),
      step,
      planned,
      target: stepRange(before),
      drawnSeconds: before.plannedDurationSec ?? before.actualDurationSec,
    };
  });

/**
 * Each step of the plan of a run in order. `steps` are the steps on the shown
 * timeline. A run without a scheduled run has only the steps that it
 * recorded. So has a run without recorded work, because it does not tell what
 * the runner did of the plan.
 */
export const plannedSteps = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): ReadonlyArray<PlannedStep> => {
  const recorded = Arr.filter(detail.stepResults ?? [], (step) => step.isLap !== true);
  if (detail.planned === undefined || recorded.length === 0) {
    return recordedSteps(recorded, steps);
  }
  const { workout } = detail.planned;
  const drawn = stripSteps(workout);
  const works = plannedWork(workout);
  const names = workNames(Arr.map(works, ({ stepIndex }) => drawn[stepIndex]?.label ?? ""));
  const nameAt = new Map(Arr.zipWith(works, names, ({ stepIndex }, name) => [stepIndex, name]));
  return Arr.map(
    Arr.zip(drawn, flattenSteps(workout.elements)),
    ([{ kind, label, seconds }, { end, target }], stepIndex) => {
      const planned = {
        durationSec: end.type === "seconds" ? end.seconds : null,
        distanceM: end.type === "meters" ? end.meters : null,
      };
      const shown = atIndex(steps, stepIndex);
      return {
        state: stepState(planned, atIndex(recorded, stepIndex), shown),
        step: shown ?? {
          ...NO_VALUES,
          stepIndex,
          name: nameAt.get(stepIndex) ?? label,
          kind,
          plannedDurationSec: planned.durationSec,
          plannedDistanceM: planned.distanceM,
        },
        planned,
        target,
        drawnSeconds: seconds,
      };
    },
  );
};

/** Tells if the runner started the step and the trim keeps it. */
export const hasResult = ({ step }: PlannedStep): boolean => step.endedAtSec > step.startedAtSec;

/** The done reps and the planned reps, such as 3 of 5. */
export const repCount = (
  plan: ReadonlyArray<PlannedStep>,
): { readonly done: number; readonly planned: number } => {
  const reps = Arr.filter(plan, ({ step }) => isRep(step));
  return { done: Arr.filter(reps, ({ state }) => state === "done").length, planned: reps.length };
};

/** The done reps of the planned ones, such as `3 of 5 reps`. */
export const repCountText = (plan: ReadonlyArray<PlannedStep>): string => {
  const { done, planned } = repCount(plan);
  return `${done} of ${planned} ${planned === 1 ? "rep" : "reps"}`;
};

/** Tells if a run left its plan: a warm-up, a rep or a cool-down is not done, cut short or trimmed. */
export const leftPlan = (plan: ReadonlyArray<PlannedStep>): boolean =>
  Arr.some(plan, ({ state, step }) => state !== "done" && step.kind !== "recovery");

/** A row of the steps table: one step, or a set of reps with one plan and one recovery between them. */
type StepGroup =
  | { readonly _tag: "step"; readonly item: PlannedStep }
  | { readonly _tag: "set"; readonly reps: Arr.NonEmptyReadonlyArray<PlannedStep> };

/** The most reps that the steps table shows without sets. */
const MAX_SINGLE_REPS = 8;

const isSamePlan = (one: PlannedStep, other: PlannedStep): boolean =>
  one.planned.durationSec === other.planned.durationSec &&
  one.planned.distanceM === other.planned.distanceM &&
  Equal.equals(one.target, other.target);

/** The recovery before a rep as one text, so two recoveries compare. */
const restText = (rests: ReadonlyArray<PlannedStep>): string =>
  Arr.join(
    Arr.map(rests, ({ planned }) => `${planned.durationSec}/${planned.distanceM}`),
    " ",
  );

/** The reps of a plan in sets, each rep with the recovery before it. */
const repSets = (
  reps: ReadonlyArray<{ readonly item: PlannedStep; readonly rest: string }>,
): ReadonlyArray<Arr.NonEmptyReadonlyArray<PlannedStep>> => {
  const sets: Array<Arr.NonEmptyReadonlyArray<PlannedStep>> = [];
  let inside: string | null = null;
  for (const { item, rest } of reps) {
    const last = sets.at(-1);
    if (last !== undefined && isSamePlan(last[0], item) && (inside ?? rest) === rest) {
      sets[sets.length - 1] = Arr.append(last, item);
      inside = rest;
    } else {
      sets.push([item]);
      inside = null;
    }
  }
  return sets;
};

/**
 * The steps of the plan without the recoveries. A plan with more than
 * `MAX_SINGLE_REPS` reps groups them in sets. A new set starts at a rep with
 * another plan, and after a recovery that differs from the one inside the set.
 * A rep alone is a step.
 */
export const stepGroups = (plan: ReadonlyArray<PlannedStep>): ReadonlyArray<StepGroup> => {
  const shown = Arr.filter(plan, ({ step }) => step.kind !== "recovery");
  if (repCount(plan).planned <= MAX_SINGLE_REPS) {
    return Arr.map(shown, (item) => ({ _tag: "step", item }));
  }
  const reps = Arr.flatMap(plan, (item, index) => {
    const before = Arr.takeWhile(
      Arr.reverse(Arr.take(plan, index)),
      ({ step }) => step.kind === "recovery",
    );
    return isRep(item.step) ? [{ item, rest: restText(before) }] : [];
  });
  const setAt = new Map(Arr.map(repSets(reps), (set) => [set[0].step.stepIndex, set] as const));
  return Arr.flatMap(shown, (item): ReadonlyArray<StepGroup> => {
    if (!isRep(item.step)) {
      return [{ _tag: "step", item }];
    }
    const set = setAt.get(item.step.stepIndex);
    if (set === undefined) {
      return [];
    }
    return [set.length === 1 ? { _tag: "step", item } : { _tag: "set", reps: set }];
  });
};

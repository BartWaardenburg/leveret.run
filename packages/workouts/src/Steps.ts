/**
 * The steps of a workout in the order that the runner does them.
 */
import type { Workout, WorkoutElement, WorkoutStep } from "@leveret/contract/Workout";
import type { PlannedExtent } from "@leveret/models/Comparison";
import * as Arr from "effect/Array";

/** The number of steps of a workout after its repeats, without building them. */
export const countSteps = (elements: ReadonlyArray<WorkoutElement>): number =>
  Arr.reduce(
    elements,
    0,
    (sum, element) => sum + (element.type === "step" ? 1 : element.count * element.steps.length),
  );

/** The steps of a workout in order, with each repeat unrolled. */
export const flattenSteps = (elements: ReadonlyArray<WorkoutElement>): ReadonlyArray<WorkoutStep> =>
  Arr.flatMap(elements, (element) =>
    element.type === "step"
      ? [element]
      : Arr.flatMap(element.count < 1 ? [] : Arr.range(1, element.count), () => element.steps),
  );

/** A work step of a workout: its place in the steps, and its planned time or distance. */
export interface PlannedWorkStep extends PlannedExtent {
  readonly stepIndex: number;
}

/** The work steps of a workout in order, with each repeat unrolled. */
export const plannedWork = (workout: Workout): ReadonlyArray<PlannedWorkStep> =>
  Arr.flatMap(flattenSteps(workout.elements), ({ end, kind }, stepIndex) =>
    kind === "work"
      ? [
          {
            stepIndex,
            durationSec: end.type === "seconds" ? end.seconds : null,
            distanceM: end.type === "meters" ? end.meters : null,
          },
        ]
      : [],
  );

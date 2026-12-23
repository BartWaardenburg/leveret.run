/** The names of planned workouts. */
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { shownName } from "@leveret/workouts/Name";
import * as Arr from "effect/Array";
import type { AsyncResult } from "effect/reactivity";
import { shownValue } from "./leveret.ts";

/** The saved workouts of a read, or none before the first answer. */
export const savedWorkoutsOf = (
  result: AsyncResult.AsyncResult<{ readonly workouts: ReadonlyArray<SavedWorkout> }, unknown>,
): ReadonlyArray<SavedWorkout> => shownValue(result)?.workouts ?? [];

/**
 * The name of a planned workout for a runner who reads distances in `unit`. The
 * workout is a copy without the flag of a typed name, so the saved workout with
 * its identifier and its name tells that the runner typed the name.
 */
export const plannedName = (
  workout: Workout,
  saved: ReadonlyArray<SavedWorkout>,
  unit: DistanceUnit,
): string =>
  shownName(
    workout,
    unit,
    !Arr.some(
      saved,
      (item) => !item.autoName && item.id === workout.id && item.workout.name === workout.name,
    ),
  );

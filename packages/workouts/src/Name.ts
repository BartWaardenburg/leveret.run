/**
 * The automatic name of a workout. One rule names a workout on the web, on
 * the phone and in the API, for example "7 x 4 min threshold".
 */
import type {
  Workout,
  WorkoutFamily,
  WorkoutRepeat,
  WorkoutStep,
  WorkoutStepEnd,
} from "@leveret/contract/Workout";
import { MAX_WORKOUT_NAME_LENGTH } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { flattenSteps } from "./Steps.ts";

const FAMILY_TITLES: Readonly<Record<WorkoutFamily, string>> = {
  easy: "Easy",
  reps: "Reps",
  long: "Long",
  steady_hard: "Steady hard",
  test: "Test",
};

/** A number with at most one decimal, for example `18` or `7.5`. */
const short = (value: number): string => String(Math.round(value * 10) / 10);

const durationText = (seconds: number): string => {
  const whole = Math.round(seconds);
  if (whole % 60 === 0 && whole > 0) {
    return `${whole / 60} min`;
  }
  return whole < 60
    ? `${whole} s`
    : `${Math.floor(whole / 60)}:${Str.padStart(2, "0")(String(whole % 60))}`;
};

const distanceText = (meters: number): string =>
  meters >= 1000 && meters % 1000 === 0 ? `${meters / 1000} km` : `${Math.round(meters)} m`;

/** The end of a step in words, or `null` for a step until the button. */
const endText = (end: WorkoutStepEnd): string | null => {
  switch (end.type) {
    case "seconds":
      return durationText(end.seconds);
    case "meters":
      return distanceText(end.meters);
    case "button":
      return null;
  }
};

/** `4 min threshold` for a work step, or `null` for a step until the button. */
const workText = (step: WorkoutStep): string | null => {
  const end = endText(step.end);
  return end === null ? null : `${end} ${Str.toLowerCase(step.name)}`;
};

const isWork = (step: WorkoutStep): boolean => step.kind === "work";

/** `5 x 4 min threshold` for a repeat with one work step, else `null`. */
const repeatText = (repeat: WorkoutRepeat): string | null => {
  const [work, ...others] = Arr.filter(repeat.steps, isWork);
  if (work === undefined || others.length > 0) {
    return null;
  }
  const text = workText(work);
  return text === null ? null : `${repeat.count} x ${text}`;
};

/** The name of a workout whose work is only in repeats, or `null`. */
const repeatsText = (repeats: ReadonlyArray<WorkoutRepeat>): string | null => {
  const texts = Arr.map(repeats, repeatText);
  const named = Arr.filter(texts, (text) => text !== null);
  return named.length === texts.length ? Arr.join(named, " and ") : null;
};

/** The name of a workout without a repeat, or `null`. */
const singleText = (workout: Workout, steps: ReadonlyArray<WorkoutStep>): string | null => {
  const [work, ...others] = Arr.filter(steps, isWork);
  if (work === undefined || others.length > 0) {
    return null;
  }
  if (work.end.type !== "meters") {
    return workText(work);
  }
  const meters = Arr.reduce(
    steps,
    0,
    (sum, step) => sum + (step.end.type === "meters" ? step.end.meters : 0),
  );
  return `${short(meters / 1000)} km ${Str.toLowerCase(FAMILY_TITLES[workout.family])}`;
};

/** `Test 70 min`, or the family alone when a step has no fixed time. */
const familyText = (workout: Workout, steps: ReadonlyArray<WorkoutStep>): string => {
  const title = FAMILY_TITLES[workout.family];
  const timed = Arr.every(steps, (step) => step.end.type === "seconds");
  const seconds = Arr.reduce(
    steps,
    0,
    (sum, step) => sum + (step.end.type === "seconds" ? step.end.seconds : 0),
  );
  const minutes = Math.round(seconds / 60);
  return timed && minutes > 0 ? `${title} ${minutes} min` : title;
};

/**
 * The name that follows from the structure of a workout:
 * - work in repeats: each repeat as `<count> x <work end> <work step>`, joined with "and";
 * - one timed work step and no repeat: `<work end> <work step>`;
 * - one distance work step and no repeat: the kilometres of all distance steps and the family;
 * - another structure, or a name above the length limit: the family and the total minutes.
 */
export const structureName = (workout: Workout): string => {
  const steps = flattenSteps(workout.elements);
  const repeats: Array<WorkoutRepeat> = [];
  const single: Array<WorkoutStep> = [];
  for (const element of workout.elements) {
    if (element.type === "repeat") {
      repeats.push(element);
    } else {
      single.push(element);
    }
  }
  const name =
    repeats.length === 0
      ? singleText(workout, single)
      : Option.isSome(Arr.findFirst(single, isWork))
        ? null
        : repeatsText(repeats);
  return name === null || name.length > MAX_WORKOUT_NAME_LENGTH ? familyText(workout, steps) : name;
};

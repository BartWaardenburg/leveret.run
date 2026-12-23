/** The form of the goal race: its fields as texts, and the goal race that they give. */
import type { GoalRace } from "@leveret/contract/Plan";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  goalClockText,
  goalSeconds,
  parseGoalClock,
  RACE_METRES,
  RACE_NAMES,
  type RaceDistance,
  raceDistanceOf,
} from "../../plan.ts";
import { distanceInput, distanceText, typedMetres } from "../../units.ts";

/** The choices of the distance: the race distances, and another length. */
export const DistanceChoice = Schema.Literals(["5k", "10k", "half", "marathon", "other"]);

type DistanceChoice = typeof DistanceChoice.Type;

export const GoalForm = Schema.Struct({
  name: Schema.String,
  distance: DistanceChoice,
  /** The length of another distance, in the unit of the runner. */
  length: Schema.String,
  date: Schema.String,
  time: Schema.String,
});

export type GoalForm = typeof GoalForm.Type;

/** The name of each choice. */
export const CHOICE_NAMES: Readonly<Record<DistanceChoice, string>> = {
  ...RACE_NAMES,
  other: "Other",
};

/** The form of a goal race, or the empty form of a half marathon. */
export const goalFormOf = (race: GoalRace | null, unit: DistanceUnit): GoalForm => {
  if (race === null) {
    return { name: "", distance: "half", length: "", date: "", time: "" };
  }
  const metres = race.distanceKm * 1000;
  const distance: RaceDistance | null = raceDistanceOf(metres);
  const form: GoalForm = {
    name: race.name,
    distance: distance ?? "other",
    length: distance === null ? distanceInput(metres, unit) : "",
    date: race.date,
    time: "",
  };
  // The form reads the time for its own rounded length.
  return { ...form, time: goalClockText(goalSeconds(race), goalMetres(form, unit) ?? metres) };
};

/** The length of the race in metres, or `null` while the text of another length is not a length. */
export const goalMetres = (form: GoalForm, unit: DistanceUnit): number | null => {
  if (form.distance !== "other") {
    return RACE_METRES[form.distance];
  }
  const metres = typedMetres(form.length, unit);
  return metres !== null && metres > 0 ? metres : null;
};

/** The typed goal time in seconds, or `null`. */
export const goalTime = (form: GoalForm, unit: DistanceUnit): number | null => {
  const metres = goalMetres(form, unit);
  return metres === null ? null : parseGoalClock(form.time, metres);
};

/** Tells if the race date is a day from today on. Without today, each day counts. */
export const isRaceDay = (date: string, today: string | null): boolean =>
  parseIsoDateToEpochDay(date) !== null && (today === null || date >= today);

/**
 * The goal race that the form gives, or `null` while a field is not valid. A
 * race that keeps its distance keeps its exact length, and the width of its
 * goal range. A race without a name takes the name of its distance.
 */
export const goalRaceOf = (
  form: GoalForm,
  previous: GoalRace | null,
  today: string | null,
  unit: DistanceUnit,
): GoalRace | null => {
  const metres = goalMetres(form, unit);
  const seconds = goalTime(form, unit);
  if (metres === null || seconds === null || !isRaceDay(form.date, today)) {
    return null;
  }
  const opened = goalFormOf(previous, unit);
  const isSameLength =
    previous !== null && opened.distance === form.distance && opened.length === form.length;
  const typed = Str.trim(form.name);
  const half =
    previous !== null && isSameLength ? (previous.targetMaxSec - previous.targetMinSec) / 2 : 0;
  const keepsTime = previous !== null && opened.time === form.time;
  return {
    name:
      typed !== ""
        ? typed
        : form.distance === "other"
          ? distanceText(metres, unit, 1)
          : RACE_NAMES[form.distance],
    date: form.date,
    distanceKm: previous !== null && isSameLength ? previous.distanceKm : metres / 1000,
    targetMinSec: keepsTime ? previous.targetMinSec : Math.max(1, Math.round(seconds - half)),
    targetMaxSec: keepsTime ? previous.targetMaxSec : Math.max(1, Math.round(seconds + half)),
  };
};

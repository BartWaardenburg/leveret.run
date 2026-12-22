/**
 * The workout that the builder holds: the document that the runner opened,
 * the edits, the name, and the state of the last write. The functions are
 * pure, so the builder and its tests share them.
 */
import type { WorkoutSource } from "@leveret/contract/ScheduledRuns";
import { Workout } from "@leveret/contract/Workout";
import { MAX_WORKOUT_NAME_LENGTH, type SavedWorkout } from "@leveret/contract/Workouts";
import { instantiate, structureName, TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { UiSchema } from "effect/ui";
import { applyEdits, editsOf, workBandHalfWidth, workLengthUnit } from "../../workoutCatalogue.ts";

/** A lower and an upper limit of a typed value. */
interface Limit {
  readonly min: number;
  readonly max: number;
}

/** The limits of the repeat count, and of each edge of the work band in percent of CP. */
const LIMITS = {
  reps: { min: 1, max: 20 },
  workEdge: { min: 50, max: 150 },
} as const;

/** The limits of the length of the work step, by its unit. */
const LENGTH_LIMITS = {
  min: { min: 0.25, max: 240 },
  m: { min: 50, max: 20_000 },
  km: { min: 0.5, max: 100 },
} as const;

/**
 * The inputs of the builder. The work target has a low and a high input.
 * Both move the middle of the band and keep its width.
 */
export const BuilderField = Schema.Literals(["reps", "workLength", "workLowPct", "workHighPct"]);

export type BuilderField = typeof BuilderField.Type;

/** The state of the last write of the workout. */
export const WorkoutWrite = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  /** The API stored the workout and changed this number of planned runs. */
  Saved: { updatedRuns: Schema.Int },
  /** The week has the workout. */
  Planned: {},
  /** Another device changed the workout first. */
  Conflicted: {},
  Failed: { action: Schema.Literals(["save", "delete"]), reason: Schema.String },
});

/** The workout that the builder holds. */
export const WorkoutEdit = Schema.Struct({
  /** The number of this visit to a workout. An answer for another number changes nothing. */
  visit: Schema.Int,
  /** The document as the runner opened it or as the API stored it last. */
  base: Workout,
  /** The name that the runner gave to `base`, or `null` for the name of the structure. */
  baseName: Schema.NullOr(Schema.String),
  /** The template of the workout, or `null` when none is known. */
  templateId: Schema.NullOr(Schema.String),
  /** The identifier of the saved workout, or `null` before the first save. */
  workoutId: Schema.NullOr(Schema.String),
  /** The stored revision, or `null` before the first save. */
  revision: Schema.NullOr(Schema.Int),
  /** The typed name, or `null` while the name follows the structure. */
  name: Schema.NullOr(Schema.String),
  reps: Schema.Finite,
  /** The length of the first work step in seconds or in metres. */
  workLength: Schema.Finite,
  workPct: Schema.NullOr(Schema.Finite),
  /** The text of a field while the runner types, before the change is committed. */
  draft: Schema.NullOr(Schema.Struct({ field: BuilderField, text: Schema.String })),
  write: WorkoutWrite,
});

export type WorkoutEdit = typeof WorkoutEdit.Type;

/** The template that the builder opens first: the threshold repeats. */
const FIRST_TEMPLATE = "reps-threshold";

/** The workout of a template with values, or `null` when the template refuses them. */
export const templateWorkout = (
  templateId: string,
  values: Readonly<Record<string, number>>,
): Workout | null =>
  Option.getOrNull(Effect.runSync(Effect.option(instantiate(templateId, values))));

/** The templates with their default workouts, in the order of the catalogue. */
export const TEMPLATE_WORKOUTS: ReadonlyArray<{ readonly id: string; readonly workout: Workout }> =
  Arr.flatMap(TEMPLATES, ({ id }) => {
    const workout = templateWorkout(id, {});
    return workout === null ? [] : [{ id, workout }];
  });

/** The fields of an edit that a workout without edits gives. */
const unedited = (base: Workout, name: string | null) => ({
  base,
  baseName: name,
  name,
  ...editsOf(base),
  draft: null,
  write: WorkoutWrite.Idle(),
});

/** The edit of a template, or `null` for a template that does not exist. */
export const openTemplate = (templateId: string, visit: number): WorkoutEdit | null => {
  const base = templateWorkout(templateId, {});
  return base === null
    ? null
    : { visit, templateId, workoutId: null, revision: null, ...unedited(base, null) };
};

/** The typed name of a saved workout, or `null` when its name follows the structure. */
const savedName = (saved: SavedWorkout): string | null =>
  saved.autoName ? null : saved.workout.name;

/** The edit of a saved workout. */
export const openSaved = (saved: SavedWorkout, visit: number): WorkoutEdit => ({
  visit,
  templateId: saved.templateId ?? null,
  workoutId: saved.id,
  revision: saved.revision,
  ...unedited(saved.workout, savedName(saved)),
});

/** The first workout of the builder. */
export const openFirst = (visit: number): WorkoutEdit =>
  openTemplate(FIRST_TEMPLATE, visit) ?? {
    visit,
    templateId: null,
    workoutId: null,
    revision: null,
    ...unedited({ version: 1, id: "empty", name: "Workout", family: "easy", elements: [] }, null),
  };

/** The name that the runner typed, or `null` for an empty text. */
const typedName = (edit: WorkoutEdit): string | null => {
  const name = Str.trim(edit.name ?? "");
  return name === "" ? null : Str.slice(0, MAX_WORKOUT_NAME_LENGTH)(name);
};

/** The workout with the edits and with its name: the typed name, or the name of the structure. */
export const builtWorkout = (edit: WorkoutEdit): Workout => {
  const built = applyEdits(edit.base, edit);
  return { ...built, name: typedName(edit) ?? structureName(built) };
};

/** `true` when the name of the workout follows its structure. */
export const hasAutoName = (edit: WorkoutEdit): boolean => typedName(edit) === null;

/** `true` when the edit differs from the document that the runner opened. */
export const isEdited = (edit: WorkoutEdit): boolean => {
  const base = editsOf(edit.base);
  return (
    edit.draft !== null ||
    edit.reps !== base.reps ||
    edit.workLength !== base.workLength ||
    edit.workPct !== base.workPct ||
    typedName(edit) !== edit.baseName
  );
};

/** The edit after a change of the runner. A finished write no longer describes it. */
const changed = (edit: WorkoutEdit, change: Partial<WorkoutEdit>): WorkoutEdit => ({
  ...edit,
  ...change,
  write:
    edit.write._tag === "Saving" || edit.write._tag === "Conflicted"
      ? edit.write
      : WorkoutWrite.Idle(),
});

/** The edit after a key press in the name. */
export const withName = (edit: WorkoutEdit, name: string): WorkoutEdit => changed(edit, { name });

/** The edit after the runner leaves the name. An empty name follows the structure again. */
export const withoutEmptyName = (edit: WorkoutEdit): WorkoutEdit =>
  hasAutoName(edit) ? { ...edit, name: null } : edit;

/** The edit while the runner types in a field. */
export const withDraft = (edit: WorkoutEdit, field: BuilderField, text: string): WorkoutEdit =>
  changed(edit, { draft: { field, text } });

/**
 * The limits of an input field. Each edge of the work band stays inside
 * 50 to 150 % of CP, and the other edge follows at the width of the band.
 * So the low edge can go down to 50 % minus the band width, and the high
 * edge up to 150 % plus the band width.
 */
export const limitOf = (base: Workout, field: BuilderField): Limit => {
  const half = workBandHalfWidth(base);
  switch (field) {
    case "reps":
      return LIMITS.reps;
    case "workLength":
      return LENGTH_LIMITS[workLengthUnit(base)?.label ?? "min"];
    case "workLowPct":
      return { min: LIMITS.workEdge.min - 2 * half, max: LIMITS.workEdge.max };
    case "workHighPct":
      return { min: LIMITS.workEdge.min, max: LIMITS.workEdge.max + 2 * half };
  }
};

/** A typed number inside the limits of a field, or `null` for text that is not a number. */
const fieldValue = (base: Workout, field: BuilderField, text: string): number | null => {
  const value = Number(text);
  if (Str.trim(text) === "" || !Number.isFinite(value)) {
    return null;
  }
  const limit = limitOf(base, field);
  return Math.min(limit.max, Math.max(limit.min, field === "reps" ? Math.round(value) : value));
};

/** The change of one typed value: a low or high target moves the middle of the band. */
const fieldChange = (
  base: Workout,
  field: BuilderField,
  value: number,
): Partial<Pick<WorkoutEdit, "reps" | "workLength" | "workPct">> => {
  const half = workBandHalfWidth(base);
  switch (field) {
    case "reps":
      return { reps: value };
    case "workLength":
      return { workLength: Math.round(value * (workLengthUnit(base)?.size ?? 1)) };
    case "workLowPct":
      return { workPct: value + half };
    case "workHighPct":
      return { workPct: value - half };
  }
};

/** The edit after a committed text: the value inside its limits, and no draft for that field. */
export const committed = (edit: WorkoutEdit, field: BuilderField, text: string): WorkoutEdit => {
  const value = fieldValue(edit.base, field, text);
  const draft = edit.draft?.field === field ? null : edit.draft;
  return value === null
    ? { ...edit, draft }
    : changed(edit, { ...fieldChange(edit.base, field, value), draft });
};

/** The edit after a reset: the document as the runner opened it. */
export const reset = (edit: WorkoutEdit): WorkoutEdit => ({
  ...edit,
  ...unedited(edit.base, edit.baseName),
});

/** The edit after the API stored it. A change of the runner during the save stays. */
export const stored = (
  edit: WorkoutEdit,
  saved: SavedWorkout,
  updatedRuns: number,
): WorkoutEdit => ({
  ...edit,
  base: saved.workout,
  baseName: savedName(saved),
  workoutId: saved.id,
  revision: saved.revision,
  write: WorkoutWrite.Saved({ updatedRuns }),
});

/** Where a scheduled run gets the workout of an edit from, or `null` while the edit is not saved. */
export const sourceOf = (edit: WorkoutEdit): WorkoutSource | null => {
  if (isEdited(edit)) {
    return null;
  }
  if (edit.revision !== null && edit.workoutId !== null) {
    return { type: "saved", workoutId: edit.workoutId };
  }
  return edit.templateId === null
    ? null
    : { type: "template", templateId: edit.templateId, values: {} };
};

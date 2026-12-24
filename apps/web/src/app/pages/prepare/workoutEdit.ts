/**
 * The workout that the builder holds: the document that the runner opened,
 * the edits, the name, and the state of the last write. The functions are
 * pure, so the builder and its tests share them.
 */
import type { WorkoutSource } from "@leveret/contract/ScheduledRuns";
import {
  Workout,
  WorkoutFamily,
  type WorkoutStep,
  type WorkoutStepKind,
} from "@leveret/contract/Workout";
import {
  MAX_WORKOUT_BYTES,
  MAX_WORKOUT_ELEMENTS,
  MAX_WORKOUT_NAME_LENGTH,
  type SavedWorkout,
} from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { extentProblem, instantiate, structureName, TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { UiSchema } from "effect/ui";
import {
  countField,
  type EndType,
  endOf,
  endRefusal,
  fieldText,
  type FieldValue,
  isReversed,
  limitText,
  RowField,
  stepField,
  targetIn,
  targetRefusal,
  type TargetRunner,
  type TargetType,
  typedCount,
  typedValue,
  withStepField,
} from "./stepFields.ts";
import {
  addRepeat,
  addStep,
  changeCount,
  changeStep,
  copyNode,
  elementsOf,
  KIND_NAMES,
  type MoveBy,
  moveNode,
  placeOf,
  placesOf,
  removeNode,
  treeOf,
  WorkoutTree,
} from "./workoutTree.ts";

/** A field of a row of the builder: the number of the step or the repeat, and the input. */
export const FieldPlace = Schema.Struct({ id: Schema.Int, field: RowField });

export type FieldPlace = typeof FieldPlace.Type;

/** A text that the document does not have: the runner types it, or it is outside its limits. */
const FieldDraft = Schema.Struct({
  ...FieldPlace.fields,
  text: Schema.String,
  /** The runner left the field, so a wrong text shows its limits. */
  settled: Schema.Boolean,
});

type FieldDraft = typeof FieldDraft.Type;

/** An end or a target that the runner chose, and that cannot hold the value of the step. */
const Refusal = Schema.Struct({
  id: Schema.Int,
  select: Schema.Literals(["end", "target"]),
  text: Schema.String,
});

/** One write of the workout as the runner sent it. A retry sends the same one again. */
export const WorkoutSubmission = UiSchema.TaggedEnum({
  Save: {
    /** The number of the submission. Only the answer with this number settles it. */
    id: Schema.Int,
    workoutId: Schema.String,
    workout: Workout,
    templateId: Schema.NullOr(Schema.String),
    autoName: Schema.Boolean,
    /** The revision that the runner edited, or `null` for a new workout. */
    revision: Schema.NullOr(Schema.Int),
  },
  Delete: { id: Schema.Int, workoutId: Schema.String, revision: Schema.Int },
});

export type WorkoutSubmission = typeof WorkoutSubmission.Type;

/** The state of the last write of the workout. */
export const WorkoutWrite = UiSchema.TaggedEnum({
  Idle: {},
  Saving: { submission: WorkoutSubmission },
  /** The API stored the workout and changed this number of planned runs. */
  Saved: { updatedRuns: Schema.Int },
  /** The week has the workout. */
  Planned: {},
  /** Another device changed or deleted the workout first. */
  Conflicted: {},
  Failed: { submission: WorkoutSubmission, reason: Schema.String },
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
  /** The family that the runner chose, or `null` while a new workout takes it from its steps. */
  family: Schema.NullOr(WorkoutFamily),
  /** The steps with the edits of the runner. */
  tree: WorkoutTree,
  drafts: Schema.Array(FieldDraft),
  /** The last choice that changed nothing, or `null` after another edit. */
  refused: Schema.NullOr(Refusal),
  /** The runner pressed Save on a workout that is not complete. */
  checked: Schema.Boolean,
  write: WorkoutWrite,
  /** The writes without a confirmation since the stored revision. The API can hold one of these saves. */
  unconfirmed: Schema.Array(WorkoutSubmission),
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
  family: base.family,
  tree: treeOf(base.elements),
  drafts: [],
  refused: null,
  checked: false,
  write: WorkoutWrite.Idle(),
  unconfirmed: [],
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

/** The document of a workout without a step. */
const NO_WORKOUT: Workout = {
  version: 1,
  id: "new",
  name: "Workout",
  family: "easy",
  elements: [],
};

/** A new workout without a step. */
export const openNew = (visit: number): WorkoutEdit => ({
  visit,
  templateId: null,
  workoutId: null,
  revision: null,
  ...unedited(NO_WORKOUT, null),
  family: null,
});

/** The first workout of the builder. */
export const openFirst = (visit: number): WorkoutEdit =>
  openTemplate(FIRST_TEMPLATE, visit) ?? openNew(visit);

/** Tells if the edit is a workout from scratch that is not stored yet. */
export const isNew = ({ templateId, revision }: WorkoutEdit): boolean =>
  templateId === null && revision === null;

/** The name that the runner typed, or `null` for an empty text. */
const typedName = (edit: WorkoutEdit): string | null => {
  const name = Str.trim(edit.name ?? "");
  return name === "" ? null : Str.slice(0, MAX_WORKOUT_NAME_LENGTH)(name);
};

/** The family of a new workout: reps with work in a repeat, else easy. */
const familyOf = (elements: Workout["elements"]): WorkoutFamily =>
  Arr.some(
    elements,
    (element) =>
      element.type === "repeat" && Arr.some(element.steps, ({ kind }) => kind === "work"),
  )
    ? "reps"
    : "easy";

/** The workout with the edits and with its name: the typed name, or the name of the structure. */
export const builtWorkout = (edit: WorkoutEdit): Workout => {
  const elements = elementsOf(edit.tree);
  const built = { ...edit.base, family: edit.family ?? familyOf(elements), elements };
  return { ...built, name: typedName(edit) ?? structureName(built) };
};

/** `true` when the name of the workout follows its structure. */
export const hasAutoName = (edit: WorkoutEdit): boolean => typedName(edit) === null;

/** `true` when the edit differs from the document that the runner opened. */
export const isEdited = (edit: WorkoutEdit): boolean => {
  const built = builtWorkout(edit);
  return (
    edit.drafts.length > 0 ||
    built.family !== edit.base.family ||
    !Equal.equals(built.elements, edit.base.elements) ||
    typedName(edit) !== edit.baseName
  );
};

/** The edit after a change of the runner. A finished write no longer describes it. */
const changed = (edit: WorkoutEdit, change: Partial<WorkoutEdit>): WorkoutEdit => ({
  ...edit,
  refused: null,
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

/** The edit with another family. */
export const withFamily = (edit: WorkoutEdit, family: WorkoutFamily): WorkoutEdit =>
  changed(edit, { family });

/** A field in the unit of the runner, or `null` when the workout does not have it. */
export const fieldAt = (
  { tree }: WorkoutEdit,
  { id, field }: FieldPlace,
  unit: DistanceUnit,
): FieldValue | null => {
  const node = placeOf(tree, id)?.node;
  if (field === "count") {
    return node?.type === "repeat" ? countField(node.count) : null;
  }
  return node?.type === "step" ? stepField(node.step, field, unit) : null;
};

/** The edit with other steps. The text of a field that went away goes too. */
const withTree = (edit: WorkoutEdit, tree: WorkoutTree): WorkoutEdit => {
  if (tree === edit.tree) {
    return edit;
  }
  const next = changed(edit, { tree, checked: false });
  // A unit does not decide if a step has a field.
  const drafts = Arr.filter(edit.drafts, (draft) => fieldAt(next, draft, "km") !== null);
  return { ...next, drafts };
};

/** The edit with a new step at the end of the workout, or at the end of a repeat. */
export const withStep = (
  edit: WorkoutEdit,
  kind: WorkoutStepKind,
  repeatId: number | null,
): WorkoutEdit => withTree(edit, addStep(edit.tree, kind, repeatId));

/** The edit with a new repeat at the end of the workout. */
export const withRepeat = (edit: WorkoutEdit): WorkoutEdit => withTree(edit, addRepeat(edit.tree));

/** The edit with a copy of a step or a repeat after it. */
export const withCopy = (edit: WorkoutEdit, id: number): WorkoutEdit =>
  withTree(edit, copyNode(edit.tree, id));

/** The edit with a step or a repeat one place up or down. */
export const withMove = (edit: WorkoutEdit, id: number, by: MoveBy): WorkoutEdit =>
  withTree(edit, moveNode(edit.tree, id, by));

/** The edit without a step, or without a repeat and its steps. */
export const withoutNode = (edit: WorkoutEdit, id: number): WorkoutEdit =>
  withTree(edit, removeNode(edit.tree, id));

/** The edit without the text of some fields of a step. */
const withoutDrafts = (
  edit: WorkoutEdit,
  id: number,
  fields: ReadonlyArray<RowField>,
): WorkoutEdit => ({
  ...edit,
  drafts: Arr.filter(edit.drafts, (draft) => draft.id !== id || !Arr.contains(fields, draft.field)),
});

/** The edit with another kind of a step. A step takes the name of its new kind. */
export const withKind = (edit: WorkoutEdit, id: number, kind: WorkoutStepKind): WorkoutEdit =>
  withTree(
    edit,
    changeStep(edit.tree, id, (step) =>
      step.kind === kind ? step : { ...step, kind, name: KIND_NAMES[kind] },
    ),
  );

/** The step with a number, or `null` for a repeat and for a number that the workout does not have. */
const stepAt = ({ tree }: WorkoutEdit, id: number): WorkoutStep | null => {
  const node = placeOf(tree, id)?.node;
  return node?.type === "step" ? node.step : null;
};

/** The edit with a step that ends on time, on distance or with the button. A length that the new end cannot hold stays. */
export const withEnd = (
  edit: WorkoutEdit,
  id: number,
  type: EndType,
  unit: DistanceUnit,
): WorkoutEdit => {
  const step = stepAt(edit, id);
  if (step === null) {
    return edit;
  }
  const end = endOf(step.end, type, unit);
  return end === null
    ? { ...edit, refused: { id, select: "end", text: endRefusal(type, unit) } }
    : withTree(
        { ...withoutDrafts(edit, id, ["length"]), refused: null },
        changeStep(edit.tree, id, (changing) => ({ ...changing, end })),
      );
};

/** The edit with the target of a step in another unit. A target that the unit cannot hold stays. */
export const withTarget = (
  edit: WorkoutEdit,
  id: number,
  type: TargetType,
  runner: TargetRunner,
  unit: DistanceUnit,
): WorkoutEdit => {
  const step = stepAt(edit, id);
  if (step === null) {
    return edit;
  }
  const target = targetIn(step, type, runner, unit);
  return target === null
    ? { ...edit, refused: { id, select: "target", text: targetRefusal(type, unit) } }
    : withTree(
        { ...withoutDrafts(edit, id, ["low", "high"]), refused: null },
        changeStep(edit.tree, id, (changing) => ({ ...changing, target })),
      );
};

/** The draft of a field, or `null` when the field shows the value of the document. */
export const draftOf = ({ drafts }: WorkoutEdit, { id, field }: FieldPlace): FieldDraft | null =>
  Option.getOrNull(Arr.findFirst(drafts, (draft) => draft.id === id && draft.field === field));

const withFieldDraft = (edit: WorkoutEdit, draft: FieldDraft): WorkoutEdit => {
  const others = withoutDrafts(edit, draft.id, [draft.field]);
  return changed(others, { drafts: [...others.drafts, draft] });
};

/** The edit while the runner types in a field. A field with a wrong text keeps its limits on screen. */
export const withDraft = (edit: WorkoutEdit, place: FieldPlace, text: string): WorkoutEdit =>
  withFieldDraft(edit, { ...place, text, settled: draftOf(edit, place)?.settled ?? false });

/** The tree with a typed text in a field, or `null` for a text that the field does not take. */
const treeWith = (
  { tree }: WorkoutEdit,
  { id, field }: FieldPlace,
  shown: FieldValue,
  text: string,
  unit: DistanceUnit,
): WorkoutTree | null => {
  if (field === "count") {
    const count = typedCount(text);
    return count === null ? null : changeCount(tree, id, count);
  }
  const value = typedValue(shown, text);
  if (value === null) {
    return null;
  }
  // The text of the stored value changes nothing, so a rounded number on the screen is no edit.
  return text === fieldText(shown)
    ? tree
    : changeStep(tree, id, (step) => withStepField(step, field, value, unit));
};

/** Tells if a field is the high edge of a target whose low edge is above it. */
const isReversedAt = (edit: WorkoutEdit, { id, field }: FieldPlace): boolean => {
  const step = stepAt(edit, id);
  return field === "high" && step !== null && isReversed(step.target);
};

/** What is wrong with a field, such as `1 to 100`, or `null`. A field that the runner did not leave yet is not wrong. */
export const fieldProblem = (
  edit: WorkoutEdit,
  place: FieldPlace,
  unit: DistanceUnit,
): string | null => {
  const draft = draftOf(edit, place);
  const shown = fieldAt(edit, place, unit);
  if (shown === null) {
    return null;
  }
  if (draft?.settled === true && treeWith(edit, place, shown, draft.text, unit) === null) {
    return limitText(shown);
  }
  const low = isReversedAt(edit, place) ? fieldAt(edit, { ...place, field: "low" }, unit) : null;
  return low === null ? null : `At least ${fieldText(low)}`;
};

/** The edit after the runner leaves a field: the value in the step, or the wrong text with its limits. */
export const committed = (
  edit: WorkoutEdit,
  place: FieldPlace,
  text: string,
  unit: DistanceUnit,
): WorkoutEdit => {
  const shown = fieldAt(edit, place, unit);
  if (shown === null) {
    return edit;
  }
  const tree = treeWith(edit, place, shown, text, unit);
  return tree === null
    ? withFieldDraft(edit, { ...place, text, settled: true })
    : withTree(changed(withoutDrafts(edit, place.id, [place.field]), {}), tree);
};

/** The edit after the runner leaves each field. */
export const settled = (edit: WorkoutEdit, unit: DistanceUnit): WorkoutEdit =>
  Arr.reduce(edit.drafts, edit, (next, draft) => committed(next, draft, draft.text, unit));

/** Why a workout cannot be saved. */
type SaveProblem =
  | { readonly _tag: "NoSteps" }
  | { readonly _tag: "EmptyRepeat"; readonly id: number }
  | { readonly _tag: "Field"; readonly id: number; readonly field: RowField }
  | { readonly _tag: "Extent"; readonly text: string };

/** An identifier as long as the one that a new workout gets at its first save. */
const NEW_ID = "00000000-0000-4000-8000-000000000000";

const encodeWorkout = Schema.encodeOption(Schema.fromJsonString(Workout));

/** The bytes of the JSON text of a workout, as the server counts them. */
const jsonBytes = (workout: Workout): number =>
  new TextEncoder().encode(Option.getOrElse(encodeWorkout(workout), () => "")).length;

/** The limit of the server that a workout breaks under an identifier, or `null`. */
export const extentOf = (
  edit: WorkoutEdit,
  workoutId: string = edit.workoutId ?? NEW_ID,
): string | null => {
  if (edit.tree.nodes.length > MAX_WORKOUT_ELEMENTS) {
    return `A workout has at most ${MAX_WORKOUT_ELEMENTS} elements.`;
  }
  const workout = { ...builtWorkout(edit), id: workoutId };
  return (
    extentProblem(workout) ??
    (jsonBytes(workout) > MAX_WORKOUT_BYTES
      ? "The workout is too large to save. Remove steps, or put equal steps in one repeat."
      : null)
  );
};

/** The first reason that a workout cannot be saved under an identifier, from the top row down, or `null`. */
export const saveProblem = (edit: WorkoutEdit, workoutId?: string): SaveProblem | null => {
  if (edit.tree.nodes.length === 0) {
    return { _tag: "NoSteps" };
  }
  for (const { node } of placesOf(edit.tree)) {
    const wrong = Arr.findFirst(
      RowField.literals,
      (field) =>
        draftOf(edit, { id: node.id, field })?.settled === true ||
        isReversedAt(edit, { id: node.id, field }),
    );
    if (Option.isSome(wrong)) {
      return { _tag: "Field", id: node.id, field: wrong.value };
    }
    if (node.type === "repeat" && node.steps.length === 0) {
      return { _tag: "EmptyRepeat", id: node.id };
    }
  }
  const text = extentOf(edit, workoutId);
  return text === null ? null : { _tag: "Extent", text };
};

/** The edit after a reset: the document as the runner opened it. A write on its way refuses it. */
export const reset = (edit: WorkoutEdit): WorkoutEdit =>
  edit.write._tag === "Saving"
    ? edit
    : {
        ...edit,
        ...unedited(edit.base, edit.baseName),
        unconfirmed: edit.unconfirmed,
        ...(isNew(edit) ? { family: null } : {}),
      };

/** The save of an edit under an identifier. */
export const saveOf = (edit: WorkoutEdit, id: number, workoutId: string): WorkoutSubmission =>
  WorkoutSubmission.Save({
    id,
    workoutId,
    workout: { ...builtWorkout(edit), id: workoutId },
    templateId: edit.templateId,
    autoName: hasAutoName(edit),
    revision: edit.revision,
  });

/** The edit while a submission is on its way. */
export const sending = (edit: WorkoutEdit, submission: WorkoutSubmission): WorkoutEdit => ({
  ...edit,
  workoutId: submission.workoutId,
  write: WorkoutWrite.Saving({ submission }),
});

/** Tells if the edit waits for the answer of a submission. */
export const waitsFor = ({ write }: WorkoutEdit, submissionId: number): boolean =>
  write._tag === "Saving" && write.submission.id === submissionId;

/** The edit after an answer that did not store its submission. */
export const notStored = (edit: WorkoutEdit, reason: string): WorkoutEdit => {
  if (edit.write._tag !== "Saving") {
    return edit;
  }
  const { submission } = edit.write;
  return {
    ...edit,
    write: WorkoutWrite.Failed({ submission, reason }),
    unconfirmed: [...Arr.filter(edit.unconfirmed, ({ id }) => id !== submission.id), submission],
  };
};

/** The reason of a write that the API refused after one whose answer was lost. */
const EARLIER_CHANGE = "No answer to an earlier change";

/**
 * The edit after the API refused a submission because it holds another
 * revision. That can be an unconfirmed save of this edit. `workouts`, the list
 * after the refusal, tells it apart from a change of another device. Without
 * that list, the submission waits for a retry.
 */
export const overtaken = (
  edit: WorkoutEdit,
  workouts: ReadonlyArray<SavedWorkout> | null,
): WorkoutEdit => {
  if (edit.unconfirmed.length === 0) {
    return conflicted(edit);
  }
  const waiting = notStored(edit, EARLIER_CHANGE);
  if (workouts === null) {
    return waiting;
  }
  const next = refreshed(waiting, workouts);
  return next === waiting ? conflicted(edit) : next;
};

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
  unconfirmed: [],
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

/**
 * Tells if a version of the workout is the result of a save: then only the
 * answer of the save was lost. The API gives a save the revision after the one
 * that it names, so the same content in a later revision is of another device.
 */
const isResultOf = (submission: WorkoutSubmission, saved: SavedWorkout): boolean =>
  submission._tag === "Save" &&
  saved.revision === (submission.revision ?? 0) + 1 &&
  saved.autoName === submission.autoName &&
  Equal.equals(saved.workout, submission.workout);

/**
 * The edit after a list that holds one of its unconfirmed saves. It goes on
 * from that version, and a retry of a later write names its revision.
 */
const recovered = (edit: WorkoutEdit, saved: SavedWorkout): WorkoutEdit => {
  const next = stored(edit, saved, 0);
  if (edit.write._tag !== "Failed" || isResultOf(edit.write.submission, saved)) {
    return next;
  }
  const submission = { ...edit.write.submission, revision: saved.revision };
  return { ...next, write: WorkoutWrite.Failed({ submission, reason: edit.write.reason }) };
};

/** The edit that says that the workout changed elsewhere. */
const conflicted = (edit: WorkoutEdit): WorkoutEdit =>
  edit.write._tag === "Conflicted" ? edit : { ...edit, write: WorkoutWrite.Conflicted() };

/** The edit after a list without its saved workout. */
const withoutSaved = (edit: WorkoutEdit): WorkoutEdit => {
  if (edit.revision === null) {
    return edit;
  }
  return edit.write._tag === "Failed" && edit.write.submission._tag === "Delete"
    ? openFirst(edit.visit + 1)
    : conflicted(edit);
};

/**
 * The edit after a fresh list of the saved workouts, or the same edit when
 * the list changes nothing. The builder keeps what it shows when an
 * unconfirmed save made the fresh version. It takes a version of another
 * device when it holds no edits. With edits, it says that the workout changed
 * elsewhere.
 */
export const refreshed = (
  edit: WorkoutEdit,
  workouts: ReadonlyArray<SavedWorkout>,
): WorkoutEdit => {
  const { write } = edit;
  if (write._tag === "Saving" || edit.workoutId === null) {
    return edit;
  }
  const saved = Option.getOrNull(Arr.findFirst(workouts, ({ id }) => id === edit.workoutId));
  if (saved === null) {
    return withoutSaved(edit);
  }
  if (saved.revision <= (edit.revision ?? 0)) {
    return edit;
  }
  if (Arr.some(edit.unconfirmed, (submission) => isResultOf(submission, saved))) {
    return recovered(edit, saved);
  }
  return isEdited(edit) || write._tag === "Failed" || write._tag === "Conflicted"
    ? conflicted(edit)
    : openSaved(saved, edit.visit);
};

/** Tells if a list of the saved workouts holds the stored version of an edit. A template needs none. */
export const isCurrent = (edit: WorkoutEdit, workouts: ReadonlyArray<SavedWorkout>): boolean =>
  edit.write._tag !== "Saving" &&
  edit.write._tag !== "Conflicted" &&
  (edit.revision === null ||
    Arr.some(workouts, ({ id, revision }) => id === edit.workoutId && revision === edit.revision));

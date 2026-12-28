/**
 * The state of the plan editor as pure functions: what the runner edits, what
 * the cards show, and the submission that each message sends. The plan page
 * and the race page share it.
 */
import { GoalRace, type TrainingPlan } from "@leveret/contract/Plan";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import {
  generatedRaceWeek,
  type PlanBlock,
  withAdaptation,
  withoutAdaptation,
  withWeekLoad,
} from "../../plan.ts";
import { showPlanSave } from "../../planSave.ts";
import {
  contentOf,
  PlanAnswer,
  PlanBlockSchema,
  planChange,
  type PlanSubmission,
  PlanWrite,
  sendPlan,
} from "../../planWrite.ts";
import { plannedLoadOf } from "../../scheduled.ts";
import { GoalMessage } from "./goalCard.ts";
import { GoalForm, goalFormOf, goalRaceOf } from "./goalForm.ts";
import { AdaptDraft, AdaptMessage, proposalOf } from "./seasonCard.ts";

/**
 * The open form of the goal race. `race` and `revision` are the goal and the
 * plan as the form opened, so a plan that changes behind the form is a
 * conflict and never a silent overwrite.
 */
const OpenForm = Schema.Struct({
  race: Schema.NullOr(GoalRace),
  revision: Schema.NullOr(Schema.Int),
  fields: GoalForm,
});

type OpenForm = typeof OpenForm.Type;

export const PlanModel = Schema.Struct({
  now: Schema.NullOr(Schema.Finite),
  form: Schema.NullOr(OpenForm),
  write: PlanWrite,
  /** The number of the last submission. */
  submissions: Schema.Int,
  /** The blocks before each adaptation of this visit. They belong to one revision of the plan. */
  undo: Schema.Struct({
    revision: Schema.NullOr(Schema.Int),
    blocks: Schema.Array(PlanBlockSchema),
  }),
  draft: AdaptDraft,
  racesOpen: Schema.Boolean,
});

export type PlanModel = typeof PlanModel.Type;

export const PlanMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  Goal: { message: GoalMessage },
  Adapt: { message: AdaptMessage },
  Retried: {},
  Discarded: {},
  TookNewer: {},
  KeptMine: {},
  Answered: { submissionId: Schema.Int, answer: PlanAnswer },
  /** A read of the plan holds the result of the open write. */
  SettledByRead: {},
});

export type PlanMessage = typeof PlanMessage.Type;

/** The revision of a stored plan, or `null` without one. */
export const revisionOf = (plan: TrainingPlan | null): number | null => plan?.revision ?? null;

/** The blocks that `Undo` can restore: none after another write changed the plan. */
const undoOf = ({ undo }: PlanModel, saved: TrainingPlan | null): ReadonlyArray<PlanBlock> =>
  undo.revision === revisionOf(saved) ? undo.blocks : [];

/** What the cards show: the open write of the runner, else the stored plan. */
export const shownPlan = (
  model: PlanModel,
  saved: TrainingPlan | null,
): Pick<PlanSubmission, "goalRace" | "block" | "undo"> =>
  model.write._tag === "Sending" || model.write._tag === "Failed"
    ? model.write.submission
    : { ...contentOf(saved), undo: undoOf(model, saved) };

/**
 * The block with the load of the runs before the race in the race week of a
 * generated plan. Without the runs of that week, its budget stays.
 */
export const withRaceLoad = (
  block: PlanBlock,
  saved: TrainingPlan | null,
  raceWeek: ScheduledRunListDocument | null,
): PlanBlock => {
  const week = generatedRaceWeek(saved);
  return week === null || raceWeek === null
    ? block
    : withWeekLoad(block, week.startDate, plannedLoadOf(raceWeek.runs));
};

/** The form after a change of a field, or `null` for a message that changes none. */
const editedFields = (fields: GoalForm, message: GoalMessage): GoalForm | null => {
  switch (message._tag) {
    case "TypedName":
      return { ...fields, name: message.name };
    case "ChoseDistance":
      return { ...fields, distance: message.distance };
    case "TypedLength":
      return { ...fields, length: message.length };
    case "ChoseDate":
      return { ...fields, date: message.date };
    case "TypedTime":
      return { ...fields, time: message.time };
    default:
      return null;
  }
};

/** Tells if the page holds something that the server does not have. */
export const isUnsaved = ({ form, write }: PlanModel, unit: DistanceUnit): boolean =>
  write._tag !== "Idle" ||
  (form !== null && !Equal.equals(form.fields, goalFormOf(form.race, unit)));

/** Tells if no other change of the plan can start. An open form holds a draft that a change would drop. */
export const isLocked = ({ form, write }: PlanModel, old: boolean): boolean =>
  old || form !== null || write._tag !== "Idle";

/** The change and the content of a new submission. */
type NewSubmission = Pick<PlanSubmission, "change" | "goalRace" | "block" | "undo">;

/** The submission of a message of the adapt card, or `null` for a message that writes nothing. */
export const adaptSubmission = (
  model: PlanModel,
  saved: TrainingPlan | null,
  today: string | null,
  message: AdaptMessage,
): NewSubmission | null => {
  const { goalRace, block } = contentOf(saved);
  const undo = undoOf(model, saved);
  switch (message._tag) {
    case "Applied": {
      const adaptation = proposalOf({
        block,
        goalRace,
        today,
        draft: model.draft,
        undo,
        blocked: false,
      });
      return adaptation === null
        ? null
        : {
            change: planChange.Adapted({ adaptation }),
            goalRace,
            block: withAdaptation(block, adaptation),
            undo: [...undo, block],
          };
    }
    case "Removed": {
      const edit = withoutAdaptation({ block, history: undo }, message.index);
      return edit === null
        ? null
        : { change: planChange.Removed(), goalRace, block: edit.block, undo: edit.history };
    }
    case "Undid": {
      const [before] = undo;
      return before === undefined
        ? null
        : { change: planChange.Removed(), goalRace, block: before, undo: [] };
    }
    default:
      return null;
  }
};

export const sendChange = (
  userId: string,
  submission: PlanSubmission,
): ReturnType<typeof sendPlan<PlanMessage>> =>
  sendPlan(userId, submission, (submissionId, answer) =>
    PlanMessage.Answered({ submissionId, answer }),
  );

/**
 * The state of the write as the ribbon shows it, with a key that names it. A
 * conflict shows the goal race of the stored plan, as the page does.
 */
export const ribbonWrite = (
  userId: string,
  write: PlanWrite,
  saved: TrainingPlan | null,
): false | ReturnType<typeof showPlanSave> =>
  write._tag === "Idle"
    ? false
    : showPlanSave(userId, `${write._tag}-${write.submission.id}-${revisionOf(saved)}`, {
        kind: write._tag === "Sending" ? "saving" : "failed",
        goalRace:
          write._tag === "Conflicted" ? (saved?.goalRace ?? null) : write.submission.goalRace,
      });

/** What a message of the goal card does. */
type GoalStep =
  | { readonly _tag: "None" | "Toggled" | "Closed" }
  | { readonly _tag: "Opened" | "Edited"; readonly form: OpenForm }
  | { readonly _tag: "Sent"; readonly submission: PlanSubmission };

const NO_STEP: GoalStep = { _tag: "None" };

/** The stored plan of the editor. `old` tells that its last read failed. */
export interface StoredPlan {
  readonly saved: TrainingPlan | null;
  readonly old: boolean;
}

/** The day and the unit that the fields of the form use. */
interface FormContext {
  readonly today: string | null;
  readonly unit: DistanceUnit;
}

/** The submission of an open form: the failed one again, or a new one. `null` when it cannot go. */
const formSubmission = (
  model: PlanModel,
  form: OpenForm,
  { saved, old }: StoredPlan,
  { today, unit }: FormContext,
  message: GoalMessage,
): PlanSubmission | null => {
  const isDelete = message._tag === "Deleted";
  if (model.write._tag === "Failed") {
    return message._tag === "Stored" ? model.write.submission : null;
  }
  const goalRace = isDelete ? null : goalRaceOf(form.fields, form.race, today, unit);
  return old || (goalRace === null && !isDelete)
    ? null
    : {
        id: model.submissions + 1,
        change: planChange.Goal(),
        goalRace,
        block: contentOf(saved).block,
        baseRevision: form.revision,
        undo: undoOf(model, saved),
      };
};

/** The step of a message while the form is open. */
const formStep = (
  model: PlanModel,
  form: OpenForm,
  stored: StoredPlan,
  context: FormContext,
  message: GoalMessage,
): GoalStep => {
  if (message._tag === "Closed") {
    return { _tag: "Closed" };
  }
  const fields = editedFields(form.fields, message);
  if (fields !== null) {
    return { _tag: "Edited", form: { ...form, fields } };
  }
  const submission = formSubmission(model, form, stored, context, message);
  return submission === null ? NO_STEP : { _tag: "Sent", submission };
};

/** Opens the form with the stored goal race. An open form or write, or an old plan, keeps it closed. */
const openStep = (
  { form, write }: PlanModel,
  { saved, old }: StoredPlan,
  unit: DistanceUnit,
): GoalStep => {
  const race = saved?.goalRace ?? null;
  return form !== null || write._tag !== "Idle" || old
    ? NO_STEP
    : {
        _tag: "Opened",
        form: { race, revision: revisionOf(saved), fields: goalFormOf(race, unit) },
      };
};

/** The step of a message of the goal card. An open write or a conflict locks the form. */
export const goalStep = (
  model: PlanModel,
  stored: StoredPlan,
  context: FormContext,
  message: GoalMessage,
): GoalStep => {
  const { form, write } = model;
  if (message._tag === "ToggledRaces") {
    return { _tag: "Toggled" };
  }
  if (message._tag === "Opened") {
    return openStep(model, stored, context.unit);
  }
  return form === null || write._tag === "Sending" || write._tag === "Conflicted"
    ? NO_STEP
    : formStep(model, form, stored, context, message);
};

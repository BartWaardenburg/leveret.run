/** The messages of the workout builder, and the writes that answer with them. */
import { SavedWorkout } from "@leveret/contract/Workouts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { LeveretClient, ScheduleTag, WorkoutsTag } from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { send } from "../../write.ts";
import { ScheduleAnswer } from "../../scheduled.ts";
import { BuilderField, WorkoutSubmission } from "./workoutEdit.ts";

/** A row of the catalogue: a saved workout or a template. */
export const CatalogueRow = Schema.Struct({
  kind: Schema.Literals(["saved", "template"]),
  id: Schema.String,
});

export type CatalogueRow = typeof CatalogueRow.Type;

export const BuilderMessage = UiSchema.TaggedEnum({
  ChoseWorkout: { row: CatalogueRow },
  StayedOnWorkout: {},
  LeftWorkout: {},
  TypedName: { text: Schema.String },
  LeftName: {},
  TypedField: { field: BuilderField, text: Schema.String },
  CommittedField: { field: BuilderField, text: Schema.String },
  CommittedDraft: { field: BuilderField },
  ResetWorkout: {},
  ClickedSave: {},
  /** The identifier is for a workout that has none. */
  NamedWorkout: { visit: Schema.Int, id: Schema.String },
  RetriedWrite: {},
  StoredWorkout: { submissionId: Schema.Int, saved: SavedWorkout, updatedRuns: Schema.Int },
  ConflictedWorkout: { submissionId: Schema.Int },
  FailedWorkout: { submissionId: Schema.Int, reason: Schema.String },
  ClickedReload: {},
  /** A read of the saved workouts changes what the builder holds. */
  ReadList: {},
  ClickedDelete: {},
  CancelledDelete: {},
  ConfirmedDelete: {},
  DeletedWorkout: { submissionId: Schema.Int },
  ClickedSchedule: {},
  NamedRun: { id: Schema.String },
  ReadClock: { now: Schema.Finite },
  ChoseDate: { date: Schema.String },
  ChoseRoute: { routeId: Schema.String },
  /** The day of the Schedule sheet loaded. */
  SawDay: {},
  ConfirmedSchedule: {},
  AnsweredSchedule: { submissionId: Schema.Int, answer: ScheduleAnswer },
  /** The identifier for the next plan. The server closes the last one when another device deleted its run. */
  NamedAgain: { submissionId: Schema.Int, id: Schema.String },
  /** A read of the day holds the plan whose answer was lost. */
  FoundPlan: {},
  ClosedSchedule: {},
});

export type BuilderMessage = typeof BuilderMessage.Type;

type Save = Extract<WorkoutSubmission, { readonly _tag: "Save" }>;
type Delete = Extract<WorkoutSubmission, { readonly _tag: "Delete" }>;

/** The message of each write that the API did not store. */
const refusals = (submissionId: number) => ({
  conflicted: () => BuilderMessage.ConflictedWorkout({ submissionId }),
  refused: (reason: string) => BuilderMessage.FailedWorkout({ submissionId, reason }),
});

/**
 * Sends a write of a workout: `PUT` or `DELETE /workouts/:workoutId`. A
 * workout that another device deleted counts as deleted. The answer arrives
 * after the list of the saved workouts is fresh again.
 */
export class WriteWorkout extends Command.Service<WriteWorkout>()("leveret/WriteWorkout", {
  args: { writer: Writer, submission: WorkoutSubmission },
  success: BuilderMessage,
  mode: "queue",
  invalidates: () => [WorkoutsTag, ScheduleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const save = (writer: Writer, { id, workoutId, workout, ...submission }: Save) =>
        send(
          writer,
          client.workouts.put({
            params: { workoutId },
            payload: {
              workout,
              autoName: submission.autoName,
              ...(submission.templateId === null ? {} : { templateId: submission.templateId }),
              ...(submission.revision === null ? {} : { baseRevision: submission.revision }),
            },
          }),
          {
            ...refusals(id),
            stored: ({ workout: saved, updatedScheduledRunIds }) =>
              BuilderMessage.StoredWorkout({
                submissionId: id,
                saved,
                updatedRuns: updatedScheduledRunIds.length,
              }),
          },
        );
      const remove = (writer: Writer, { id, workoutId, revision }: Delete) => {
        const deleted = () => BuilderMessage.DeletedWorkout({ submissionId: id });
        return send(
          writer,
          client.workouts.remove({ params: { workoutId }, query: { baseRevision: revision } }),
          { ...refusals(id), stored: deleted, missing: deleted },
        );
      };
      return ({ writer, submission }) =>
        submission._tag === "Save" ? save(writer, submission) : remove(writer, submission);
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

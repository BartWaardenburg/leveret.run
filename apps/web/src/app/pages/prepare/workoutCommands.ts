/** The messages of the workout builder, and the writes that answer with them. */
import { Workout } from "@leveret/contract/Workout";
import { SavedWorkout } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import {
  isConflict,
  isMissing,
  LeveretClient,
  ScheduleTag,
  WorkoutsTag,
  writeFailureText,
} from "../../leveret.ts";
import { asUser } from "../../pageUser.ts";
import { ScheduleAnswer } from "../../scheduled.ts";
import { BuilderField } from "./workoutEdit.ts";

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
  StoredWorkout: { visit: Schema.Int, saved: SavedWorkout, updatedRuns: Schema.Int },
  ConflictedWorkout: { visit: Schema.Int, workoutId: Schema.String },
  FailedWorkout: {
    visit: Schema.Int,
    workoutId: Schema.String,
    action: Schema.Literals(["save", "delete"]),
    reason: Schema.String,
  },
  ClickedReload: {},
  ReloadedWorkout: { visit: Schema.Int, saved: Schema.NullOr(SavedWorkout) },
  ClickedDelete: {},
  CancelledDelete: {},
  ConfirmedDelete: {},
  DeletedWorkout: { visit: Schema.Int },
  ClickedSchedule: {},
  NamedRun: { id: Schema.String, now: Schema.Finite },
  ChoseDate: { date: Schema.String },
  ChoseRoute: { routeId: Schema.String },
  ConfirmedSchedule: {},
  AnsweredSchedule: { visit: Schema.Int, answer: ScheduleAnswer },
  ClosedSchedule: {},
});

export type BuilderMessage = typeof BuilderMessage.Type;

/**
 * Saves a workout with `PUT /workouts/:workoutId`. A workout without an
 * identifier gets a new one. A failure gives that identifier back, so a
 * second save does not make a second workout.
 */
export class SaveWorkout extends Command.Service<SaveWorkout>()("leveret/SaveWorkout", {
  args: {
    userId: Schema.String,
    visit: Schema.Int,
    workoutId: Schema.NullOr(Schema.String),
    workout: Workout,
    templateId: Schema.NullOr(Schema.String),
    autoName: Schema.Boolean,
    revision: Schema.NullOr(Schema.Int),
  },
  success: BuilderMessage,
  mode: "queue",
  invalidates: () => [WorkoutsTag, ScheduleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, visit, workout, templateId, autoName, revision, ...args }) =>
        Effect.suspend(() => {
          const workoutId = args.workoutId ?? SecureRandom.uuidV4Unsafe();
          return client.workouts
            .put({
              params: { workoutId },
              payload: {
                workout: { ...workout, id: workoutId },
                autoName,
                ...(templateId === null ? {} : { templateId }),
                ...(revision === null ? {} : { baseRevision: revision }),
              },
            })
            .pipe(
              Effect.match({
                onSuccess: ({ workout: saved, updatedScheduledRunIds }) =>
                  BuilderMessage.StoredWorkout({
                    visit,
                    saved,
                    updatedRuns: updatedScheduledRunIds.length,
                  }),
                onFailure: (error) =>
                  isConflict(error)
                    ? BuilderMessage.ConflictedWorkout({ visit, workoutId })
                    : BuilderMessage.FailedWorkout({
                        visit,
                        workoutId,
                        action: "save",
                        reason: writeFailureText(error),
                      }),
              }),
              asUser(userId),
            );
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes a saved workout. A workout that another device deleted counts as deleted. */
export class DeleteWorkout extends Command.Service<DeleteWorkout>()("leveret/DeleteWorkout", {
  args: {
    userId: Schema.String,
    visit: Schema.Int,
    workoutId: Schema.String,
    revision: Schema.Int,
  },
  success: BuilderMessage,
  mode: "queue",
  invalidates: () => [WorkoutsTag, ScheduleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, visit, workoutId, revision }) =>
        client.workouts.remove({ params: { workoutId }, query: { baseRevision: revision } }).pipe(
          Effect.match({
            onSuccess: () => BuilderMessage.DeletedWorkout({ visit }),
            onFailure: (error) => {
              if (isMissing(error)) {
                return BuilderMessage.DeletedWorkout({ visit });
              }
              return isConflict(error)
                ? BuilderMessage.ConflictedWorkout({ visit, workoutId })
                : BuilderMessage.FailedWorkout({
                    visit,
                    workoutId,
                    action: "delete",
                    reason: writeFailureText(error),
                  });
            },
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Reads a saved workout again after a conflict. `null` when it does not exist any more. */
export class ReloadWorkout extends Command.Service<ReloadWorkout>()("leveret/ReloadWorkout", {
  args: { userId: Schema.String, visit: Schema.Int, workoutId: Schema.String },
  success: BuilderMessage,
  invalidates: () => [WorkoutsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, visit, workoutId }) =>
        client.workouts.list().pipe(
          Effect.match({
            onSuccess: ({ workouts }) =>
              BuilderMessage.ReloadedWorkout({
                visit,
                saved: Option.getOrNull(Arr.findFirst(workouts, (item) => item.id === workoutId)),
              }),
            onFailure: () => BuilderMessage.ConflictedWorkout({ visit, workoutId }),
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

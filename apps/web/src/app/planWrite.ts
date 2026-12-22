/**
 * The writes of the training plan. The plan page sends one change at a time,
 * with the revision of the plan that the change starts from. The server
 * refuses a change of an older plan, so no write replaces a plan that the
 * runner did not see.
 */
import {
  GoalRace,
  PlanAdaptation,
  PlanBlockWeek,
  type TrainingPlan,
  TrainingPlanDocument,
} from "@leveret/contract/Plan";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import {
  GetPlan,
  isConflict,
  LeveretClient,
  PlanTag,
  withAnswerLimit,
  writeFailureText,
} from "./leveret.ts";
import { asUser } from "./pageUser.ts";
import { type PlanBlock, planRequest, withAdaptation } from "./plan.ts";
import { NO_ANSWER, REFETCH_BUDGET } from "./scheduled.ts";

/** The block weeks and the adaptations of a plan. */
export const PlanBlockSchema = Schema.Struct({
  weeks: Schema.Array(PlanBlockWeek),
  adaptations: Schema.Array(PlanAdaptation),
});

/** What the runner changed. */
const PlanChange = UiSchema.TaggedEnum({
  Goal: {},
  Adapted: { adaptation: PlanAdaptation },
  /** The runner took back one or more adaptations. */
  Removed: {},
});

/** One change of the plan as the runner sent it. A retry sends the same plan again. */
const PlanSubmission = Schema.Struct({
  /** The number of the submission. Only the answer with this number settles it. */
  id: Schema.Int,
  change: PlanChange,
  goalRace: Schema.NullOr(GoalRace),
  block: PlanBlockSchema,
  /** The revision that the runner saw, or `null` without a stored plan. */
  baseRevision: Schema.NullOr(Schema.Int),
  /** The blocks before each adaptation of this visit, as they are after the write. */
  undo: Schema.Array(PlanBlockSchema),
});

export type PlanSubmission = typeof PlanSubmission.Type;

/** The changes of the plan. */
export const planChange = PlanChange;

/** The state of the write of the plan page. */
export const PlanWrite = UiSchema.TaggedEnum({
  Idle: {},
  Sending: { submission: PlanSubmission },
  Failed: { submission: PlanSubmission, reason: Schema.String },
  /** The server holds a newer plan. The runner chooses. */
  Conflicted: { submission: PlanSubmission },
});

export type PlanWrite = typeof PlanWrite.Type;

/** The answer of a write of the plan. */
export const PlanAnswer = UiSchema.TaggedEnum({
  Written: { document: TrainingPlanDocument },
  Conflicted: {},
  Refused: { reason: Schema.String },
});

type PlanAnswer = typeof PlanAnswer.Type;

/** The goal race and the block of a stored plan. */
export const contentOf = (
  plan: TrainingPlan | null,
): Pick<PlanSubmission, "goalRace" | "block"> => ({
  goalRace: plan?.goalRace ?? null,
  block: { weeks: plan?.blockWeeks ?? [], adaptations: plan?.adaptations ?? [] },
});

/** Tells if a stored plan is the plan of a submission. */
const holds = (plan: TrainingPlan | null, { goalRace, block }: PlanSubmission): boolean =>
  Equal.equals(contentOf(plan), { goalRace, block });

/**
 * Sends a submission with `PUT /plan`. A write without a base revision
 * replaces each stored plan, so a first plan reads the server before it
 * writes: a plan that is there is a conflict, or the result of this write.
 */
class PutPlan extends Command.Service<PutPlan>()("leveret/PutPlan", {
  args: { userId: Schema.String, submission: PlanSubmission },
  success: PlanAnswer,
  mode: "queue",
  invalidates: () => [PlanTag],
  writes: (answer, { userId }) =>
    answer._tag === "Written" ? [GetPlan.set({ userId }, answer.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const put = ({ goalRace, block, baseRevision }: PlanSubmission) =>
        Effect.map(
          client.plan.put({ payload: planRequest(goalRace, block, baseRevision) }),
          (document) => PlanAnswer.Written({ document }),
        );
      const putFirst = (submission: PlanSubmission) =>
        Effect.flatMap(client.plan.get(), (document) => {
          if (document.plan === null) {
            return put(submission);
          }
          return Effect.succeed(
            holds(document.plan, submission)
              ? PlanAnswer.Written({ document })
              : PlanAnswer.Conflicted(),
          );
        });
      return ({ userId, submission }) =>
        (submission.baseRevision === null ? putFirst(submission) : put(submission)).pipe(
          withAnswerLimit,
          Effect.catch((error) =>
            Effect.succeed(
              isConflict(error)
                ? PlanAnswer.Conflicted()
                : PlanAnswer.Refused({ reason: writeFailureText(error) }),
            ),
          ),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The layer of the plan write, for the component that sends it. */
export const planWriteLayer = PutPlan.layer;

/** Sends a submission. Its answer arrives after the shown plan is fresh again. */
export const sendPlan = <M>(
  userId: string,
  submission: PlanSubmission,
  answered: (submissionId: number, answer: PlanAnswer) => M,
): Command.Mapped<ReturnType<typeof PutPlan.make>, M> =>
  PutPlan.make({ userId, submission }).pipe(
    Command.map((answer) => answered(submission.id, answer)),
    Command.afterRefetch(REFETCH_BUDGET),
  );

/** The write after the answer of a submission, or the same write for the answer of another one. */
export const afterPlanAnswer = (
  write: PlanWrite,
  submissionId: number,
  answer: PlanAnswer,
): PlanWrite => {
  if (write._tag !== "Sending" || write.submission.id !== submissionId) {
    return write;
  }
  const { submission } = write;
  switch (answer._tag) {
    case "Written":
      return PlanWrite.Idle();
    case "Conflicted":
      return PlanWrite.Conflicted({ submission });
    case "Refused":
      return PlanWrite.Failed({ submission, reason: answer.reason });
  }
};

/** The write that the history keeps: no command waits for an answer after Back or Forward. */
export const keptPlanWrite = (write: PlanWrite): PlanWrite =>
  write._tag === "Sending"
    ? PlanWrite.Failed({ submission: write.submission, reason: NO_ANSWER })
    : write;

/** Tells if a stored plan holds the result of a failed write: then only its answer was lost. */
export const isStoredPlan = (write: PlanWrite, plan: TrainingPlan | null): boolean =>
  (write._tag === "Failed" || write._tag === "Conflicted") && holds(plan, write.submission);

/**
 * The change of a submission on top of a newer plan, or `null` when the newer
 * plan gives it no place. The goal race and the block are separate: a change
 * of one keeps the other as the newer plan has it.
 */
export const onNewerPlan = (
  { change, goalRace }: PlanSubmission,
  newer: TrainingPlan | null,
): Pick<PlanSubmission, "goalRace" | "block" | "undo"> | null => {
  const content = contentOf(newer);
  switch (change._tag) {
    case "Goal":
      return { goalRace, block: content.block, undo: [] };
    case "Adapted": {
      const block: PlanBlock = withAdaptation(content.block, change.adaptation);
      return Equal.equals(block.weeks, content.block.weeks)
        ? null
        : { goalRace: content.goalRace, block, undo: [content.block] };
    }
    case "Removed":
      return null;
  }
};

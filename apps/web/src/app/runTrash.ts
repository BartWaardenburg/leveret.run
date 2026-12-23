/**
 * The restore of a deleted run and its notice. The runs page offers it as
 * Undo directly after the delete, and the Trash page offers it for each run.
 */
import { icon } from "@leveret/ui/components/icons";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LeveretClient, RunsTag, ScheduleTag, ShoesTag, StretchesTag } from "./leveret.ts";
import { Writer } from "./pageUser.ts";
import { AppRoute } from "./routes.ts";
import { NO_ANSWER, send, writerOf } from "./write.ts";

/** The deleted run that a page tells about, and the state of its restore. */
export const TrashNotice = UiSchema.TaggedEnum({
  None: {},
  Deleted: { runId: Schema.String },
  Restoring: { runId: Schema.String },
  Failed: { runId: Schema.String, reason: Schema.String },
  Restored: { runId: Schema.String },
});

export type TrashNotice = typeof TrashNotice.Type;

/** The answer of a restore: `Failed` or `Restored`. */
const RestoreAnswer = UiSchema.TaggedEnum({
  Restored: { runId: Schema.String },
  Failed: { runId: Schema.String, reason: Schema.String },
});

type RestoreAnswer = typeof RestoreAnswer.Type;

/** The queries that count a run. A delete and a restore change all of them. */
export const RUN_CHANGE_TAGS = [RunsTag, ShoesTag, ScheduleTag, StretchesTag];

/** Brings a deleted run back with `POST /trash/runs/:runId/restore`. */
class RestoreDeletedRun extends Command.Service<RestoreDeletedRun>()("leveret/RestoreDeletedRun", {
  args: { writer: Writer, runId: Schema.String },
  success: RestoreAnswer,
  invalidates: () => RUN_CHANGE_TAGS,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, runId }) =>
        send(writer, client.runs.restoreDeleted({ params: { runId } }), {
          stored: () => RestoreAnswer.Restored({ runId }),
          missing: () => RestoreAnswer.Failed({ runId, reason: "No longer in Trash." }),
          conflicted: () => RestoreAnswer.Failed({ runId, reason: "Already imported again." }),
          refused: (reason) => RestoreAnswer.Failed({ runId, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The layer of the restore, for a component that sends it. */
export const restoreRunLayer = RestoreDeletedRun.layer;

/** Sends the restore of a deleted run. */
export const restoreRun = <M>(
  userId: string,
  runId: string,
  answered: (notice: TrashNotice) => M,
): Command.Mapped<ReturnType<typeof RestoreDeletedRun.make>, M> =>
  RestoreDeletedRun.make({ writer: writerOf(userId), runId }).pipe(Command.map(answered));

/**
 * The notice that the history keeps when the runner leaves the page. No
 * command waits for the answer of a restore after Back or Forward.
 */
export const keptNotice = (notice: TrashNotice): TrashNotice =>
  notice._tag === "Restoring"
    ? TrashNotice.Failed({ runId: notice.runId, reason: NO_ANSWER })
    : TrashNotice.None();

/** The link to a restored run. It takes the focus, because the restore button is gone. */
export const RESTORED_RUN_REF = Html.ref("RestoredRun", "a");

/** The message after a restore, with the link to the run. */
export const restoredNotice = <M>(
  h: Html.H<M>,
  runId: string,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  h.div
    .key("restored")
    .class("rr-undo")
    .children(
      h.p.attr("role", "status").class("rr-status").children("Run restored."),
      h.a
        .ref(RESTORED_RUN_REF)
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .attr("href", AppRoute.RunReview.href({ params: { runId } }))
        .children("Open run"),
    );

/** The message after a delete with its Undo button, the message after a restore, or `null`. */
export const undoNotice = <M>(
  h: Html.H<M>,
  notice: TrashNotice,
  undo: (runId: string) => M,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> | null => {
  switch (notice._tag) {
    case "None":
      return null;
    case "Restored":
      return restoredNotice(h, notice.runId);
    case "Deleted":
    case "Restoring":
    case "Failed":
      return h.div
        .key("deleted")
        .class("rr-undo")
        .children(
          h.p.attr("role", "status").class("rr-status").children("Run deleted."),
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(notice._tag === "Restoring")
            .on("click", undo(notice.runId))
            .children(icon(h, "restore", 14), notice._tag === "Restoring" ? "Restoring" : "Undo"),
          notice._tag === "Failed"
            ? h.p.attr("role", "alert").class("rr-alert").children(notice.reason)
            : null,
        );
  }
};

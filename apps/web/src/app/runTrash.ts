/**
 * The restore of a deleted run and its notice. The runs page offers it as
 * Undo directly after the delete, and the Trash page offers it for each run.
 */
import { ConflictError } from "@leveret/contract/Errors";
import { icon } from "@leveret/ui/components/icons";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { focusWhenLost } from "./focus.ts";
import { LeveretClient, RunsTag, ScheduleTag, ShoesTag, StretchesTag } from "./leveret.ts";
import { Writer } from "./pageUser.ts";
import { AppRoute } from "./routes.ts";
import { CHANGED_ELSEWHERE, NO_ANSWER, send, writerOf } from "./write.ts";

/** One delete of a run. The change number tells it from a later delete of the same run. */
export const DeletedRun = Schema.Struct({ runId: Schema.String, changeSeq: Schema.Int });

type DeletedRun = typeof DeletedRun.Type;

/** The deleted run that a page tells about, and the state of its restore. */
export const TrashNotice = UiSchema.TaggedEnum({
  None: {},
  Deleted: { run: DeletedRun },
  Restoring: { run: DeletedRun },
  Failed: { run: DeletedRun, reason: Schema.String },
  Restored: { runId: Schema.String },
});

export type TrashNotice = typeof TrashNotice.Type;

/** The answer of a restore: `Failed` or `Restored`. */
const RestoreAnswer = UiSchema.TaggedEnum({
  Restored: { runId: Schema.String },
  Failed: { run: DeletedRun, reason: Schema.String },
});

type RestoreAnswer = typeof RestoreAnswer.Type;

/** The queries that count a run. A delete and a restore change all of them. */
export const RUN_CHANGE_TAGS = [RunsTag, ShoesTag, ScheduleTag, StretchesTag];

/** The reason of a refused restore. A conflict has two causes, and the server names the one of this run. */
const restoreRefusal = (reason: string, error: unknown): string =>
  reason === CHANGED_ELSEWHERE && Schema.is(ConflictError)(error) ? error.message : reason;

/** Brings a deleted run back with `POST /trash/runs/:runId/restore`. */
class RestoreDeletedRun extends Command.Service<RestoreDeletedRun>()("leveret/RestoreDeletedRun", {
  args: { writer: Writer, run: DeletedRun },
  success: RestoreAnswer,
  invalidates: () => RUN_CHANGE_TAGS,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, run }) => {
        const { runId, changeSeq } = run;
        return send(
          writer,
          client.runs.restoreDeleted({ params: { runId }, query: { baseChangeSeq: changeSeq } }),
          {
            stored: () => RestoreAnswer.Restored({ runId }),
            missing: () => RestoreAnswer.Failed({ run, reason: "No longer in Trash." }),
            refused: (reason, error) =>
              RestoreAnswer.Failed({ run, reason: restoreRefusal(reason, error) }),
          },
        );
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The layer of the restore, for a component that sends it. */
export const restoreRunLayer = RestoreDeletedRun.layer;

/** Sends the restore of a deleted run. */
export const restoreRun = <M>(
  userId: string,
  run: DeletedRun,
  answered: (notice: TrashNotice) => M,
): Command.Mapped<ReturnType<typeof RestoreDeletedRun.make>, M> =>
  RestoreDeletedRun.make({ writer: writerOf(userId), run }).pipe(Command.map(answered));

/**
 * The notice that the history keeps when the runner leaves the page. No
 * command waits for the answer of a restore after Back or Forward.
 */
export const keptNotice = (notice: TrashNotice): TrashNotice =>
  notice._tag === "Restoring"
    ? TrashNotice.Failed({ run: notice.run, reason: NO_ANSWER })
    : TrashNotice.None();

/** The link to a restored run. */
const RESTORED_RUN_REF = Html.ref("RestoredRun", "a");

const RESTORE_REF = Html.ref("RestoreRun", "button");

/** The button that restores a run. A page has one per deleted run. */
export const restoreButtonRef = ({ runId }: DeletedRun): typeof RESTORE_REF =>
  RESTORE_REF.at(runId);

/**
 * Gives the focus back after a restore, because the button is disabled while
 * the restore runs. After a failure the button takes it for a retry. After a
 * restore the button is gone, so the link to the run takes it.
 */
export const focusAfterRestore = (notice: TrashNotice): ReturnType<typeof focusWhenLost> =>
  notice._tag === "Failed"
    ? focusWhenLost(restoreButtonRef(notice.run))
    : focusWhenLost(RESTORED_RUN_REF);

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
  undo: (run: DeletedRun) => M,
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
            .ref(restoreButtonRef(notice.run))
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(notice._tag === "Restoring")
            .on("click", undo(notice.run))
            .children(icon(h, "restore", 14), notice._tag === "Restoring" ? "Restoring" : "Undo"),
          notice._tag === "Failed"
            ? h.p.attr("role", "alert").class("rr-alert").children(notice.reason)
            : null,
        );
  }
};

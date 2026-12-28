/** The delete confirmation of a run: a native modal with the values that the delete changes. */
import { RUN_TRASH_DAYS, type RunSummary } from "@leveret/contract/Runs";
import type * as HttpClient from "effect/http/HttpClient";
import { Html } from "effect/ui/html";
import { formAlert } from "../../alertView.ts";
import { notRefreshed } from "../../view.ts";
import { DeleteEffect } from "./DeleteEffect.ts";

/** The button that sends the delete, so a failed delete gives the focus back. */
export const CONFIRM_DELETE_REF = Html.ref("ConfirmDelete", "button");

/** The id of the sentence that describes the dialog. */
const NOTE_ID = "delete-run-note";

/** What the open confirmation shows: the run, and the state of the delete. */
interface DeleteView {
  readonly userId: string;
  readonly run: RunSummary;
  readonly deleting: boolean;
  /** `true` while the run is not of the last read. The delete then waits for a new read. */
  readonly old: boolean;
  /** Why the last delete failed, or `null`. */
  readonly failure: string | null;
}

/** The choices of the dialog. */
interface DeleteChoices<M> {
  readonly keep: M;
  readonly remove: M;
}

/** The delete confirmation, open as a modal while `view` is not `null`. Escape keeps the run. */
export const deleteDialog = <M>(
  h: Html.H<M>,
  view: DeleteView | null,
  choices: DeleteChoices<M>,
): Html.Element<M, HttpClient.HttpClient, Html.EventsOf<"dialog">, HTMLDialogElement, "dialog"> =>
  h.dialog
    .class("rr-dialog")
    .attrs({ "aria-label": "Delete run", "aria-describedby": NOTE_ID })
    .modal(view !== null)
    .on("cancel", () => choices.keep, { preventDefault: true })
    .children(view === null ? null : dialogBody(h, view, choices));

const dialogBody = <M>(
  h: Html.H<M>,
  { userId, run, deleting, old, failure }: DeleteView,
  choices: DeleteChoices<M>,
) =>
  h.div.class("rr-dialog-body").children(
    h.h2("Delete run"),
    h.p
      .attr("id", NOTE_ID)
      .class("rr-delete-note")
      .children(`Moves to Trash for ${RUN_TRASH_DAYS} days, then removed for good.`),
    DeleteEffect(h, {
      key: `delete-effect-${run.id}`,
      props: {
        userId,
        runId: run.id,
        shoeDistanceM: run.shoeId === undefined ? null : run.distanceM,
      },
    }),
    old ? notRefreshed(h) : null,
    failure === null ? null : formAlert(h, failure),
    h.div.class("rr-dialog-actions").children(
      h.button
        .attrs({ type: "button", autofocus: "" })
        .class("rr-button", "rr-button-quiet")
        .disabled(deleting)
        .on("click", choices.keep)
        .children("Keep run"),
      h.button
        .ref(CONFIRM_DELETE_REF)
        .attr("type", "button")
        .class("rr-button", "rr-button-danger")
        .disabled(deleting || old)
        .on("click", choices.remove)
        .children(deleting ? "Deleting" : "Delete run"),
    ),
  );

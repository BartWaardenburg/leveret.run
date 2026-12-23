/**
 * The parts of a sheet that plans a run. The workout builder and the week
 * card share them: the frame of the sheet, the date and the route.
 */
import type { SavedRoute } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

/** The first and the last day that a date field accepts. */
export interface DayRange {
  readonly from: string;
  readonly to: string;
}

/** Tells if a text is a day inside a range. */
export const isDayIn = (date: string, range: DayRange): boolean =>
  /^\d{4}-\d{2}-\d{2}$/u.test(date) && date >= range.from && date <= range.to;

/** A button of a sheet. */
type SheetButton<M> = Html.Element<M, never, Html.Events, HTMLButtonElement, "button">;

/** The frame of a sheet: a native modal with a title. Escape sends `close`. */
export const sheet = <M>(
  h: Html.H<M>,
  view: {
    readonly title: string;
    /** `true` while a write is on its way. The fields then take no change. */
    readonly isSending: boolean;
    readonly body: View.Children<M, never>;
    readonly failure: string | null;
    readonly actions: ReadonlyArray<SheetButton<M>>;
  } | null,
  close: M,
): Html.Element<M, never, Html.EventsOf<"dialog">, HTMLDialogElement, "dialog"> =>
  h.dialog
    .class("rr-dialog")
    .attr("aria-label", view?.title)
    .modal(view !== null)
    .on("cancel", () => close, { preventDefault: true })
    .children(
      view === null
        ? null
        : h.div
            .class("rr-dialog-body")
            .children(
              h.h2(view.title),
              h.fieldset
                .class("rr-dialog-fields")
                .attr("aria-label", view.title)
                .disabled(view.isSending)
                .children(view.body),
              view.failure === null
                ? null
                : h.p.attr("role", "alert").class("rr-alert").children(view.failure),
              h.div.class("rr-dialog-actions").children(view.actions),
            ),
    );

/** The quiet button of a sheet that changes nothing. */
export const cancelButton = <M>(h: Html.H<M>, close: M): SheetButton<M> =>
  h.button
    .attr("type", "button")
    .class("rr-button", "rr-button-quiet")
    .on("click", close)
    .children("Cancel");

/** The date field of a sheet. `noteId` is the element with a text about the date, or `null`. */
export const dateField = <M>(
  h: Html.H<M>,
  date: string,
  range: DayRange,
  chose: (date: string) => M,
  noteId: string | null = null,
): Html.Element<M, never, Html.Events, HTMLLabelElement, "label"> =>
  h.label.class("rr-field").children(
    "Date",
    h.input
      .class("rr-input")
      .attrs({
        type: "date",
        name: "date",
        min: range.from,
        max: range.to,
        "aria-invalid": isDayIn(date, range) ? undefined : "true",
        "aria-describedby": noteId ?? undefined,
      })
      .value(date)
      .on("change", ({ value }) => chose(value)),
  );

/** The route field of a sheet: the saved routes after `No route`. An empty identifier is no route. */
export const routeField = <M>(
  h: Html.H<M>,
  routes: ReadonlyArray<SavedRoute>,
  routeId: string,
  chose: (routeId: string) => M,
): Html.Element<M, never, Html.Events, HTMLLabelElement, "label"> =>
  h.label.class("rr-field").children(
    "Route",
    h.select
      .class("rr-select")
      .attrs({ name: "route", "aria-label": "Route" })
      .on("change", ({ value }) => chose(value))
      .children(
        h.option
          .key("")
          .attr("value", "")
          .selected(routeId === "")
          .children("No route"),
        ...Arr.map(routes, (route) =>
          h.option
            .key(route.id)
            .attr("value", route.id)
            .selected(route.id === routeId)
            .children(route.name),
        ),
      ),
  );

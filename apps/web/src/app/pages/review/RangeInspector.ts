/**
 * The range inspector of a run review: the messages of the selection, the
 * start and end controls below the chart, and the sticky strip with the
 * numbers of the selected range and the trim confirmation.
 */
import { RunDetailDocument } from "@leveret/contract/Runs";
import { MIN_TRIM_DURATION_SEC } from "@leveret/models/Trim";
import { icon } from "@leveret/ui/components/icons";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, kilometres, numberText } from "../../format.ts";
import type { RangeSummary, TimeRange } from "../../rangeInspector.ts";

/**
 * The messages of the run review: the selected range, the stretch sheet,
 * the GPX export, and the trim of the run to the selected range.
 */
export const ReviewMessage = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
  MovedStart: { text: Schema.String },
  MovedEnd: { text: Schema.String },
  OpenedSheet: {},
  ClosedSheet: {},
  ExportedGpx: {},
  AskedTrim: {},
  CancelledTrim: {},
  ConfirmedTrim: {},
  TrimmedRun: { document: RunDetailDocument },
  FailedTrim: { reason: Schema.String },
});

export type ReviewMessage = typeof ReviewMessage.Type;

/** The trim of the selected range: no question, the open confirmation, or the request in flight. */
export const TrimState = Schema.Literals(["idle", "confirming", "applying"]);

type TrimState = typeof TrimState.Type;

/** The trim part of the strip: the state, the duration of the run now, and a failure text. */
interface TrimView {
  readonly state: TrimState;
  readonly runDurationSec: number;
  readonly failure: string | null;
}

/** `true` when the range is long enough for a trim: the API keeps at least 10 seconds. */
export const canTrim = (summary: RangeSummary): boolean =>
  summary.durationSec >= MIN_TRIM_DURATION_SEC;

/** A div element of the inspector. */
type Div = Html.Element<ReviewMessage, never, Html.Events, HTMLDivElement, "div">;

/** A section element of the inspector. */
type Section = Html.Element<ReviewMessage, never, Html.Events, HTMLElement, "section">;

/** One range slider with its label and its clock value. */
const slider = (
  h: Html.H<ReviewMessage>,
  id: string,
  label: string,
  value: number,
  totalSec: number,
  onInput: (text: string) => ReviewMessage,
) =>
  h.div.class("rr-range-field").children(
    h.label.attr("for", id).children(label),
    h.input
      .class("rr-range")
      .attrs({
        id,
        type: "range",
        min: "0",
        max: String(Math.round(totalSec)),
        step: "1",
        "aria-valuetext": clockText(value),
      })
      .value(String(value))
      .on("input", ({ value: text }) => onInput(text)),
    h.span.class("rr-range-value").attr("aria-hidden", "true").children(clockText(value)),
  );

/** The message of a key in the inspector: Escape clears the range. */
const clearOnEscape = ({ key }: { readonly key: string }): ReviewMessage | undefined =>
  key === "Escape" ? ReviewMessage.ClearedRange() : undefined;

/**
 * The start and end controls of the range: two sliders over the run time
 * and a clear button. They select a range without a pointer. Escape in the
 * controls clears the range.
 */
export const rangeControls = (
  h: Html.H<ReviewMessage>,
  totalSec: number,
  selection: TimeRange | null,
): Div =>
  h.div
    .class("rr-range-controls")
    .attrs({ role: "group", "aria-label": "Range" })
    .on("keydown", (event) => (selection === null ? undefined : clearOnEscape(event)))
    .children(
      slider(h, "range-start", "Start", selection?.startSec ?? 0, totalSec, (text) =>
        ReviewMessage.MovedStart({ text }),
      ),
      slider(h, "range-end", "End", selection?.endSec ?? Math.round(totalSec), totalSec, (text) =>
        ReviewMessage.MovedEnd({ text }),
      ),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(selection === null)
        .on("click", ReviewMessage.ClearedRange())
        .children("Clear"),
    );

/** The mean power over the mean heart rate of a range, or `null` without both. */
const efficiencyOf = (summary: RangeSummary): number | null =>
  summary.averagePowerW === null ||
  summary.averageHeartRateBpm === null ||
  summary.averageHeartRateBpm <= 0
    ? null
    : summary.averagePowerW / summary.averageHeartRateBpm;

/** One readout of the strip: the name and the value with its unit. */
const readout = (h: Html.H<ReviewMessage>, name: string, value: string, unit: string) =>
  h.div
    .key(name)
    .class("rr-selection-cell")
    .children(h.dt(name), h.dd(value, unit === "" || value === "-" ? null : h.small(` ${unit}`)));

/**
 * The trim confirmation: the duration before and after, the note that the
 * API keeps the original recording, and the Apply trim and Cancel actions.
 */
const trimConfirmation = (h: Html.H<ReviewMessage>, summary: RangeSummary, trim: TrimView) => {
  const applying = trim.state === "applying";
  return h.div
    .class("rr-confirm", "rr-trim-confirm")
    .attrs({ role: "group", "aria-label": "Trim run" })
    .children(
      h.p
        .class("rr-trim-diff")
        .children(
          "Duration ",
          h.b(clockText(trim.runDurationSec)),
          h.span.attr("aria-hidden", "true").children(" → "),
          h.span.class("rr-visually-hidden").children(" to "),
          h.b(clockText(summary.durationSec)),
        ),
      h.p.class("rr-muted").children("Original recording is kept."),
      h.div.class("rr-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-sm")
          .disabled(applying)
          .on("click", ReviewMessage.ConfirmedTrim())
          .children(applying ? "Trimming" : "Apply trim"),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet", "rr-button-sm")
          .disabled(applying)
          .on("click", ReviewMessage.CancelledTrim())
          .children("Cancel"),
      ),
    );
};

/**
 * The sticky strip of a selected range, as the Paper range inspector draws
 * it: the distance, time, pace, power, heart rate, efficiency and cadence
 * on a paper strip, then the span with the Clear, Trim to selection and
 * Save as Stretch actions. Trim to selection opens a confirmation with
 * the new duration. A range under 10 seconds cannot be a trim. Escape in the strip clears the range. A range without a distance
 * at its first or last sample has no distance, no pace and no stretch, and
 * the strip says so. The strip stays in the page flow while the stretch
 * sheet below it is open, so the sheet is not hidden behind the strip.
 */
export const selectionStrip = (
  h: Html.H<ReviewMessage>,
  summary: RangeSummary,
  sheetOpen: boolean,
  trim: TrimView,
): Section => {
  const hasDistance = summary.distanceM !== null && summary.distanceM > 0;
  return h.section
    .class("rr-card", "rr-selection")
    .attrs({
      "aria-label": "Selected range",
      "data-range": `${summary.range.startSec}-${summary.range.endSec}`,
      "data-sheet": sheetOpen ? "open" : undefined,
    })
    .on("keydown", clearOnEscape)
    .children(
      h.dl
        .class("rr-selection-cells")
        .children(
          readout(h, "Selected", numberText(kilometres(summary.distanceM), 2), "km"),
          readout(h, "Time", clockText(summary.durationSec), ""),
          readout(h, "Pace", clockText(summary.paceSecPerKm), "/km"),
          readout(h, "Power", numberText(summary.averagePowerW), "W"),
          readout(h, "HR", numberText(summary.averageHeartRateBpm), "bpm"),
          readout(h, "Efficiency", numberText(efficiencyOf(summary), 2), "W/bpm"),
          readout(h, "Cadence", numberText(summary.averageCadenceSpm), "spm"),
        ),
      h.div.class("rr-selection-foot").children(
        h.p
          .class("rr-selection-span")
          .children(
            h.span
              .attr("aria-hidden", "true")
              .children(
                `${clockText(summary.range.startSec)} \u2192 ${clockText(summary.range.endSec)}`,
              ),
            h.span
              .class("rr-visually-hidden")
              .children(
                `${clockText(summary.range.startSec)} to ${clockText(summary.range.endSec)}`,
              ),
          ),
        h.div.class("rr-actions", "rr-selection-actions").children(
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", ReviewMessage.ClearedRange())
            .children("Clear"),
          h.button
            .attrs({
              type: "button",
              "aria-expanded": trim.state === "idle" ? "false" : "true",
            })
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(!canTrim(summary) || trim.state === "applying")
            .on(
              "click",
              trim.state === "idle" ? ReviewMessage.AskedTrim() : ReviewMessage.CancelledTrim(),
            )
            .children(icon(h, "trim", 14), "Trim to selection"),
          h.button
            .attrs({ type: "button", "aria-expanded": sheetOpen ? "true" : "false" })
            .class("rr-button", "rr-button-sm")
            .disabled(!hasDistance)
            .on("click", sheetOpen ? ReviewMessage.ClosedSheet() : ReviewMessage.OpenedSheet())
            .children(icon(h, "plus", 14), "Save as stretch"),
        ),
      ),
      trim.state === "idle" ? null : trimConfirmation(h, summary, trim),
      trim.failure === null
        ? null
        : h.p.attr("role", "alert").class("rr-alert", "rr-selection-note").children(trim.failure),
      hasDistance
        ? null
        : h.p
            .class("rr-muted", "rr-selection-note")
            .attr("data-no-distance", "")
            .children(
              "No distance at the start or end of this range, so it has no pace, grade or stretch.",
            ),
    );
};

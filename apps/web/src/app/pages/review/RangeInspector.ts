/**
 * The range inspector of a run review: the messages of the selection, the
 * start and end controls below the chart, and the sticky strip with the
 * numbers of the selected range.
 */
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, kilometres, numberText } from "../../format.ts";
import type { RangeSummary, TimeRange } from "../../rangeInspector.ts";

/** The messages of the run review: the selected range, the stretch sheet, and the GPX export. */
export const ReviewMessage = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
  MovedStart: { text: Schema.String },
  MovedEnd: { text: Schema.String },
  OpenedSheet: {},
  ClosedSheet: {},
  ExportedGpx: {},
});

export type ReviewMessage = typeof ReviewMessage.Type;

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

/** One readout of the strip: the name and the value with its unit. */
const readout = (h: Html.H<ReviewMessage>, name: string, value: string, unit: string) =>
  h.div
    .key(name)
    .class("rr-selection-cell")
    .children(h.dt(name), h.dd(value, unit === "" || value === "-" ? null : h.small(` ${unit}`)));

/**
 * The sticky strip of a selected range: the span, its time, distance,
 * power, heart rate, pace and cadence, and the Save as Stretch and Clear
 * actions. Escape in the strip clears the range. A range without a distance
 * at its first or last sample has no distance, no pace and no stretch, and
 * the strip says so. The strip stays in the page flow while the stretch
 * sheet below it is open, so the sheet is not hidden behind the strip.
 */
export const selectionStrip = (
  h: Html.H<ReviewMessage>,
  summary: RangeSummary,
  sheetOpen: boolean,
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
      h.p
        .class("rr-selection-span")
        .children(
          h.b(`${clockText(summary.range.startSec)} to ${clockText(summary.range.endSec)}`),
        ),
      h.dl
        .class("rr-selection-cells")
        .children(
          readout(h, "Duration", clockText(summary.durationSec), ""),
          readout(h, "Distance", numberText(kilometres(summary.distanceM), 2), "km"),
          readout(h, "Avg power", numberText(summary.averagePowerW), "W"),
          readout(h, "Avg HR", numberText(summary.averageHeartRateBpm), "bpm"),
          readout(h, "Pace", clockText(summary.paceSecPerKm), "/km"),
          readout(h, "Cadence", numberText(summary.averageCadenceSpm), "spm"),
        ),
      h.div.class("rr-actions").children(
        h.button
          .attrs({ type: "button", "aria-expanded": sheetOpen ? "true" : "false" })
          .class("rr-button", "rr-button-sm")
          .disabled(!hasDistance)
          .on("click", sheetOpen ? ReviewMessage.ClosedSheet() : ReviewMessage.OpenedSheet())
          .children("Save as stretch"),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet", "rr-button-sm")
          .on("click", ReviewMessage.ClearedRange())
          .children("Clear"),
      ),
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

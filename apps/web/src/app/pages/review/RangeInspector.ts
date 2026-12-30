/**
 * The range inspector of a run review: the messages of the selection and
 * the strip with the numbers of the selected range and the trim
 * confirmation.
 */
import { RunDetailDocument, RunSummary } from "@leveret/contract/Runs";
import { MIN_TRIM_DURATION_SEC } from "@leveret/models/Trim";
import { icon } from "@leveret/ui/components/icons";
import type { ChartEvents } from "@leveret/ui/components/chartDrag";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { clockText, numberText } from "../../format.ts";
import { RouteLensSchema } from "../../map/lensLegend.ts";
import { distanceNumber, paceNumber, type PowerDisplay, powerNumber } from "../../units.ts";
import type { RangeSummary } from "../../rangeInspector.ts";

/**
 * The messages of the run review: the selected range, the stretch sheet,
 * the GPX export, a stored edit of the run, the trim of the run to the
 * selected range, the colour lens of the map, and the sets of the steps table.
 */
export const ReviewMessage = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
  FinishedRange: {},
  ToggledTouch: {},
  OpenedSheet: {},
  ClosedSheet: {},
  ExportedGpx: {},
  ReceivedRun: { run: RunSummary },
  AskedTrim: {},
  CancelledTrim: {},
  ConfirmedTrim: {},
  TrimmedRun: { document: RunDetailDocument },
  FailedTrim: { reason: Schema.String },
  ChoseLens: { lens: RouteLensSchema },
  ToggledSet: { stepIndex: Schema.Finite },
});

export type ReviewMessage = typeof ReviewMessage.Type;

/** The message of a range event of the chart. */
export const chartMessage = (event: ChartEvents): ReviewMessage => {
  switch (event._tag) {
    case "SelectedRange":
      return ReviewMessage.SelectedRange({
        startSeconds: event.startSeconds,
        endSeconds: event.endSeconds,
      });
    case "ClearedRange":
      return ReviewMessage.ClearedRange();
    case "FinishedRange":
      return ReviewMessage.FinishedRange();
  }
};

/**
 * What a horizontal swipe does on a chart that is wider than its viewport:
 * it pans the chart, or it selects a range.
 */
export const TouchGesture = Schema.Literals(["pan", "select"]);

export type TouchGesture = typeof TouchGesture.Type;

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

/** A section element of the inspector. */
type Section = Html.Element<ReviewMessage, never, Html.Events, HTMLElement, "section">;

/** The message of a key in the inspector: Escape clears the range. */
const clearOnEscape = ({ key }: { readonly key: string }): ReviewMessage | undefined =>
  key === "Escape" ? ReviewMessage.ClearedRange() : undefined;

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

/** The time that a trim removes, or a dash for a trim that keeps the full run. */
const cutText = (seconds: number): string =>
  Math.round(seconds) <= 0 ? "-" : `\u2212${clockText(seconds)}`;

/**
 * The trim confirmation: the duration before and after, the note that the
 * API keeps the original recording, and the Apply trim and Cancel actions.
 */
const trimConfirmation = (
  h: Html.H<ReviewMessage>,
  summary: RangeSummary,
  trim: TrimView,
  old: boolean,
) => {
  const applying = trim.state === "applying";
  return h.div
    .class("rr-confirm", "rr-trim-confirm")
    .attrs({ role: "group", "aria-label": "Trim run" })
    .children(
      compareTable(h, {
        label: "Duration before and after the trim",
        columns: ["Measure", "Now", "Trimmed", "Change"],
        strong: [1, 2],
        rows: [
          {
            key: "duration",
            name: "Duration",
            cells: [
              clockText(trim.runDurationSec),
              clockText(summary.durationSec),
              cutText(trim.runDurationSec - summary.durationSec),
            ],
          },
        ],
      }),
      h.p.class("rr-muted").children("Original recording kept"),
      h.div.class("rr-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-sm")
          .disabled(old || applying)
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
 * The strip of a selected range, as the Paper range inspector draws
 * it: the distance, time, pace, power, heart rate, efficiency and cadence
 * on a paper strip, then the span with the Clear, Trim to selection and
 * Save as Stretch actions. Trim to selection opens a confirmation with
 * the new duration. A range under 10 seconds cannot be a trim. Escape in the
 * strip clears the range. A range without a distance at its first or last
 * sample has no distance, no pace and no stretch, and the strip says so. A
 * range of an `old` run starts no trim and no stretch, because the last read
 * failed and the run can have another timeline now. A trim in flight locks
 * the range, so Clear and Save as Stretch are off until its answer. `data-sheet` keeps the
 * strip in the page flow while the stretch sheet below it is open, so the
 * sheet is not behind the strip.
 */
export const selectionStrip = (
  h: Html.H<ReviewMessage>,
  summary: RangeSummary,
  sheetOpen: boolean,
  trim: TrimView,
  unit: DistanceUnit,
  display: PowerDisplay,
  old: boolean,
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
          readout(h, "Selected", distanceNumber(summary.distanceM, unit), unit),
          readout(h, "Time", clockText(summary.durationSec), ""),
          readout(h, "Pace", paceNumber(summary.paceSecPerKm, unit), `/${unit}`),
          readout(h, "Power", powerNumber(summary.averagePowerW, display), display.unit),
          readout(h, "HR", numberText(summary.averageHeartRateBpm), "bpm"),
          readout(h, "Efficiency", numberText(efficiencyOf(summary), 2), "W/bpm"),
          readout(h, "Cadence", numberText(summary.averageCadenceSpm), "spm"),
        ),
      h.div.class("rr-selection-foot").children(
        h.p
          .class("rr-selection-span")
          .children(`${clockText(summary.range.startSec)} to ${clockText(summary.range.endSec)}`),
        h.div.class("rr-actions", "rr-selection-actions").children(
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(trim.state === "applying")
            .on("click", ReviewMessage.ClearedRange())
            .children("Clear"),
          h.button
            .attrs({
              type: "button",
              "aria-expanded": trim.state === "idle" ? "false" : "true",
            })
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(old || !canTrim(summary) || trim.state === "applying")
            .on(
              "click",
              trim.state === "idle" ? ReviewMessage.AskedTrim() : ReviewMessage.CancelledTrim(),
            )
            .children(icon(h, "trim", 14), "Trim to selection"),
          h.button
            .attrs({ type: "button", "aria-expanded": sheetOpen ? "true" : "false" })
            .class("rr-button", "rr-button-sm")
            .disabled(!hasDistance || trim.state === "applying" || (old && !sheetOpen))
            .on("click", sheetOpen ? ReviewMessage.ClosedSheet() : ReviewMessage.OpenedSheet())
            .children(icon(h, "plus", 14), "Save as stretch"),
        ),
      ),
      trim.state === "idle" ? null : trimConfirmation(h, summary, trim, old),
      trim.failure === null
        ? null
        : h.p.attr("role", "alert").class("rr-alert", "rr-selection-note").children(trim.failure),
      hasDistance
        ? null
        : h.p
            .class("rr-muted", "rr-selection-note")
            .attr("data-no-distance", "")
            .children("No distance in this range"),
    );
};

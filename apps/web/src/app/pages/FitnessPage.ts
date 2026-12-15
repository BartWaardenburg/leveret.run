import type { FitnessReportDocument } from "@leveret/contract/Runs";
import { MetricStatView } from "@leveret/ui/components/MetricStatView";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { finite, numberText } from "../format.ts";
import { GetFitness } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  cellStyle,
  headCellStyle,
  linkStyle,
  loading,
  metricRowStyle,
  numberCellStyle,
  pageHeading,
  readFailure,
  sectionHeading,
  tableStyle,
} from "../view.ts";

/** The number of recent days in the fitness table. */
const RECENT_DAYS = 14;

/** The difference between the critical power of Leveret and of Stryd, or `null`. */
const cpDelta = (leveret: number | null, stryd: number | null): number | null =>
  leveret === null || stryd === null ? null : leveret - stryd;

/** A signed whole number, such as `+12` or `-3`, or `-` when missing. */
const signedText = (value: number | null): string =>
  value === null || !Number.isFinite(value)
    ? numberText(null)
    : `${value > 0 ? "+" : ""}${value.toFixed(0)}`;

const headRow = <M>(h: Html.H<M>, labels: ReadonlyArray<string>) =>
  h.thead(
    h.tr(
      Arr.map(labels, (label, index) =>
        h.th
          .key(label)
          .attr("scope", "col")
          .style(index === 0 ? headCellStyle : { ...headCellStyle, textAlign: "right" })
          .children(label),
      ),
    ),
  );

const report = <M>(h: Html.H<M>, value: FitnessReportDocument) => {
  const latest = Arr.last(value.series);
  const latestOf = (pick: (point: (typeof value.series)[number]) => number): number | null =>
    Option.match(latest, { onNone: () => null, onSome: (point) => finite(pick(point)) });
  const recent = Arr.reverse(Arr.takeRight(value.series, RECENT_DAYS));
  const history = Arr.reverse(value.cpHistory);
  return h.div(
    h.div.style(metricRowStyle).children(
      MetricStatView(h, {
        key: "cp",
        props: { label: "Critical power", value: finite(value.latestCpWatts), unit: "W" },
      }),
      MetricStatView(h, {
        key: "fitness",
        props: {
          label: "Fitness",
          value: latestOf((point) => point.fitness),
          unit: "",
          decimals: 1,
        },
      }),
      MetricStatView(h, {
        key: "fatigue",
        props: {
          label: "Fatigue",
          value: latestOf((point) => point.fatigue),
          unit: "",
          decimals: 1,
        },
      }),
      MetricStatView(h, {
        key: "form",
        props: { label: "Form", value: latestOf((point) => point.form), unit: "", decimals: 1 },
      }),
    ),
    sectionHeading(h, "Critical power"),
    history.length === 0
      ? h.p("No critical power.")
      : h.table
          .attr("aria-label", "Critical power")
          .style(tableStyle)
          .children(
            headRow(h, ["Date", "Leveret CP (W)", "Stryd CP (W)", "Delta (W)"]),
            h.tbody(
              Arr.map(history, (entry) =>
                h.tr.key(`${entry.date}-${entry.runId}`).children(
                  h.td.style(cellStyle).children(
                    h.a
                      .attr("href", AppRoute.RunReview.href({ params: { runId: entry.runId } }))
                      .style(linkStyle)
                      .children(entry.date),
                  ),
                  h.td.style(numberCellStyle).children(numberText(entry.leveretCpWatts)),
                  h.td.style(numberCellStyle).children(numberText(entry.strydCpWatts)),
                  h.td
                    .style(numberCellStyle)
                    .children(signedText(cpDelta(entry.leveretCpWatts, entry.strydCpWatts))),
                ),
              ),
            ),
          ),
    sectionHeading(h, "Fitness, fatigue and form"),
    recent.length === 0
      ? h.p("No load.")
      : h.table
          .attr("aria-label", "Fitness, fatigue and form")
          .style(tableStyle)
          .children(
            headRow(h, ["Date", "Load", "Fitness", "Fatigue", "Form"]),
            h.tbody(
              Arr.map(recent, (point) =>
                h.tr
                  .key(point.date)
                  .children(
                    h.td.style(cellStyle).children(point.date),
                    h.td.style(numberCellStyle).children(numberText(point.load, 1)),
                    h.td.style(numberCellStyle).children(numberText(point.fitness, 1)),
                    h.td.style(numberCellStyle).children(numberText(point.fatigue, 1)),
                    h.td.style(numberCellStyle).children(numberText(point.form, 1)),
                  ),
              ),
            ),
          ),
  );
};

/** The critical power history and the fitness, fatigue and form of the user. */
export const FitnessPage = Html.component({
  name: "FitnessPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fitness: { query: GetFitness, args: ({ props }) => ({ userId: props.userId }) } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Fitness")],
    view: (h) =>
      h.section(
        pageHeading(h, "Fitness"),
        AsyncResult.match(h.queries.fitness, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) => report(h, value),
        }),
      ),
  })
  .pipe(Component.provide(GetFitness.layer));

import type { RunSummary } from "@leveret/contract/Runs";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockText, kilometres, numberText, signatureBars, startText } from "../format.ts";
import { ListRuns } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  cellStyle,
  headCellStyle,
  linkStyle,
  loading,
  numberCellStyle,
  pageHeading,
  readFailure,
  tableStyle,
} from "../view.ts";

/** The column heads of the runs table. The unit of a number is in its head. */
const COLUMNS: ReadonlyArray<{ readonly label: string; readonly numeric: boolean }> = [
  { label: "Date (UTC)", numeric: false },
  { label: "Run", numeric: false },
  { label: "Signature", numeric: false },
  { label: "Distance (km)", numeric: true },
  { label: "Duration", numeric: true },
  { label: "Power (W)", numeric: true },
  { label: "Heart rate (bpm)", numeric: true },
];

const runRow = <M>(h: Html.H<M>, run: RunSummary) => {
  const bars = signatureBars(run.signature64);
  return h.tr.key(run.id).children(
    h.td.style(cellStyle).children(startText(run.startedAt)),
    h.td.style(cellStyle).children(
      h.a
        .attr("href", AppRoute.RunReview.href({ params: { runId: run.id } }))
        .style(linkStyle)
        .children(run.filename),
    ),
    h.td.style(cellStyle).children(
      RunSignatureView(h, {
        key: run.id,
        props: { pace: bars.pace, heartRate: bars.heartRate, width: 128, height: 32 },
      }),
    ),
    h.td.style(numberCellStyle).children(numberText(kilometres(run.distanceM), 2)),
    h.td.style(numberCellStyle).children(clockText(run.durationSec)),
    h.td.style(numberCellStyle).children(numberText(run.averagePowerW)),
    h.td.style(numberCellStyle).children(numberText(run.averageHeartRateBpm)),
  );
};

/** The runs of the user, newest first, each linked to its review. */
export const RunsPage = Html.component({
  name: "RunsPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Runs")],
    view: (h) =>
      h.section(
        pageHeading(h, "Runs"),
        AsyncResult.match(h.queries.runs, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            value.runs.length === 0
              ? h.p(
                  "No runs. ",
                  h.a
                    .attr("href", AppRoute.Import.href())
                    .style(linkStyle)
                    .children("Import FIT files"),
                )
              : h.table
                  .attr("aria-label", "Runs")
                  .style(tableStyle)
                  .children(
                    h.thead(
                      h.tr(
                        Arr.map(COLUMNS, (column) =>
                          h.th
                            .key(column.label)
                            .attr("scope", "col")
                            .style(
                              column.numeric
                                ? { ...headCellStyle, textAlign: "right" }
                                : headCellStyle,
                            )
                            .children(column.label),
                        ),
                      ),
                    ),
                    h.tbody(Arr.map(value.runs, (run) => runRow(h, run))),
                  ),
        }),
      ),
  })
  .pipe(Component.provide(ListRuns.layer));

import type { RunSummary } from "@leveret/contract/Runs";
import { icon } from "@leveret/ui/components/icons";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  clockText,
  isoText,
  kilometres,
  numberText,
  runTitle,
  shortDayText,
  signatureBars,
  timeText,
} from "../format.ts";
import { ListRuns } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import { familyBadge, loading, pageHeading, readFailure } from "../view.ts";

/** The size of the run signature on a card, in pixels. */
const SIGNATURE = { width: 168, height: 40 };

/** One readout of a run card: the name, the number and the unit. */
const stat = <M>(h: Html.H<M>, label: string, value: string, unit: string) =>
  h.div
    .key(label)
    .class("rr-run-stat")
    .children(h.dt(label), h.dd(value, unit === "" ? null : h.small(unit)));

/**
 * One run as a card in a single row: the title, the family badge and the
 * start on the left, four readouts in the middle, and the run signature on
 * the right. The whole card links to the review.
 */
const runCard = <M>(h: Html.H<M>, run: RunSummary) => {
  const bars = signatureBars(run.signature64);
  const iso = isoText(run.startedAt);
  return h.li
    .key(run.id)
    .class("rr-card", "rr-run-card")
    .attr("data-family", run.family ?? "none")
    .children(
      h.div(
        h.h2
          .class("rr-run-title")
          .children(
            h.a
              .attr("href", AppRoute.RunReview.href({ params: { runId: run.id } }))
              .children(runTitle(run)),
          ),
        h.div
          .class("rr-run-meta")
          .children(
            run.family === undefined ? null : familyBadge(h, run.family),
            h.time
              .attr("datetime", iso ?? undefined)
              .children(`${shortDayText(run.startedAt)} · ${timeText(run.startedAt)} UTC`),
          ),
      ),
      h.dl
        .class("rr-run-stats")
        .children(
          stat(h, "Distance", numberText(kilometres(run.distanceM), 2), "km"),
          stat(h, "Elapsed", clockText(run.durationSec), ""),
          stat(h, "Avg power", numberText(run.averagePowerW), "W"),
          stat(h, "Heart rate", numberText(run.averageHeartRateBpm), "bpm"),
        ),
      h.div.class("rr-run-signature").children(
        RunSignatureView(h, {
          key: run.id,
          props: { pace: bars.pace, heartRate: bars.heartRate, ...SIGNATURE },
        }),
      ),
    );
};

/**
 * The head of the runs page: the title, the number of runs and the import
 * link. Without runs the empty state holds the import link.
 */
const runsHead = <M>(h: Html.H<M>, count: number | null) =>
  h.div.class("rr-page-head").children(
    h.div
      .style({ display: "flex", alignItems: "baseline", gap: "12px" })
      .children(
        pageHeading(h, "Runs"),
        count === null || count === 0
          ? null
          : h.span.class("rr-page-count").children(`${count} ${count === 1 ? "run" : "runs"}`),
      ),
    count === null || count === 0
      ? null
      : h.a
          .class("rr-button", "rr-button-quiet")
          .attr("href", AppRoute.Import.href())
          .children(icon(h, "import", 16), "Import"),
  );

/** The state of the runs page when the user has no run yet. */
const emptyState = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-card", "rr-empty")
    .attr("data-state", "empty")
    .children(
      h.h2("No runs"),
      h.a
        .class("rr-button")
        .attr("href", AppRoute.Import.href())
        .children(icon(h, "import", 18), "Import FIT files"),
    );

/** The runs of the user, newest first, each a card linked to its review. */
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
      h.section.class("rr-page").children(
        runsHead(
          h,
          AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs.length : null,
        ),
        AsyncResult.match(h.queries.runs, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            value.runs.length === 0
              ? emptyState(h)
              : h.ul
                  .class("rr-run-list")
                  .attr("aria-label", "Runs")
                  .children(Arr.map(value.runs, (run) => runCard(h, run))),
        }),
      ),
  })
  .pipe(Component.provide(ListRuns.layer));

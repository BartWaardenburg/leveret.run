import { colorValue, fontStack, spacing, typeScale } from "@leveret/tokens/tokens";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import { MetricStatView } from "@leveret/ui/components/MetricStatView";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import { TimeSeriesChartView } from "@leveret/ui/components/TimeSeriesChartView";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { finite, kilometres, paceSecPerKm, signatureBars, startText } from "../format.ts";
import { GetRun } from "../leveret.ts";
import { loading, metricRowStyle, pageHeading, readFailure } from "../view.ts";

/** The width of the review chart, in pixels. */
const CHART_WIDTH = 880;

/** The power, heart rate and pace lanes of a run, at 1 Hz. */
const reviewLanes = (
  detail: RunDetailDocument,
): ReadonlyArray<{
  readonly kind: "power" | "heartRate" | "pace";
  readonly values: ReadonlyArray<number | null>;
}> => [
  { kind: "power", values: Arr.map(detail.columns.powerW, finite) },
  { kind: "heartRate", values: Arr.map(detail.columns.heartRateBpm, finite) },
  { kind: "pace", values: Arr.map(detail.columns.speedMps, paceSecPerKm) },
];

const review = <M>(h: Html.H<M>, detail: RunDetailDocument) => {
  const run = detail.run;
  const bars = signatureBars(run.signature64);
  return h.article(
    h.header
      .style({
        background: colorValue("sand"),
        borderBottom: `2px solid ${colorValue("olive")}`,
        padding: `${spacing.md}px ${spacing.lg}px`,
        margin: `0 0 ${spacing.lg}px`,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: `${spacing.md}px`,
      })
      .children(
        h.div(
          h.h1
            .style({
              fontFamily: fontStack("serif"),
              fontSize: `${typeScale.xxl}px`,
              fontWeight: "600",
              margin: "0",
            })
            .children(run.filename),
          h.p
            .style({ margin: "0", color: colorValue("muted") })
            .children(`${startText(run.startedAt)} UTC`),
        ),
        RunSignatureView(h, {
          key: "signature",
          props: { pace: bars.pace, heartRate: bars.heartRate },
        }),
      ),
    h.div.style(metricRowStyle).children(
      MetricStatView(h, {
        key: "distance",
        props: { label: "Distance", value: kilometres(run.distanceM), unit: "km", decimals: 2 },
      }),
      MetricStatView(h, {
        key: "duration",
        props: { label: "Duration", value: finite(run.durationSec), unit: "", format: "clock" },
      }),
      MetricStatView(h, {
        key: "power",
        props: { label: "Average power", value: finite(run.averagePowerW), unit: "W" },
      }),
      MetricStatView(h, {
        key: "heartRate",
        props: { label: "Average heart rate", value: finite(run.averageHeartRateBpm), unit: "bpm" },
      }),
      MetricStatView(h, {
        key: "pace",
        props: {
          label: "Average pace",
          value: paceSecPerKm(run.averageSpeedMps),
          unit: "min/km",
          format: "clock",
        },
      }),
      MetricStatView(h, {
        key: "strydCp",
        props: { label: "Stryd CP", value: finite(run.strydCpWatts), unit: "W" },
      }),
    ),
    TimeSeriesChartView(h, {
      key: "chart",
      props: { title: "Samples", lanes: reviewLanes(detail), sampleSeconds: 1, width: CHART_WIDTH },
    }),
  );
};

/** The review of one run: the header, the readouts and the 1 Hz chart lanes. */
export const RunReviewPage = Html.component({
  name: "RunReviewPage",
  props: Schema.Struct({ userId: Schema.String, runId: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    run: {
      query: GetRun,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: ({ queries }) => [
      Head.title(AsyncResult.isSuccess(queries.run) ? queries.run.value.run.filename : "Run"),
    ],
    view: (h) =>
      AsyncResult.match(h.queries.run, {
        onInitial: () => h.section(pageHeading(h, "Run"), loading(h)),
        onFailure: (failure) => {
          const error = AsyncResult.error(failure);
          return h.section(
            pageHeading(h, "Run"),
            Option.exists(error, (value) => value._tag === "@leveret/web/RunMissing")
              ? h.p.attr("role", "alert").children("Run not found.")
              : readFailure(h, error),
          );
        },
        onSuccess: ({ value }) => review(h, value),
      }),
  })
  .pipe(Component.provide(GetRun.layer));

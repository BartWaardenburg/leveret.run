/**
 * The Review section of the homepage. It draws the example run with the
 * views of the run review, so the homepage shows what the product shows.
 */
import { palette } from "@leveret/tokens/tokens";
import { resultPill } from "@leveret/ui/components/EffortView";
import {
  chartLayout,
  chartLegend,
  TimeSeriesChartView,
} from "@leveret/ui/components/TimeSeriesChartView";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { readoutsRow } from "../review/readouts.ts";
import { repRows } from "../review/repTable.ts";
import { CHART_WIDTH } from "../review/reviewStyle.ts";
import { RUN_SAMPLES, RUN_SECONDS, RUN_STEPS, SAMPLE_SECONDS } from "./exampleRun.ts";
import {
  CP_WATTS,
  EARLIER_SESSION,
  NOW_SECONDS,
  READOUTS,
  SESSION,
  TARGET,
} from "./homeFixture.ts";
import { homeStrip, sectionHead, specimen } from "./homeParts.ts";

/** The width of the plot of the chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** A width of the chart as a share of the chart, so both scale together. */
const share = (px: number): string => `${((px / CHART_WIDTH) * 100).toFixed(3)}%`;

/** The place of the crosshair on the chart. */
const NOW_LEFT = share(chartLayout.left + (NOW_SECONDS / RUN_SECONDS) * PLOT_WIDTH);

/** The name of each step in the strip above the chart. */
const stepNames = Arr.map(RUN_STEPS, ({ kind }, index) => {
  switch (kind) {
    case "work":
      return String(Arr.filter(Arr.take(RUN_STEPS, index + 1), (s) => s.kind === "work").length);
    case "recovery":
      return "Easy";
    case "warmUp":
      return "Warm-up 12:00";
    case "coolDown":
      return "Cool-down 8:00";
  }
});

/** The reps of the run beside the reps of the last equal session. */
const repCard = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-card", "rr-rv-compare")
    .children(
      h.div
        .class("rr-rv-compare-head")
        .children(
          h.span.class("rr-card-title").children("Reps vs 8 Dec, same plan"),
          h.span.class("rr-rv-compare-unit").children("Power W"),
        ),
      repRows(h, SESSION, EARLIER_SESSION, "W"),
    );

/** The readout of the crosshair at the moment of the watch in the hero. */
const crosshair = <M>(h: Html.H<M>) => [
  h.i.key("line").class("rr-home-crosshair").style({ left: NOW_LEFT }),
  h.div
    .key("tag")
    .class("rr-readout-tag", "rr-home-readout")
    .style({ left: `calc(${NOW_LEFT} + 10px)` })
    .children(
      h.span("32:35"),
      h.span.class("rr-readout-step").children("Rep 4"),
      h.span("303 W"),
      h.span.class("rr-readout-step").children("174 bpm"),
      h.span.class("rr-readout-step").children("3:20 /km"),
    ),
];

/** The power, the heart rate and the pace of the run below its workout. */
const streams = <M>(h: Html.H<M>) =>
  h.div.class("rr-card", "rr-rv-streams").children(
    h.div.class("rr-rv-card-head").children(
      h.span.class("rr-card-title").children("Streams"),
      chartLegend(h, [
        { name: "Target 285\u2013300 W", color: palette.olive, mark: "band" },
        { name: "Over", color: palette.deepHeather, mark: "line" },
        { name: "Under", color: palette.ochre, mark: "dashed" },
      ]),
    ),
    h.div.class("rr-rv-streams-body").children(
      h.div
        .class("rr-aligned")
        .style({ marginLeft: share(chartLayout.left), width: share(PLOT_WIDTH) })
        .children(
          WorkoutStripView(h, {
            key: "strip-streams",
            props: {
              width: PLOT_WIDTH,
              height: 20,
              variant: "flush",
              steps: Arr.map(RUN_STEPS, (step, index) => ({
                kind: step.kind,
                seconds: step.endSeconds - step.startSeconds,
                label: stepNames[index] ?? "",
              })),
            },
          }),
        ),
      TimeSeriesChartView(h, {
        key: "chart",
        props: {
          title: "Example run",
          width: CHART_WIDTH,
          sampleSeconds: SAMPLE_SECONDS,
          durationSeconds: RUN_SECONDS,
          lanes: [
            { kind: "power", values: Arr.map(RUN_SAMPLES, ({ power }) => power) },
            { kind: "heartRate", values: Arr.map(RUN_SAMPLES, ({ heartRate }) => heartRate) },
            { kind: "pace", values: Arr.map(RUN_SAMPLES, ({ speed }) => 1000 / speed) },
          ],
          boundaries: Arr.map(Arr.drop(RUN_STEPS, 1), ({ startSeconds }) => startSeconds),
          targets: Arr.map(
            Arr.filter(RUN_STEPS, ({ kind }) => kind === "work"),
            ({ startSeconds, endSeconds }) => ({ startSeconds, endSeconds, ...TARGET }),
          ),
        },
      }),
      crosshair(h),
    ),
  );

/** The short review of a narrow page: the strip and the result of the reps. */
const workoutCard = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-card", "rr-home-result")
    .children(
      h.div
        .class("rr-home-result-head")
        .children(
          h.span.class("rr-card-title").children("Workout"),
          resultPill(h, "in", "82%", "in target"),
        ),
      homeStrip(h, "result", "narrow", 318),
      h.p.children(h.span("5 x 4 min @ 285\u2013300 W"), h.span("Reps avg 295 W")),
    );

export const reviewSection = <M>(h: Html.H<M>): View.Content<M> =>
  h.section
    .class("rr-home-review")
    .attr("aria-labelledby", "home-review")
    .children(
      sectionHead(h, {
        id: "home-review",
        eyebrow: "3 of 3, after the run",
        title: "Review",
        text: "The workout lies over the power, the heart rate and the pace. Each rep stands next to the same rep of the last equal session. Leveret never compares with all runs.",
      }),
      specimen(
        h,
        "The review of the run of 15 December: 82% of the work in target, and each of the five reps 3 or 4 watts above the same rep of 8 December.",
        h.div
          .class("rr-review")
          .children(
            workoutCard(h),
            readoutsRow(
              h,
              READOUTS,
              EARLIER_SESSION,
              "km",
              { unit: "W", cpWatts: CP_WATTS },
              repCard(h),
            ),
            streams(h),
          ),
      ),
    );

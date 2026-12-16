import { colorValue, fontStack, spacing, typeScale } from "@leveret/tokens/tokens";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import type { RunDetailDocument, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { MetricStatView } from "@leveret/ui/components/MetricStatView";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import { chartLayout, TimeSeriesChartView } from "@leveret/ui/components/TimeSeriesChartView";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  clockText,
  finite,
  kilometres,
  numberText,
  paceSecPerKm,
  signatureBars,
  signedText,
  startText,
} from "../format.ts";
import { GetRun, ListRuns } from "../leveret.ts";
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

/** The width of the review chart, in pixels. */
const CHART_WIDTH = 880;

/** The width of the plot area of the review chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** The height of the workout strip above the chart, in pixels. */
const STRIP_HEIGHT = 20;

/** The most earlier runs of the same family that the review lists. */
const EARLIER_RUNS = 5;

/** The plain name of each step kind. */
const KIND_NAMES: Readonly<Record<RunStepResult["kind"], string>> = {
  warmUp: "Warm-up",
  work: "Work",
  recovery: "Recovery",
  coolDown: "Cool-down",
};

/** The plain name of each run family (DESIGN.md). */
const FAMILY_NAMES: Readonly<Record<WorkoutFamily, string>> = {
  easy: "Easy",
  reps: "Reps",
  long: "Long",
  steady_hard: "Steady hard",
  test: "Test",
};

/**
 * The seconds that the time axis of the strip and the chart spans: up to the
 * last sample or the end of the last step, whichever is later.
 */
const reviewSeconds = (detail: RunDetailDocument): number => {
  const lastSample = Option.getOrElse(Arr.last(detail.columns.elapsedSec), () => 0);
  const lastStepEnd = Option.match(Arr.last(detail.stepResults ?? []), {
    onNone: () => 0,
    onSome: (step) => step.endedAtSec,
  });
  return Math.max(0, lastSample, lastStepEnd);
};

/**
 * The values of one column at their elapsed second, one entry per second
 * from 0 to the last sample. A second without a sample is `null`, so a gap in
 * the timestamps stays a gap on the time axis.
 */
const atElapsedSeconds = (
  elapsedSec: ReadonlyArray<number>,
  values: ReadonlyArray<number | null>,
): ReadonlyArray<number | null> => {
  const last = Option.getOrElse(Arr.last(elapsedSec), () => -1);
  const length = Number.isInteger(last) && last >= 0 ? last + 1 : 0;
  const out: Array<number | null> = Array.from({ length }, () => null);
  for (const [index, second] of elapsedSec.entries()) {
    if (Number.isInteger(second) && second >= 0 && second < length) {
      out[second] = values[index] ?? null;
    }
  }
  return out;
};

/** The start of each step after the first, where the review draws a line through the lanes. */
const stepBoundaries = (steps: ReadonlyArray<RunStepResult>): ReadonlyArray<number> =>
  Arr.dedupe(Arr.map(Arr.drop(steps, 1), (step) => step.startedAtSec));

/**
 * The workout strip on the time axis of the chart below it. The strip and
 * the chart use the same seconds and the same plot width, so the edge
 * between two blocks is at the x of the step line in the chart. A block runs
 * from the start of its step to the start of the next step, and the last
 * block ends at the end of its step.
 */
const alignedStrip = <M>(h: Html.H<M>, steps: ReadonlyArray<RunStepResult>, seconds: number) => {
  const scale = seconds > 0 ? PLOT_WIDTH / seconds : 0;
  const startSec = Option.match(Arr.head(steps), {
    onNone: () => 0,
    onSome: (step) => step.startedAtSec,
  });
  const blocks = Arr.map(steps, (step, index) => ({
    kind: step.kind,
    seconds: Math.max(
      0,
      Option.match(Arr.get(steps, index + 1), {
        onNone: () => step.endedAtSec,
        onSome: (next) => next.startedAtSec,
      }) - step.startedAtSec,
    ),
  }));
  const stepSeconds = Arr.reduce(blocks, 0, (total, block) => total + block.seconds);
  const offset = Math.min(PLOT_WIDTH, Math.max(0, startSec * scale));
  const width = Math.max(1, Math.min(PLOT_WIDTH - offset, stepSeconds * scale));
  return h.div
    .attr("data-strip-offset", String(chartLayout.left + offset))
    .style({ margin: `0 0 ${chartLayout.laneGap / 2}px ${chartLayout.left + offset}px` })
    .children(
      WorkoutStripView(h, {
        key: "strip",
        props: { steps: blocks, width, height: STRIP_HEIGHT },
      }),
    );
};

/** The planned target of a step, as `250-280`, or `-` for a step without a power target. */
const targetText = (step: RunStepResult): string =>
  step.plannedMinPowerW === null || step.plannedMaxPowerW === null
    ? numberText(null)
    : `${numberText(step.plannedMinPowerW)}-${numberText(step.plannedMaxPowerW)}`;

/** The planned extent of a step: a duration, a distance in km, or `Open`. */
const plannedText = (step: RunStepResult): string => {
  if (step.plannedDurationSec !== null) {
    return clockText(step.plannedDurationSec);
  }
  if (step.plannedDistanceM !== null) {
    return `${numberText(kilometres(step.plannedDistanceM), 2)} km`;
  }
  return "Open";
};

const headCell = <M>(h: Html.H<M>, label: string, numeric: boolean) =>
  h.th
    .attr("scope", "col")
    .style(numeric ? { ...headCellStyle, textAlign: "right" } : headCellStyle)
    .children(label);

/** The column heads of the steps table. The unit of a number is in its head. */
const STEP_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Step", false],
  ["Kind", false],
  ["Target (W)", true],
  ["Power (W)", true],
  ["Heart rate (bpm)", true],
  ["Planned", true],
  ["Duration", true],
  ["Distance (km)", true],
];

/** The planned versus actual numbers of each step. */
const stepsTable = <M>(h: Html.H<M>, steps: ReadonlyArray<RunStepResult>) =>
  h.section(
    sectionHeading(h, "Planned vs actual"),
    h.table
      .attr("aria-label", "Planned vs actual")
      .style(tableStyle)
      .children(
        h.thead(h.tr(Arr.map(STEP_COLUMNS, ([label, numeric]) => headCell(h, label, numeric)))),
        h.tbody(
          Arr.map(steps, (step) =>
            h.tr
              .key(String(step.stepIndex))
              .attr("data-kind", step.kind)
              .children(
                h.td.style(cellStyle).children(step.name),
                h.td.style(cellStyle).children(KIND_NAMES[step.kind]),
                h.td.style(numberCellStyle).children(targetText(step)),
                h.td.style(numberCellStyle).children(numberText(step.averagePowerW)),
                h.td.style(numberCellStyle).children(numberText(step.averageHeartRateBpm)),
                h.td.style(numberCellStyle).children(plannedText(step)),
                h.td.style(numberCellStyle).children(clockText(step.actualDurationSec)),
                h.td
                  .style(numberCellStyle)
                  .children(numberText(kilometres(step.actualDistanceM), 2)),
              ),
          ),
        ),
      ),
  );

/**
 * The earlier runs of the family of `run`, newest first. A run without a
 * family has no comparable runs (DESIGN.md: compare like with like).
 */
export const earlierRunsOfFamily = (
  run: RunSummary,
  runs: ReadonlyArray<RunSummary>,
  limit: number = EARLIER_RUNS,
): ReadonlyArray<RunSummary> => {
  const family = run.family;
  if (family === undefined) {
    return [];
  }
  const earlier = Arr.filter(
    runs,
    (other) => other.id !== run.id && other.family === family && other.startedAt < run.startedAt,
  );
  return Arr.take(
    Arr.sort(earlier, (a: RunSummary, b: RunSummary) =>
      a.startedAt === b.startedAt ? 0 : a.startedAt > b.startedAt ? -1 : 1,
    ),
    limit,
  );
};

/** The column heads of the earlier runs table. */
const EARLIER_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Date (UTC)", false],
  ["Run", false],
  ["Distance (km)", true],
  ["Duration", true],
  ["Power (W)", true],
  ["Power delta (W)", true],
];

/** The earlier runs of the same family, with the power of this run minus theirs. */
const earlierRunsSection = <M>(h: Html.H<M>, run: RunSummary, earlier: ReadonlyArray<RunSummary>) =>
  earlier.length === 0 || run.family === undefined
    ? null
    : h.section(
        sectionHeading(h, "Earlier runs of this kind"),
        h.p
          .style({ margin: `0 0 ${spacing.sm}px`, color: colorValue("muted") })
          .children(FAMILY_NAMES[run.family]),
        h.table
          .attr("aria-label", "Earlier runs of this kind")
          .style(tableStyle)
          .children(
            h.thead(
              h.tr(Arr.map(EARLIER_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
            ),
            h.tbody(
              Arr.map(earlier, (other) =>
                h.tr.key(other.id).children(
                  h.td.style(cellStyle).children(startText(other.startedAt)),
                  h.td.style(cellStyle).children(
                    h.a
                      .attr("href", AppRoute.RunReview.href({ params: { runId: other.id } }))
                      .style(linkStyle)
                      .children(other.filename),
                  ),
                  h.td.style(numberCellStyle).children(numberText(kilometres(other.distanceM), 2)),
                  h.td.style(numberCellStyle).children(clockText(other.durationSec)),
                  h.td.style(numberCellStyle).children(numberText(other.averagePowerW)),
                  h.td
                    .style(numberCellStyle)
                    .children(
                      signedText(
                        run.averagePowerW === null || other.averagePowerW === null
                          ? null
                          : run.averagePowerW - other.averagePowerW,
                      ),
                    ),
                ),
              ),
            ),
          ),
      );

/** The power, heart rate and pace lanes of a run, one value per elapsed second. */
const reviewLanes = (
  detail: RunDetailDocument,
): ReadonlyArray<{
  readonly kind: "power" | "heartRate" | "pace";
  readonly values: ReadonlyArray<number | null>;
}> => {
  const elapsed = detail.columns.elapsedSec;
  return [
    { kind: "power", values: atElapsedSeconds(elapsed, Arr.map(detail.columns.powerW, finite)) },
    {
      kind: "heartRate",
      values: atElapsedSeconds(elapsed, Arr.map(detail.columns.heartRateBpm, finite)),
    },
    {
      kind: "pace",
      values: atElapsedSeconds(elapsed, Arr.map(detail.columns.speedMps, paceSecPerKm)),
    },
  ];
};

const review = <M>(h: Html.H<M>, detail: RunDetailDocument, earlier: ReadonlyArray<RunSummary>) => {
  const run = detail.run;
  const bars = signatureBars(run.signature64);
  const steps = detail.stepResults ?? [];
  const seconds = reviewSeconds(detail);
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
    steps.length === 0 ? null : alignedStrip(h, steps, seconds),
    TimeSeriesChartView(h, {
      key: "chart",
      props: {
        title: "Samples",
        lanes: reviewLanes(detail),
        sampleSeconds: 1,
        durationSeconds: seconds,
        width: CHART_WIDTH,
        ...(steps.length === 0 ? {} : { boundaries: stepBoundaries(steps) }),
      },
    }),
    steps.length === 0 ? null : stepsTable(h, steps),
    earlierRunsSection(h, run, earlier),
  );
};

/**
 * The review of one run: the header, the readouts, the workout strip above
 * the 1 Hz chart lanes, the planned versus actual steps, and the earlier
 * runs of the same family.
 */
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
    runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) },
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
        onSuccess: ({ value }) =>
          review(
            h,
            value,
            AsyncResult.isSuccess(h.queries.runs)
              ? earlierRunsOfFamily(value.run, h.queries.runs.value.runs)
              : [],
          ),
      }),
  })
  .pipe(Component.provide(Layer.mergeAll(GetRun.layer, ListRuns.layer)));

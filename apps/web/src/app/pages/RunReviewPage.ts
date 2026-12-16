import type { RunDetailDocument, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { colorValue, palette, stepKindColors } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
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
  dayText,
  finite,
  isoText,
  kilometres,
  numberText,
  paceSecPerKm,
  shortDayText,
  signatureBars,
  signedText,
  timeText,
} from "../format.ts";
import { GetRun, ListRuns } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  familyBadge,
  familyFieldBackground,
  headCell,
  loading,
  numberCell,
  pageHeading,
  readFailure,
  sectionHeading,
} from "../view.ts";

/** The width of the review chart, in pixels. CSS scales it to the column. */
const CHART_WIDTH = 880;

/** The width of the plot area of the review chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** The height of the workout strip above the chart, in pixels. */
const STRIP_HEIGHT = 44;

/** The most earlier runs of the same family that the review lists. */
const EARLIER_RUNS = 5;

/** The size of the range bar in the steps table, in pixels. */
const RANGE_BAR = { width: 150, height: 16, dot: 5 };

/** The plain name of each step kind. */
const KIND_NAMES: Readonly<Record<RunStepResult["kind"], string>> = {
  warmUp: "Warm-up",
  work: "Work",
  recovery: "Recovery",
  coolDown: "Cool-down",
};

/** A share of the chart width as a CSS percentage. */
const percent = (pixels: number): string => `${(pixels / CHART_WIDTH) * 100}%`;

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

/**
 * The workout strip on the time axis of the chart below it. The strip and
 * the chart use the same seconds and the same plot width, so the edge
 * between two blocks is at the x of the step line in the chart. Both scale
 * with the column by the same share. A block runs from the start of its step
 * to the start of the next step, and the last block ends at the end of its
 * step. A wide block shows the name of its step and its average power.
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
    label: step.name,
    ...(finite(step.averagePowerW) === null
      ? {}
      : { detail: `${numberText(step.averagePowerW)} W` }),
  }));
  const stepSeconds = Arr.reduce(blocks, 0, (total, block) => total + block.seconds);
  const offset = Math.min(PLOT_WIDTH, Math.max(0, startSec * scale));
  const width = Math.max(1, Math.min(PLOT_WIDTH - offset, stepSeconds * scale));
  return h.div
    .class("rr-aligned")
    .attr("data-strip-offset", String(chartLayout.left + offset))
    .style({
      marginLeft: percent(chartLayout.left + offset),
      width: percent(width),
      marginBottom: "10px",
    })
    .children(
      WorkoutStripView(h, {
        key: "strip",
        props: { steps: blocks, width, height: STRIP_HEIGHT },
      }),
    );
};

/** Validated planned power target range for a step, or `null` when absent or inverted. */
const validTargetRange = (
  step: RunStepResult,
): { readonly min: number; readonly max: number } | null => {
  const min = finite(step.plannedMinPowerW);
  const max = finite(step.plannedMaxPowerW);
  return min !== null && max !== null && min <= max ? { min, max } : null;
};

/** The planned power target of each step that has one, on the time axis of the chart. */
const stepTargets = (
  steps: ReadonlyArray<RunStepResult>,
): ReadonlyArray<{
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly min: number;
  readonly max: number;
}> =>
  Arr.flatMap(steps, (step) => {
    const range = validTargetRange(step);
    return range === null
      ? []
      : [{ startSeconds: step.startedAtSec, endSeconds: step.endedAtSec, ...range }];
  });

/** One entry of the chart legend: a small mark and its name. */
const legendItem = <M>(h: Html.H<M>, name: string, mark: "band" | "line" | "over" | "under") =>
  h.span.key(name).children(
    h.svg
      .attrs({ viewBox: "0 0 18 10", width: "18", height: "10", "aria-hidden": "true" })
      .children(
        mark === "band"
          ? h.rect.attrs({
              x: "0",
              y: "0",
              width: "18",
              height: "10",
              fill: palette.olive,
              "fill-opacity": "0.24",
            })
          : h.line.attrs({
              x1: "0",
              y1: "5",
              x2: "18",
              y2: "5",
              stroke:
                mark === "line"
                  ? palette.deepOlive
                  : mark === "over"
                    ? palette.deepHeather
                    : palette.ochre,
              "stroke-width": "2",
              "stroke-dasharray": mark === "under" ? "3 2" : undefined,
            }),
      ),
    name,
  );

/** The legend of the target overlay: the band, the measured line, and over and under. */
const targetLegend = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-legend")
    .attr("aria-label", "Legend")
    .attr("role", "group")
    .children(
      legendItem(h, "Target", "band"),
      legendItem(h, "In range", "line"),
      legendItem(h, "Over", "over"),
      legendItem(h, "Under", "under"),
    );

/** The planned target of a step, as `250-280`, or `-` for a step without a valid power target. */
const targetText = (step: RunStepResult): string => {
  const range = validTargetRange(step);
  return range === null ? numberText(null) : `${numberText(range.min)}-${numberText(range.max)}`;
};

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

/** Where the average power of a step is against its target. */
type TargetSide = "in" | "over" | "under" | "none";

const targetSide = (step: RunStepResult): TargetSide => {
  const done = finite(step.averagePowerW);
  const range = validTargetRange(step);
  if (done === null || range === null) {
    return "none";
  }
  if (done > range.max) {
    return "over";
  }
  return done < range.min ? "under" : "in";
};

/**
 * The average power of a step minus the middle of its target, or `null` for
 * a step without a valid target or without power.
 */
const powerGap = (step: RunStepResult): number | null => {
  const done = finite(step.averagePowerW);
  const range = validTargetRange(step);
  return done === null || range === null ? null : Math.round(done - (range.min + range.max) / 2);
};

/** The power range that the range bars of the steps table share, or `null` without power. */
const rangeDomain = (
  steps: ReadonlyArray<RunStepResult>,
): { readonly min: number; readonly max: number } | null => {
  const values = Arr.flatMap(steps, (step) => {
    const range = validTargetRange(step);
    return Arr.filter(
      [range?.min ?? null, range?.max ?? null, step.averagePowerW],
      (value): value is number => finite(value) !== null,
    );
  });
  if (values.length === 0) {
    return null;
  }
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max(10, (high - low) * 0.08);
  return { min: low - pad, max: high + pad };
};

/** The colour of the average power dot of each side of the target. */
const SIDE_COLORS: Readonly<Record<TargetSide, string>> = {
  in: palette.deepOlive,
  over: palette.deepHeather,
  under: palette.ochre,
  none: palette.muted,
};

/** The target band and the average power of one step on the shared power range. */
const rangeBar = <M>(
  h: Html.H<M>,
  step: RunStepResult,
  domain: { readonly min: number; readonly max: number },
) => {
  const inset = RANGE_BAR.dot + 1;
  const span = RANGE_BAR.width - 2 * inset;
  const x = (watts: number): string =>
    String(
      Math.round((inset + ((watts - domain.min) / (domain.max - domain.min)) * span) * 100) / 100,
    );
  const range = validTargetRange(step);
  const done = finite(step.averagePowerW);
  const middle = String(RANGE_BAR.height / 2);
  return h.svg
    .attrs({
      viewBox: `0 0 ${RANGE_BAR.width} ${RANGE_BAR.height}`,
      width: String(RANGE_BAR.width),
      height: String(RANGE_BAR.height),
      "aria-hidden": "true",
      "data-side": targetSide(step),
    })
    .children(
      h.line.attrs({
        x1: String(inset),
        y1: middle,
        x2: String(RANGE_BAR.width - inset),
        y2: middle,
        stroke: palette.line,
        "stroke-width": "1",
      }),
      range === null
        ? null
        : h.rect.attrs({
            x: x(range.min),
            y: "3",
            width: String(Math.max(2, Number(x(range.max)) - Number(x(range.min)))),
            height: String(RANGE_BAR.height - 6),
            rx: "2",
            fill: palette.olive,
            "fill-opacity": "0.3",
          }),
      done === null
        ? null
        : h.circle.attrs({
            cx: x(done),
            cy: middle,
            r: String(RANGE_BAR.dot),
            fill: SIDE_COLORS[targetSide(step)],
          }),
    );
};

/** The column heads of the steps table. The unit of a number is in its head. */
const STEP_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Step", false],
  ["Plan", true],
  ["Time", true],
  ["Target · W", true],
  ["Power · W", false],
  ["Done · W", true],
  ["Gap · W", true],
  ["bpm", true],
  ["Distance · km", true],
];

/** The planned versus actual numbers of each step, with a range bar of the power. */
const stepsTable = <M>(h: Html.H<M>, steps: ReadonlyArray<RunStepResult>) => {
  const domain = rangeDomain(steps);
  return h.section.class("rr-section").children(
    h.div.class("rr-section-head").children(sectionHeading(h, "Steps")),
    h.div.class("rr-table-wrap").children(
      h.table
        .class("rr-table")
        .attr("aria-label", "Steps")
        .children(
          h.thead(h.tr(Arr.map(STEP_COLUMNS, ([label, numeric]) => headCell(h, label, numeric)))),
          h.tbody(
            Arr.map(steps, (step) => {
              const side = targetSide(step);
              return h.tr
                .key(String(step.stepIndex))
                .attr("data-kind", step.kind)
                .children(
                  h.td.children(
                    h.span.class("rr-step-name").children(
                      h.span
                        .class("rr-swatch")
                        .attrs({ title: KIND_NAMES[step.kind], "aria-hidden": "true" })
                        .style({ background: colorValue(stepKindColors[step.kind]) }),
                      step.name,
                    ),
                  ),
                  numberCell(h, plannedText(step)),
                  numberCell(h, clockText(step.actualDurationSec)),
                  numberCell(h, targetText(step)),
                  h.td.children(domain === null ? null : rangeBar(h, step, domain)),
                  numberCell(h, numberText(step.averagePowerW), true),
                  h.td
                    .class("rr-num")
                    .style(
                      side === "over" || side === "under"
                        ? { color: colorValue("deepHeather"), fontWeight: "600" }
                        : {},
                    )
                    .children(signedText(powerGap(step))),
                  numberCell(h, numberText(step.averageHeartRateBpm)),
                  numberCell(h, numberText(kilometres(step.actualDistanceM), 2)),
                );
            }),
          ),
        ),
    ),
  );
};

/** The column heads of the earlier runs table. */
const EARLIER_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Date", false],
  ["Run", false],
  ["Distance · km", true],
  ["Elapsed", true],
  ["Power · W", true],
  ["Change · W", true],
];

/** The earlier runs of the same family, with the power of this run minus theirs. */
const earlierRunsSection = <M>(h: Html.H<M>, run: RunSummary, earlier: ReadonlyArray<RunSummary>) =>
  earlier.length === 0 || run.family === undefined
    ? null
    : h.section.class("rr-section").children(
        h.div
          .class("rr-section-head")
          .children(sectionHeading(h, "Earlier runs of this kind"), familyBadge(h, run.family)),
        h.div.class("rr-table-wrap").children(
          h.table
            .class("rr-table")
            .attr("aria-label", "Earlier runs of this kind")
            .children(
              h.thead(
                h.tr(Arr.map(EARLIER_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
              ),
              h.tbody(
                Arr.map(earlier, (other) =>
                  h.tr.key(other.id).children(
                    h.td.class("rr-muted").children(shortDayText(other.startedAt)),
                    h.td.children(
                      h.a
                        .attr("href", AppRoute.RunReview.href({ params: { runId: other.id } }))
                        .style({ fontWeight: "600" })
                        .children(other.filename),
                    ),
                    numberCell(h, numberText(kilometres(other.distanceM), 2)),
                    numberCell(h, clockText(other.durationSec)),
                    numberCell(h, numberText(other.averagePowerW)),
                    numberCell(
                      h,
                      signedText(
                        run.averagePowerW === null || other.averagePowerW === null
                          ? null
                          : run.averagePowerW - other.averagePowerW,
                      ),
                      true,
                    ),
                  ),
                ),
              ),
            ),
        ),
      );

/**
 * The share of the time in target over the steps that have a target, weighted
 * by the time of each step, in percent. `null` when no step has a share.
 */
const inTargetShare = (steps: ReadonlyArray<RunStepResult>): number | null => {
  const measured = Arr.filter(
    steps,
    (step) => finite(step.inTargetPct) !== null && step.actualDurationSec > 0,
  );
  const seconds = Arr.reduce(measured, 0, (total, step) => total + step.actualDurationSec);
  return seconds === 0
    ? null
    : Arr.reduce(
        measured,
        0,
        (total, step) => total + (step.inTargetPct ?? 0) * step.actualDurationSec,
      ) / seconds;
};

/** The five readouts of the header field: the fifth is the time in target or the pace. */
const headerReadouts = <M>(h: Html.H<M>, run: RunSummary, steps: ReadonlyArray<RunStepResult>) => {
  const share = inTargetShare(steps);
  return h.div.class("rr-kpis").children(
    MetricStatView(h, {
      key: "distance",
      props: {
        label: "Distance",
        value: kilometres(run.distanceM),
        unit: "km",
        decimals: 2,
        icon: "distance",
        size: "lg",
      },
    }),
    MetricStatView(h, {
      key: "elapsed",
      props: {
        label: "Elapsed",
        value: finite(run.durationSec),
        unit: "",
        format: "clock",
        icon: "time",
        size: "lg",
      },
    }),
    MetricStatView(h, {
      key: "power",
      props: {
        label: "Avg power",
        value: finite(run.averagePowerW),
        unit: "W",
        icon: "power",
        size: "lg",
      },
    }),
    MetricStatView(h, {
      key: "heartRate",
      props: {
        label: "Heart rate",
        value: finite(run.averageHeartRateBpm),
        unit: "bpm",
        icon: "heartRate",
        size: "lg",
      },
    }),
    share === null
      ? MetricStatView(h, {
          key: "pace",
          props: {
            label: "Pace",
            value: paceSecPerKm(run.averageSpeedMps),
            unit: "/km",
            format: "clock",
            icon: "pace",
            size: "lg",
          },
        })
      : MetricStatView(h, {
          key: "inTarget",
          props: { label: "In target", value: share, unit: "%", icon: "target", size: "lg" },
        }),
  );
};

/**
 * The workout section: the strip above the chart lanes with the target
 * bands, or the chart alone for a run without steps.
 */
const chartSection = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
) => {
  const seconds = reviewSeconds(detail);
  const targets = stepTargets(steps);
  const boundaries = steps.length === 0 ? {} : { boundaries: stepBoundaries(steps) };
  return h.section.class("rr-section").children(
    h.div
      .class("rr-section-head")
      .children(
        sectionHeading(h, steps.length === 0 ? "Samples" : "Workout"),
        targets.length === 0 ? null : targetLegend(h),
      ),
    h.div.class("rr-chart-scroll").children(
      h.div.style({ minWidth: "640px" }).children(
        steps.length === 0 ? null : alignedStrip(h, steps, seconds),
        TimeSeriesChartView(h, {
          key: "chart",
          props: {
            title: "Samples",
            lanes: reviewLanes(detail),
            sampleSeconds: 1,
            durationSeconds: seconds,
            width: CHART_WIDTH,
            ...boundaries,
            ...(targets.length === 0 ? {} : { targets }),
          },
        }),
      ),
    ),
  );
};

const review = <M>(h: Html.H<M>, detail: RunDetailDocument, earlier: ReadonlyArray<RunSummary>) => {
  const run = detail.run;
  const bars = signatureBars(run.signature64);
  const steps = detail.stepResults ?? [];
  const iso = isoText(run.startedAt);
  return h.article(
    h.header
      .class("rr-review-field")
      .attr("data-family", run.family ?? "none")
      .style({ background: familyFieldBackground(run.family) })
      .children(
        h.div.class("rr-review-top").children(
          h.time
            .class("rr-review-date")
            .attr("datetime", iso ?? undefined)
            .children(
              icon(h, "calendar", 16),
              `${dayText(run.startedAt)} · ${timeText(run.startedAt)} UTC`,
            ),
          run.family === undefined ? null : familyBadge(h, run.family),
        ),
        h.div.class("rr-review-title").children(
          h.h1(run.filename),
          RunSignatureView(h, {
            key: "signature",
            props: { pace: bars.pace, heartRate: bars.heartRate, width: 256, height: 64 },
          }),
        ),
        headerReadouts(h, run, steps),
      ),
    h.div
      .class("rr-review-body")
      .children(
        chartSection(h, detail, steps),
        steps.length === 0 ? null : stepsTable(h, steps),
        earlierRunsSection(h, run, earlier),
      ),
  );
};

/**
 * The review of one run: the tinted header field with the readouts, the
 * workout strip above the 1 Hz chart lanes with the target bands, the steps
 * with their range bars, and the earlier runs of the same family.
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
        onInitial: () => h.section.class("rr-page").children(pageHeading(h, "Run"), loading(h)),
        onFailure: (failure) => {
          const error = AsyncResult.error(failure);
          return h.section
            .class("rr-page")
            .children(
              pageHeading(h, "Run"),
              Option.exists(error, (value) => value._tag === "@leveret/web/RunMissing")
                ? h.p.attr("role", "alert").class("rr-alert").children("Run not found.")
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

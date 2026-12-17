import type { RunDetailDocument, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { colorValue, palette, seriesColors, stepKindColors } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { MetricStatView } from "@leveret/ui/components/MetricStatView";
import { elevationChart, ROUTE_TONE_COLORS, routeMap } from "@leveret/ui/components/RouteMapView";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import {
  type ChartEvents,
  chartLayout,
  seriesOpacities,
  TimeSeriesChartView,
} from "@leveret/ui/components/TimeSeriesChartView";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import {
  elevationProfile,
  type RouteFrame,
  routeGeometry,
  routePart,
  type RouteTone,
} from "@leveret/ui/geometry/route";
import { computeAerobicDecoupling } from "@leveret/models/Load";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import {
  clockText,
  dayText,
  finite,
  isoText,
  kilometres,
  numberText,
  paceSecPerKm,
  runTitle,
  shortDayText,
  signatureBars,
  signedText,
  structureText,
  timeText,
} from "../format.ts";
import { gpxFilename, gpxFromRun, hasGpsTrack } from "../gpx.ts";
import {
  GetRun,
  LeveretClient,
  ListRuns,
  RunsTag,
  ShoesTag,
  userQueryArgs,
  writeFailureText,
} from "../leveret.ts";
import {
  clampRange,
  MIN_RANGE_SEC,
  type RangeSummary,
  rangeSummary,
  type TimeRange,
} from "../rangeInspector.ts";
import { AppRoute } from "../routes.ts";
import { RunControls } from "./RunControls.ts";
import {
  canTrim,
  rangeControls,
  ReviewMessage,
  selectionStrip,
  TrimState,
} from "./review/RangeInspector.ts";
import { SaveStretchSheet } from "./review/SaveStretchSheet.ts";
import {
  cardHeading,
  familyBadge,
  familyFieldBackground,
  headCell,
  loading,
  numberCell,
  pageHeading,
  readFailure,
} from "../view.ts";

/** The width of the review chart, in pixels. CSS scales it to the column. */
const CHART_WIDTH = 880;

/** The width of the plot area of the review chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** The height of the workout strip above the chart, in pixels. */
const STRIP_HEIGHT = 36;

/** The most earlier runs of the same family that the review lists. */
const EARLIER_RUNS = 5;

/** The size of the range bar in the steps table, in pixels. */
const RANGE_BAR = { width: 150, height: 14, dot: 3.5 };

/** The plain name of each step kind. */
const KIND_NAMES: Readonly<Record<RunStepResult["kind"], string>> = {
  warmUp: "Warm-up",
  work: "Work",
  recovery: "Recovery",
  coolDown: "Cool-down",
};

/** A share of the chart width as a CSS percentage. */
const percent = (pixels: number): string => `${(pixels / CHART_WIDTH) * 100}%`;

/** Share of finite power samples in `[from, to]` that fall inside `range`, in percent. */
const clippedInTargetPct = (
  powerW: ReadonlyArray<number | null>,
  from: number,
  to: number,
  range: { readonly min: number; readonly max: number } | null,
): number | null => {
  if (range === null || from > to) {
    return null;
  }
  let valid = 0;
  let inside = 0;
  for (let index = from; index <= to; index += 1) {
    const watts = finite(powerW[index] ?? null);
    if (watts !== null) {
      valid += 1;
      if (watts >= range.min && watts <= range.max) {
        inside += 1;
      }
    }
  }
  return valid === 0 ? null : Math.round((inside / valid) * 100);
};

/** Recomputes metrics for a step that was cut to `[startSec, endSec]` on the trimmed timeline. */
const clippedStepMetrics = (
  detail: RunDetailDocument,
  step: RunStepResult,
  startSec: number,
  endSec: number,
): RunStepResult => {
  const durationSec = Math.max(0, endSec - startSec);
  const plannedDurationSec =
    step.plannedDurationSec === null ? null : Math.min(step.plannedDurationSec, durationSec);
  const base: RunStepResult = {
    ...step,
    startedAtSec: startSec,
    endedAtSec: endSec,
    actualDurationSec: durationSec,
    plannedDurationSec,
    actualDistanceM: 0,
    averagePowerW: null,
    averageHeartRateBpm: null,
    averageSpeedMps: null,
    inTargetPct: null,
  };
  const summary = durationSec >= MIN_RANGE_SEC ? rangeSummary(detail, { startSec, endSec }) : null;
  if (summary === null) {
    return base;
  }
  const distanceM = summary.distanceM ?? 0;
  return {
    ...base,
    actualDistanceM: distanceM,
    averagePowerW: summary.averagePowerW,
    averageHeartRateBpm: summary.averageHeartRateBpm,
    averageSpeedMps: distanceM > 0 && durationSec > 0 ? distanceM / durationSec : null,
    inTargetPct: clippedInTargetPct(
      detail.columns.powerW,
      summary.from,
      summary.to,
      validTargetRange(step),
    ),
  };
};

/** Clips one step to `trim` and recomputes its metrics from the trimmed columns when cut. */
const clippedStep = (
  detail: RunDetailDocument,
  step: RunStepResult,
  trim: { readonly startSec: number; readonly endSec: number },
): RunStepResult => {
  const startSec = Math.max(step.startedAtSec, trim.startSec) - trim.startSec;
  const endSec = Math.min(step.endedAtSec, trim.endSec) - trim.startSec;
  const wasCut = step.startedAtSec < trim.startSec || step.endedAtSec > trim.endSec;
  return wasCut
    ? clippedStepMetrics(detail, step, startSec, endSec)
    : { ...step, startedAtSec: startSec, endedAtSec: endSec };
};

/**
 * The steps of a run on the time axis of its columns. The API keeps the
 * steps on the original timeline, but the columns of a trimmed run start at
 * the trim start. Each step that overlaps the trim range is cut to the range
 * and moved back by the trim start, with clipped step metrics recomputed from
 * the trimmed columns so the structure summary, KPIs, and step totals agree.
 */
export const reviewSteps = (detail: RunDetailDocument): ReadonlyArray<RunStepResult> => {
  const steps = detail.stepResults ?? [];
  const trim = detail.trim;
  if (trim === null || trim === undefined) {
    return steps;
  }
  return Arr.flatMap(steps, (step) =>
    step.endedAtSec <= trim.startSec || step.startedAtSec >= trim.endSec
      ? []
      : [clippedStep(detail, step, trim)],
  );
};

/**
 * The seconds that the time axis of the strip and the chart spans: up to the
 * last sample or the end of the last step, whichever is later. For a trimmed
 * run, both end at the end of the trim range.
 */
const reviewSeconds = (detail: RunDetailDocument): number => {
  const lastSample = Option.getOrElse(Arr.last(detail.columns.elapsedSec), () => 0);
  const lastStepEnd = Option.match(Arr.last(reviewSteps(detail)), {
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
      marginBottom: "8px",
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

/**
 * The legend of the workout chart: the target band, the power with its over
 * and under lines, and the heart rate and pace lines.
 */
const workoutLegend = (
  target: { readonly min: number; readonly max: number } | null,
): ReadonlyArray<{
  readonly name: string;
  readonly color: string;
  readonly mark: "band" | "line" | "dashed";
  readonly opacity?: string;
}> => [
  {
    name:
      target === null ? "Target" : `Target ${numberText(target.min)}-${numberText(target.max)} W`,
    color: palette.olive,
    mark: "band",
  },
  { name: "Power", color: palette[seriesColors.power], mark: "line" },
  { name: "Over", color: palette.deepHeather, mark: "line" },
  { name: "Under", color: palette.ochre, mark: "dashed" },
  {
    name: "Heart rate",
    color: palette[seriesColors.heartRate],
    mark: "line",
    opacity: seriesOpacities.heartRate,
  },
  { name: "Pace", color: palette[seriesColors.pace], mark: "line" },
];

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

/**
 * The text colour of the power gap of a step off its target: deep heather
 * over it, and ochre darkened with ink under it, so the text reads at WCAG
 * AA contrast on white.
 */
const GAP_COLORS: Readonly<Record<"over" | "under", string>> = {
  over: colorValue("deepHeather"),
  under: `color-mix(in srgb, ${colorValue("ochre")} 72%, ${colorValue("ink")})`,
};

/** The track of a range bar: a warm light grey. */
const RANGE_TRACK = "#EFEAE0";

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
        stroke: RANGE_TRACK,
        "stroke-width": "3",
        "stroke-linecap": "round",
      }),
      range === null
        ? null
        : h.rect.attrs({
            x: x(range.min),
            y: "2",
            width: String(Math.max(2, Number(x(range.max)) - Number(x(range.min)))),
            height: String(RANGE_BAR.height - 4),
            rx: "2",
            fill: palette.olive,
            "fill-opacity": "0.18",
          }),
      done === null
        ? null
        : h.circle.attrs({
            cx: x(done),
            cy: middle,
            r: String(RANGE_BAR.dot),
            fill: palette.surface,
            stroke: SIDE_COLORS[targetSide(step)],
            "stroke-width": "2",
          }),
    );
};

/** The column heads of the steps table. The unit of a number is in its head. */
const STEP_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Step", false],
  ["Plan", true],
  ["Time", true],
  ["km", true],
  ["Pace /km", true],
  ["Power W", true],
  ["Target W", true],
  ["Lane", false],
  ["In %", true],
  ["Gap W", true],
  ["HR bpm", true],
];

/** The time-weighted mean of one value over `steps`, or `null` when no step has it. */
const weightedMean = (
  steps: ReadonlyArray<RunStepResult>,
  pick: (step: RunStepResult) => number | null,
): number | null => {
  const items = Arr.flatMap(steps, (step) => {
    const value = finite(pick(step));
    return value !== null && step.actualDurationSec > 0
      ? [{ value, seconds: step.actualDurationSec }]
      : [];
  });
  const seconds = Arr.reduce(items, 0, (total, item) => total + item.seconds);
  return seconds === 0
    ? null
    : Arr.reduce(items, 0, (total, item) => total + item.value * item.seconds) / seconds;
};

/** The pace of a time over a distance in seconds per km, or `null` without a distance. */
const paceOf = (seconds: number, metres: number): number | null =>
  metres > 0 && seconds > 0 ? seconds / (metres / 1000) : null;

/** The total row of the work steps: their time, distance, pace, power, time in target and heart rate. */
const workTotalRow = <M>(h: Html.H<M>, steps: ReadonlyArray<RunStepResult>) => {
  const work = Arr.filter(steps, (step) => step.kind === "work");
  if (work.length === 0) {
    return null;
  }
  const seconds = Arr.reduce(work, 0, (total, step) => total + step.actualDurationSec);
  const metres = Arr.reduce(work, 0, (total, step) => total + (finite(step.actualDistanceM) ?? 0));
  const share = inTargetShare(work);
  return h.tfoot(
    h.tr.attr("data-total", "work").children(
      h.td(
        `Work total`,
        h.span
          .class("rr-muted")
          .style({ fontWeight: "400" })
          .children(` ${work.length} ${work.length === 1 ? "rep" : "reps"}`),
      ),
      numberCell(h, ""),
      numberCell(h, clockText(seconds)),
      numberCell(h, numberText(kilometres(metres), 2)),
      numberCell(h, clockText(paceOf(seconds, metres))),
      numberCell(h, numberText(weightedMean(work, (step) => step.averagePowerW)), true),
      numberCell(h, ""),
      h.td(),
      numberCell(h, share === null ? numberText(null) : numberText(share)),
      numberCell(h, ""),
      numberCell(h, numberText(weightedMean(work, (step) => step.averageHeartRateBpm))),
    ),
  );
};

/**
 * The planned versus actual numbers of each step, with the target lane of
 * the power: the target band and the average power of the step on one
 * shared power range, and a total row of the work steps.
 */
const stepsTable = <M>(h: Html.H<M>, steps: ReadonlyArray<RunStepResult>) => {
  const domain = rangeDomain(steps);
  return h.section.class("rr-card", "rr-card-pad").children(
    h.div.class("rr-card-head").children(cardHeading(h, "Planned and actual")),
    h.div
      .class("rr-table-wrap")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Planned and actual steps" })
      .children(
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
                    numberCell(h, numberText(kilometres(step.actualDistanceM), 2)),
                    numberCell(h, clockText(paceSecPerKm(step.averageSpeedMps))),
                    numberCell(h, numberText(step.averagePowerW), true),
                    numberCell(h, targetText(step)),
                    h.td.children(domain === null ? null : rangeBar(h, step, domain)),
                    h.td
                      .class("rr-num", finite(step.inTargetPct) !== null && "rr-in")
                      .children(numberText(step.inTargetPct)),
                    h.td
                      .class("rr-num")
                      .style(
                        side === "over" || side === "under"
                          ? { color: GAP_COLORS[side], fontWeight: "500" }
                          : {},
                      )
                      .children(signedText(powerGap(step))),
                    numberCell(h, numberText(step.averageHeartRateBpm)),
                  );
              }),
            ),
            workTotalRow(h, steps),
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
    : h.section.class("rr-card", "rr-card-pad").children(
        h.div
          .class("rr-card-head")
          .children(cardHeading(h, "Earlier runs of this kind"), familyBadge(h, run.family)),
        h.div
          .class("rr-table-wrap")
          .attrs({ tabindex: "0", role: "region", "aria-label": "Earlier runs of this kind" })
          .children(
            h.table
              .class("rr-table")
              .attr("aria-label", "Earlier runs of this kind")
              .children(
                h.thead(
                  h.tr(Arr.map(EARLIER_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
                ),
                h.tbody(
                  Arr.map(earlier, (other) =>
                    h.tr
                      .key(other.id)
                      .children(
                        h.td.class("rr-muted").children(shortDayText(other.startedAt)),
                        h.td.children(
                          h.a
                            .attr("href", AppRoute.RunReview.href({ params: { runId: other.id } }))
                            .children(runTitle(other)),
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

/** The detail line of a readout: the number in bold and the text after it. */
type ReadoutDetail = { readonly detail?: { readonly change: string; readonly context: string } };

/** The average pace of the run as the detail of the elapsed time, such as `4:37 /km avg`. */
const paceDetail = (run: RunSummary): ReadoutDetail => {
  const pace = paceSecPerKm(run.averageSpeedMps);
  return pace === null ? {} : { detail: { change: clockText(pace), context: "/km avg" } };
};

/**
 * The time-weighted mean of one value over the work steps, or `null` for a
 * run without a work step that has the value.
 */
const repAverage = (
  steps: ReadonlyArray<RunStepResult>,
  pick: (step: RunStepResult) => number | null,
): number | null =>
  weightedMean(
    Arr.filter(steps, (step) => step.kind === "work"),
    pick,
  );

/**
 * A readout of power or heart rate. A workout run shows the mean over its
 * reps. The earlier run summaries hold no rep values, so it has no change.
 * Any other run shows the whole-run average and its change against the
 * newest earlier run of the same family, such as `+6 W` and `vs 13 Oct 2026`.
 */
const repOrRunReadout = (
  names: { readonly rep: string; readonly run: string; readonly unit: string },
  repValue: number | null,
  runValue: number | null,
  earlierValue: number | null,
  earlier: RunSummary | undefined,
): {
  readonly label: string;
  readonly value: number | null;
  readonly unit: string;
} & ReadoutDetail => {
  if (repValue !== null) {
    return { label: names.rep, value: repValue, unit: names.unit };
  }
  const now = finite(runValue);
  const before = finite(earlierValue);
  return {
    label: names.run,
    value: now,
    unit: names.unit,
    ...(earlier === undefined || before === null || now === null
      ? {}
      : {
          detail: {
            change: `${signedText(now - before)} ${names.unit}`,
            context: `vs ${shortDayText(earlier.startedAt)}`,
          },
        }),
  };
};

/**
 * The five readouts of the header card: the fifth is the time in target or
 * the pace. A workout run shows the power and the heart rate of its reps.
 * Any other run shows their averages and the change against the newest
 * earlier run of the same family (DESIGN.md: show the difference as a
 * number).
 */
const headerReadouts = <M>(
  h: Html.H<M>,
  run: RunSummary,
  steps: ReadonlyArray<RunStepResult>,
  previous: RunSummary | undefined,
) => {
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
        ...paceDetail(run),
      },
    }),
    MetricStatView(h, {
      key: "power",
      props: {
        icon: "power",
        size: "lg",
        ...repOrRunReadout(
          { rep: "Rep power", run: "Avg power", unit: "W" },
          repAverage(steps, (step) => step.averagePowerW),
          run.averagePowerW,
          previous === undefined ? null : previous.averagePowerW,
          previous,
        ),
      },
    }),
    MetricStatView(h, {
      key: "heartRate",
      props: {
        icon: "heartRate",
        size: "lg",
        ...repOrRunReadout(
          { rep: "Rep HR", run: "Heart rate", unit: "bpm" },
          repAverage(steps, (step) => step.averageHeartRateBpm),
          run.averageHeartRateBpm,
          previous === undefined ? null : previous.averageHeartRateBpm,
          previous,
        ),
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

/** The target range that every step with a target shares, or `null` when they differ. */
const sharedTarget = (
  steps: ReadonlyArray<RunStepResult>,
): { readonly min: number; readonly max: number } | null => {
  const ranges = Arr.flatMap(steps, (step) => {
    const range = validTargetRange(step);
    return range === null ? [] : [range];
  });
  return Option.match(Arr.head(ranges), {
    onNone: () => null,
    onSome: (first) =>
      Arr.every(ranges, (range) => range.min === first.min && range.max === first.max)
        ? first
        : null,
  });
};

/** The message of a range event of the chart. */
const chartMessage = (event: ChartEvents): ReviewMessage =>
  event._tag === "SelectedRange"
    ? ReviewMessage.SelectedRange({
        startSeconds: event.startSeconds,
        endSeconds: event.endSeconds,
      })
    : ReviewMessage.ClearedRange();

/**
 * The workout card: the strip above the chart lanes with the target bands,
 * the legend and the hover readout below them, or the chart alone for a run
 * without steps. A drag over the chart or the start and end controls below
 * it select a range.
 */
const chartSection = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  selection: TimeRange | null,
) => {
  const seconds = reviewSeconds(detail);
  const targets = stepTargets(steps);
  const target = sharedTarget(steps);
  const boundaries = steps.length === 0 ? {} : { boundaries: stepBoundaries(steps) };
  return h.section.class("rr-card", "rr-card-pad").children(
    h.div
      .class("rr-card-head")
      .children(cardHeading(h, steps.length === 0 ? "Samples" : "Workout")),
    h.div
      .class("rr-chart-scroll")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Run streams" })
      .children(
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
              selection:
                selection === null
                  ? null
                  : { startSeconds: selection.startSec, endSeconds: selection.endSec },
              ...boundaries,
              ...(targets.length === 0 ? {} : { targets, legend: workoutLegend(target) }),
              ...(steps.length === 0
                ? {}
                : {
                    steps: Arr.map(steps, (step) => ({
                      name: step.name,
                      startSeconds: step.startedAtSec,
                      endSeconds: step.endedAtSec,
                    })),
                  }),
            },
            onEmit: chartMessage,
          }),
        ),
      ),
    seconds >= MIN_RANGE_SEC ? rangeControls(h, seconds, selection) : null,
  );
};

/** The frame of the route map, in pixels. CSS scales it to the column. */
const MAP_FRAME: RouteFrame = { width: 640, height: 380, padding: 30 };

/** The frame of the plot of the elevation profile, in pixels. */
const ELEVATION_FRAME: RouteFrame = { width: 300, height: 92, padding: 6 };

/** The fewest seconds with power and heart rate that give a decoupling readout: 10 minutes. */
const MIN_STEADY_SECONDS = 600;

/**
 * The step that holds an elapsed second, or `undefined` outside the steps.
 * A step holds the seconds from its start up to, but not including, its
 * end. With an inclusive end, the first second after the last work step
 * counts as work, and 599 seconds of work reach the 600 second minimum of
 * the steady section.
 */
const stepAt = (steps: ReadonlyArray<RunStepResult>, second: number): RunStepResult | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(steps, (step) => second >= step.startedAtSec && second < step.endedAtSec),
  );

/** The tone of the route in a step: a work step by its side of the target, else easy. */
const stepTone = (step: RunStepResult | undefined): RouteTone => {
  if (step === undefined || step.kind !== "work") {
    return "easy";
  }
  const side = targetSide(step);
  return side === "none" ? "run" : side;
};

/** The tone of the route at each sample. A run without steps is one olive line. */
const sampleTones = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): ReadonlyArray<RouteTone> =>
  Arr.map(detail.columns.elapsedSec, (second) =>
    steps.length === 0 ? "run" : stepTone(stepAt(steps, second)),
  );

/** The legend of the route map: one line per tone that the route uses. */
const ROUTE_LEGEND: ReadonlyArray<readonly [RouteTone, string]> = [
  ["easy", "Easy"],
  ["in", "In target"],
  ["over", "Over"],
  ["under", "Under"],
  ["run", "Work"],
];

const routeLegend = <M>(h: Html.H<M>, tones: ReadonlyArray<RouteTone>) =>
  h.div
    .class("rr-legend")
    .attrs({ role: "group", "aria-label": "Route legend" })
    .children(
      Arr.flatMap(ROUTE_LEGEND, ([tone, name]) =>
        Arr.contains(tones, tone)
          ? [
              h.span.key(tone).children(
                h.span
                  .class("rr-swatch-line")
                  .attrs({
                    "aria-hidden": "true",
                    "data-dashed": tone === "under" ? "true" : "false",
                  })
                  .style({ color: ROUTE_TONE_COLORS[tone] }),
                name,
              ),
            ]
          : [],
      ),
    );

/**
 * The route card: the GPS trace in the tones of the workout steps beside
 * the distance, the elevation gain and the elevation profile. A run without
 * GPS, such as an indoor run, shows only the elevation, or no card when it
 * has no altitude either.
 */
const routeCard = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  summary: RangeSummary | null,
) => {
  const tones = sampleTones(detail, steps);
  const geometry = routeGeometry(detail.columns, tones, MAP_FRAME);
  const profile = elevationProfile(
    detail.columns.distanceM,
    detail.columns.altitudeM,
    ELEVATION_FRAME,
  );
  if (geometry === null && profile === null) {
    return null;
  }
  const side = h.div.class("rr-route-side").children(
    h.div.class("rr-route-stats").children(
      MetricStatView(h, {
        key: "routeDistance",
        props: {
          label: "Route",
          value: kilometres(detail.run.distanceM),
          unit: "km",
          decimals: 2,
          icon: "route",
        },
      }),
      MetricStatView(h, {
        key: "elevationGain",
        props: {
          label: "Elevation gain",
          value: finite(detail.run.elevationGainM),
          unit: "m",
          icon: "elevation",
        },
      }),
    ),
    profile === null ? null : elevationChart(h, profile, ELEVATION_FRAME),
  );
  return h.section
    .class("rr-card", "rr-card-pad")
    .attr("data-card", geometry === null ? "elevation" : "route")
    .children(
      h.div.class("rr-card-head").children(
        cardHeading(h, geometry === null ? "Elevation" : "Route"),
        geometry === null
          ? null
          : routeLegend(
              h,
              Arr.map(geometry.segments, (segment) => segment.tone),
            ),
      ),
      geometry === null
        ? side
        : h.div
            .class("rr-route")
            .children(
              h.div
                .class("rr-route-map")
                .children(
                  routeMap(
                    h,
                    geometry,
                    MAP_FRAME,
                    `Route: ${numberText(kilometres(detail.run.distanceM), 2)} km`,
                    summary === null
                      ? null
                      : routePart(detail.columns, MAP_FRAME, summary.from, summary.to),
                  ),
                ),
              side,
            ),
    );
};

/**
 * The aerobic decoupling and efficiency of the steady section of a run: the
 * work steps of a workout, or the whole run without steps. `null` below 10
 * minutes of samples with power and heart rate.
 */
export const steadySection = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): {
  readonly name: string;
  readonly decouplingPct: number;
  readonly efficiency: number;
} | null => {
  const work = Arr.filter(steps, (step) => step.kind === "work");
  const columns = detail.columns;
  const keep = (index: number): boolean => {
    if (work.length === 0) {
      return true;
    }
    const second = columns.elapsedSec[index];
    return second !== undefined && stepAt(work, second) !== undefined;
  };
  const power = Arr.filter(columns.powerW, (_, index) => keep(index));
  const heartRate = Arr.filter(columns.heartRateBpm, (_, index) => keep(index));
  const result = computeAerobicDecoupling(power, heartRate);
  return result.pairedSeconds < MIN_STEADY_SECONDS ||
    result.decouplingPct === null ||
    result.overallEfficiency === null
    ? null
    : {
        name: work.length === 0 ? "Whole run" : "Work steps",
        decouplingPct: result.decouplingPct,
        efficiency: result.overallEfficiency,
      };
};

/** The line of the steady section below the structure of a run. */
const steadyLine = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
) => {
  const steady = steadySection(detail, steps);
  return steady === null
    ? null
    : h.p
        .class("rr-review-line")
        .attr("data-steady", "")
        .children(
          h.span(steady.name),
          h.span("Decoupling ", h.b(`${numberText(steady.decouplingPct, 1)}%`)),
          h.span("Efficiency ", h.b(numberText(steady.efficiency, 2)), " W/bpm"),
        );
};

/**
 * The model of the review: the selected range, whether its stretch sheet
 * is open, the state of its trim, and the text of a failed trim.
 */
const ReviewModel = Schema.Struct({
  selection: Schema.NullOr(Schema.Struct({ startSec: Schema.Finite, endSec: Schema.Finite })),
  sheet: Schema.Boolean,
  trim: TrimState,
  trimFailure: Schema.NullOr(Schema.String),
});

type ReviewModel = typeof ReviewModel.Type;

/**
 * The slot of the sticky strip of the selected range and its Save as Stretch
 * sheet. The slot is always in the tree, so a new range does not move the
 * chart and the range controls after it. A moved element loses the focus
 * and the pointer drag that it holds. A range without a distance shows no
 * sheet, because a stretch needs the distance.
 */
const inspectorSlot = (
  h: Html.H<ReviewMessage>,
  userId: string,
  run: RunSummary,
  summary: RangeSummary | null,
  model: ReviewModel,
) => {
  const open =
    model.sheet && summary !== null && summary.distanceM !== null && summary.distanceM > 0;
  return h.div.class("rr-inspector-slot").children(
    summary === null
      ? null
      : selectionStrip(h, summary, open, {
          state: model.trim,
          runDurationSec: run.durationSec,
          failure: model.trimFailure,
        }),
    summary === null || !open
      ? null
      : SaveStretchSheet(h, {
          key: `sheet-${userId}-${summary.range.startSec}-${summary.range.endSec}`,
          props: {
            runId: run.id,
            startedAt: run.startedAt,
            durationSec: summary.durationSec,
            distanceM: summary.distanceM,
            elevationGainM: summary.elevationGainM,
            avgGradePct: summary.avgGradePct,
            averagePowerW: summary.averagePowerW,
            averageHeartRateBpm: summary.averageHeartRateBpm,
          },
          onEmit: () => ReviewMessage.ClosedSheet(),
        }),
  );
};

const review = (
  h: Html.H<ReviewMessage>,
  userId: string,
  detail: RunDetailDocument,
  earlier: ReadonlyArray<RunSummary>,
  model: ReviewModel,
) => {
  const run = detail.run;
  const summary = model.selection === null ? null : rangeSummary(detail, model.selection);
  const bars = signatureBars(run.signature64);
  const steps = reviewSteps(detail);
  const iso = isoText(run.startedAt);
  const title = runTitle(run);
  const structure = structureText(steps);
  return h.article.class("rr-page", "rr-review").children(
    h.nav
      .class("rr-crumbs")
      .attr("aria-label", "Breadcrumb")
      .children(
        h.a.attr("href", AppRoute.Runs.href()).children("Runs"),
        h.span.attr("aria-hidden", "true").children("/"),
        h.span.attr("aria-current", "page").children(title),
      ),
    h.header
      .class("rr-card", "rr-review-hero")
      .attr("data-family", run.family ?? "none")
      .style({ background: familyFieldBackground(run.family) })
      .children(
        h.div.class("rr-review-top").children(
          h.div
            .style({ minWidth: "0" })
            .children(
              h.div
                .class("rr-review-meta")
                .children(
                  run.family === undefined ? null : familyBadge(h, run.family),
                  h.time
                    .attr("datetime", iso ?? undefined)
                    .children(
                      icon(h, "calendar", 14),
                      `${dayText(run.startedAt)} · ${timeText(run.startedAt)} UTC`,
                    ),
                ),
              h.h1(title),
              structure === null ? null : h.p.class("rr-review-structure").children(structure),
              steadyLine(h, detail, steps),
            ),
          h.div.class("rr-review-signature").children(
            RunSignatureView(h, {
              key: "signature",
              props: { pace: bars.pace, heartRate: bars.heartRate, width: 200, height: 48 },
            }),
            h.small.attr("aria-hidden", "true").children("Pace / heart rate"),
          ),
        ),
        headerReadouts(h, run, steps, earlier[0]),
      ),
    RunControls(h, {
      key: `controls-${run.id}`,
      props: {
        userId,
        run,
        gpx: hasGpsTrack(detail.columns.lat, detail.columns.lon),
        trim: detail.trim ?? null,
        canRestore: detail.canRestore === true,
      },
      onEmit: () => ReviewMessage.ExportedGpx(),
    }),
    inspectorSlot(h, userId, run, summary, model),
    routeCard(h, detail, steps, summary),
    chartSection(h, detail, steps, model.selection),
    steps.length === 0 ? null : stepsTable(h, steps),
    earlierRunsSection(h, run, earlier),
  );
};

/**
 * Trims a run to a range of its original timeline with
 * `POST /runs/:runId/trim` and writes the new detail into the cache. The
 * API keeps the original recording, so a restore can undo the trim.
 */
class TrimRun extends Command.Service<TrimRun>()("leveret/TrimRun", {
  args: { userId: Schema.String, runId: Schema.String, startSec: Schema.Int, endSec: Schema.Int },
  success: ReviewMessage,
  invalidates: () => [RunsTag, ShoesTag],
  writes: (message, { userId, runId }) =>
    message._tag === "TrimmedRun" ? [GetRun.set({ userId, runId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ runId, startSec, endSec }) =>
        client.runs.trim({ params: { runId }, payload: { startSec, endSec } }).pipe(
          Effect.match({
            onSuccess: (document) => ReviewMessage.TrimmedRun({ document }),
            onFailure: (error) => ReviewMessage.FailedTrim({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The trim request of a range on the shown timeline. A trimmed run shows
 * its samples from 0 s, and the API reads a trim on the original timeline,
 * so the range moves by the start of the current trim.
 */
export const trimRequest = (
  detail: RunDetailDocument,
  range: TimeRange,
): { readonly startSec: number; readonly endSec: number } => {
  const offset = detail.trim?.startSec ?? 0;
  return {
    startSec: Math.round(range.startSec) + offset,
    endSec: Math.round(range.endSec) + offset,
  };
};

/** Asks the browser to save a GPX file that the review built. */
const DownloadGpx = Command.make(
  "leveret/DownloadGpx",
  { args: { filename: Schema.String, text: Schema.String } },
  ({ filename, text }) =>
    HtmlFiles.download(new File([text], filename, { type: "application/gpx+xml" })),
);

/** The trim fields of a review without an open trim. */
const IDLE_TRIM = { trim: "idle", trimFailure: null } as const;

/**
 * The range after a slider moved one edge to `text`. The moved edge stops
 * one second before the other edge, so the range keeps its direction.
 */
const movedRange = (
  current: TimeRange | null,
  edge: "start" | "end",
  text: string,
  totalSec: number,
): TimeRange | null => {
  const value = Number(text);
  const range = current ?? { startSec: 0, endSec: Math.round(totalSec) };
  return edge === "start"
    ? clampRange(Math.min(value, range.endSec - MIN_RANGE_SEC), range.endSec, totalSec)
    : clampRange(range.startSec, Math.max(value, range.startSec + MIN_RANGE_SEC), totalSec);
};

/**
 * The review of one run: the tinted header card with the readouts and the
 * steady-section decoupling, the edit, delete, export and restore controls,
 * the strip of a selected range with its Save as Stretch sheet and its trim
 * confirmation, the route map
 * with the elevation profile and the selected part, the workout strip above
 * the 1 Hz chart lanes with the target bands and the range controls, the
 * planned and actual steps with their target lanes, and the earlier runs of
 * the same family.
 */
export const RunReviewPage = Html.component({
  name: "RunReviewPage",
  props: Schema.Struct({ userId: Schema.String, runId: Schema.String }),
  model: ReviewModel,
  message: ReviewMessage,
  queries: {
    run: {
      query: GetRun,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
    runs: { query: ListRuns, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ selection: null, sheet: false, trim: "idle" as const, trimFailure: null }),
    update: {
      SelectedRange: ($, { startSeconds, endSeconds }) => {
        const total = AsyncResult.isSuccess($.queries.run) ? reviewSeconds($.queries.run.value) : 0;
        return $.evolve({
          selection: clampRange(startSeconds, endSeconds, total),
          sheet: false,
          ...IDLE_TRIM,
        });
      },
      ClearedRange: ($) => $.evolve({ selection: null, sheet: false, ...IDLE_TRIM }),
      MovedStart: ($, { text }) => {
        const total = AsyncResult.isSuccess($.queries.run) ? reviewSeconds($.queries.run.value) : 0;
        return $.evolve({
          selection: movedRange($.model.selection, "start", text, total),
          sheet: false,
          ...IDLE_TRIM,
        });
      },
      MovedEnd: ($, { text }) => {
        const total = AsyncResult.isSuccess($.queries.run) ? reviewSeconds($.queries.run.value) : 0;
        return $.evolve({
          selection: movedRange($.model.selection, "end", text, total),
          sheet: false,
          ...IDLE_TRIM,
        });
      },
      OpenedSheet: ($) => $.evolve({ sheet: $.model.selection !== null, ...IDLE_TRIM }),
      AskedTrim: ($) => {
        const summary =
          AsyncResult.isSuccess($.queries.run) && $.model.selection !== null
            ? rangeSummary($.queries.run.value, $.model.selection)
            : null;
        return summary !== null && canTrim(summary)
          ? $.evolve({ trim: "confirming", trimFailure: null, sheet: false })
          : $.evolve({});
      },
      CancelledTrim: ($) =>
        $.model.trim === "applying" ? $.evolve({}) : $.evolve({ ...IDLE_TRIM }),
      ConfirmedTrim: ($) => {
        if (
          $.model.trim !== "confirming" ||
          $.model.selection === null ||
          !AsyncResult.isSuccess($.queries.run)
        ) {
          return $.evolve({});
        }
        const detail = $.queries.run.value;
        return $.evolve({ trim: "applying", trimFailure: null }).run(
          TrimRun.make({
            userId: $.props.userId,
            runId: detail.run.id,
            ...trimRequest(detail, $.model.selection),
          }),
        );
      },
      TrimmedRun: ($) => $.evolve({ selection: null, sheet: false, ...IDLE_TRIM }),
      FailedTrim: ($, { reason }) => $.evolve({ trim: "confirming", trimFailure: reason }),
      ClosedSheet: ($) => $.evolve({ sheet: false }),
      ExportedGpx: ($) => {
        if (!AsyncResult.isSuccess($.queries.run)) {
          return $.evolve({});
        }
        const detail = $.queries.run.value;
        const name = runTitle(detail.run);
        const text = gpxFromRun({
          startedAt: detail.run.startedAt,
          name,
          elapsedSec: detail.columns.elapsedSec,
          lat: detail.columns.lat,
          lon: detail.columns.lon,
          altitudeM: detail.columns.altitudeM,
        });
        return text === null
          ? $.evolve({})
          : $.run(
              DownloadGpx.make({ filename: gpxFilename(name, detail.run.startedAt), text }).pipe(
                Command.asNoop,
              ),
            );
      },
    },
    head: ({ queries }) => [
      Head.title(AsyncResult.isSuccess(queries.run) ? runTitle(queries.run.value.run) : "Run"),
    ],
    view: (h, model) =>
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
            h.props.userId,
            value,
            AsyncResult.isSuccess(h.queries.runs)
              ? earlierRunsOfFamily(value.run, h.queries.runs.value.runs)
              : [],
            model,
          ),
      }),
  })
  .pipe(Component.provide(Layer.mergeAll(GetRun.layer, ListRuns.layer, TrimRun.layer)));

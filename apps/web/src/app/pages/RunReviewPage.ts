import type { RunDetailDocument, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { colorValue, palette, stepKindColors } from "@leveret/tokens/tokens";
import { elevationChart, ROUTE_TONE_COLORS, routeMap } from "@leveret/ui/components/RouteMapView";
import {
  type ChartEvents,
  chartLayout,
  chartLegend,
  type LegendEntry,
  TimeSeriesChartView,
} from "@leveret/ui/components/TimeSeriesChartView";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import { coordinate } from "@leveret/ui/geometry/number";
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
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import {
  clockText,
  finite,
  isoText,
  kilometres,
  numberText,
  paceSecPerKm,
  rowDayText,
  runTitle,
  shortDayText,
  signedText,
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
import { readoutsRow, ReviewReadouts, reviewReadouts } from "./review/readouts.ts";
import { SaveStretchSheet } from "./review/SaveStretchSheet.ts";
import {
  type PowerRange,
  sharedRange,
  stepAt,
  stepRange,
  targetShares,
  weightedMean,
} from "./review/steps.ts";
import {
  cardHeading,
  familyBadge,
  headCell,
  loading,
  numberCell,
  pageHeading,
  readFailure,
} from "../view.ts";

/** The width of the streams chart, in pixels (Paper: 1296). CSS scales it to the column. */
const CHART_WIDTH = 1296;

/** The width of the plot area of the streams chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** The height of the workout strip above the chart lanes, in pixels (Paper: 20). */
const STRIP_HEIGHT = 20;

/** The most earlier runs of the same family that the review lists. */
const EARLIER_RUNS = 5;

/** The size of the range bar in the steps table, in pixels (Paper: 220 by 12). */
const RANGE_BAR = { width: 220, height: 12, tick: 2.5 } as const;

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
      stepRange(step),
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
 * The text of a strip block, as the Paper review draws it: the kind and the
 * planned time of a warm-up or a cool-down, the number of a rep, and `Easy`
 * for a recovery.
 */
const stripText = (
  step: RunStepResult,
  rep: number,
): { readonly label: string; readonly detail?: string } => {
  switch (step.kind) {
    case "work":
      return { label: String(rep) };
    case "recovery":
      return { label: "Easy" };
    case "warmUp":
    case "coolDown":
      return {
        label: KIND_NAMES[step.kind],
        detail: clockText(step.plannedDurationSec ?? step.actualDurationSec),
      };
  }
};

/**
 * The workout strip on the time axis of the chart below it. The strip and
 * the chart use the same seconds and the same plot width, so the edge
 * between two blocks is at the x of the step line in the chart. Both scale
 * with the column by the same share. A block runs from the start of its step
 * to the start of the next step, and the last block ends at the end of its
 * step.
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
    ...stripText(step, Arr.filter(Arr.take(steps, index + 1), (s) => s.kind === "work").length),
  }));
  const stepSeconds = Arr.reduce(blocks, 0, (total, block) => total + block.seconds);
  const offset = Math.min(PLOT_WIDTH, Math.max(0, startSec * scale));
  const width = Math.max(1, Math.min(PLOT_WIDTH - offset, stepSeconds * scale));
  return h.div
    .class("rr-aligned")
    .attr("data-strip-offset", String(chartLayout.left + offset))
    .style({ marginLeft: percent(chartLayout.left + offset), width: percent(width) })
    .children(
      WorkoutStripView(h, {
        key: "strip",
        props: { steps: blocks, width, height: STRIP_HEIGHT, variant: "flush" },
      }),
    );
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
    const range = stepRange(step);
    return range === null
      ? []
      : [{ startSeconds: step.startedAtSec, endSeconds: step.endedAtSec, ...range }];
  });

/** A power range as `285–300`. */
const rangeText = (range: PowerRange): string =>
  `${numberText(range.min)}\u2013${numberText(range.max)}`;

/**
 * The legend of the streams card, as the Paper review draws it: the target
 * band and the over and under lines. The lane labels name the series.
 */
const streamLegend = (target: PowerRange | null): ReadonlyArray<LegendEntry> => [
  {
    name: target === null ? "Target" : `Target ${rangeText(target)} W`,
    color: palette.olive,
    mark: "band",
  },
  { name: "Over", color: palette.deepHeather, mark: "line" },
  { name: "Under", color: palette.ochre, mark: "dashed" },
];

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
  const range = stepRange(step);
  return range === null ? "none" : sideOf(finite(step.averagePowerW), range);
};

/**
 * The watts that the range bar of a target spans: the target in the middle
 * third, so a power just off the target still shows on the bar.
 */
const barDomain = (range: PowerRange): PowerRange => {
  const pad = Math.max(10, range.max - range.min);
  return { min: range.min - pad, max: range.max + pad };
};

/** Where a power is against a target. */
const sideOf = (power: number | null, range: PowerRange): TargetSide => {
  if (power === null) {
    return "none";
  }
  if (power > range.max) {
    return "over";
  }
  return power < range.min ? "under" : "in";
};

/** The band of the target in a range bar (Paper: olive at 20 %). */
const RANGE_BAND = "rgb(86 99 63 / 20%)";

/**
 * The colour of the power tick of a range bar: olive in the target, and the
 * colours of the over and under lines of the chart outside it.
 */
const TICK_COLORS: Readonly<Record<TargetSide, string>> = {
  in: palette.olive,
  over: palette.deepHeather,
  under: palette.ochre,
  none: palette.olive,
};

/** The target band and the average power of a row: the band in the middle of the bar. */
const rangeBar = <M>(h: Html.H<M>, range: PowerRange, done: number | null) => {
  const domain = barDomain(range);
  const x = (watts: number): number =>
    coordinate(
      Math.min(
        RANGE_BAR.width,
        Math.max(0, ((watts - domain.min) / (domain.max - domain.min)) * RANGE_BAR.width),
      ),
    );
  const side = sideOf(done, range);
  return h.svg
    .attrs({
      viewBox: `0 0 ${RANGE_BAR.width} ${RANGE_BAR.height}`,
      width: String(RANGE_BAR.width),
      height: String(RANGE_BAR.height),
      "aria-hidden": "true",
      "data-side": side,
    })
    .children(
      h.rect.attrs({
        x: "0",
        y: "5",
        width: String(RANGE_BAR.width),
        height: "2",
        rx: "1",
        fill: palette.well,
      }),
      h.rect.attrs({
        x: String(x(range.min)),
        y: "2",
        width: String(Math.max(2, x(range.max) - x(range.min))),
        height: "8",
        rx: "2",
        fill: RANGE_BAND,
      }),
      done === null
        ? null
        : h.rect.attrs({
            x: String(
              coordinate(
                Math.min(
                  RANGE_BAR.width - RANGE_BAR.tick,
                  Math.max(0, x(done) - RANGE_BAR.tick / 2),
                ),
              ),
            ),
            y: "0",
            width: String(RANGE_BAR.tick),
            height: String(RANGE_BAR.height),
            rx: String(RANGE_BAR.tick / 2),
            fill: TICK_COLORS[side],
          }),
    );
};

/** The plan of a step below its name, such as `4:00 @ 285–300 W` or `12:00 easy`. */
const stepPlanText = (step: RunStepResult): string => {
  const planned = plannedText(step);
  const range = stepRange(step);
  if (range !== null) {
    return `${planned} @ ${rangeText(range)} W`;
  }
  return planned === "Open" ? planned : `${planned} easy`;
};

/** A share in percent as text, or an empty text without it. */
const shareText = (value: number | null): string => (value === null ? "" : `${numberText(value)}%`);

/**
 * The time in, over and under the target of a row, from the power samples.
 * A row without power samples shows the share in target that the API
 * reports, and no over and under shares.
 */
interface RowShares {
  readonly in: number | null;
  readonly over: number | null;
  readonly under: number | null;
}

/** The shares of a row without a target: three empty cells. */
const NO_SHARES: RowShares = { in: null, over: null, under: null };

/** The shares of the steps with a target, from the samples and the reported share. */
const rowShares = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  reported: number | null,
): RowShares => {
  const samples = targetShares(detail, steps);
  return samples === null ? { ...NO_SHARES, in: reported } : samples;
};

/** The In, Over and Under cells of a row. */
const shareCells = <M>(h: Html.H<M>, shares: RowShares) => [
  h.td.class("rr-num", "rr-rv-in").children(shareText(shares.in)),
  h.td.class("rr-num", "rr-rv-off").children(shareText(shares.over)),
  h.td.class("rr-num", "rr-rv-off").children(shareText(shares.under)),
];

/** The alignment of a column of the steps table. */
type ColumnAlign = "start" | "end" | "center";

/** The column heads of the steps table. The unit of a number is in its head. */
const stepColumns = (target: PowerRange | null): ReadonlyArray<readonly [string, ColumnAlign]> => [
  ["Step", "start"],
  ["Time", "end"],
  ["Km", "end"],
  ["Pace /km", "end"],
  ["Power W", "end"],
  [target === null ? "Target W" : `Target ${rangeText(target)} W`, "center"],
  ["In", "end"],
  ["Over", "end"],
  ["Under", "end"],
  ["HR bpm", "end"],
];

/** The name cell of a row: the kind swatch, the name, and the plan below it. */
const stepNameCell = <M>(h: Html.H<M>, kind: RunStepResult["kind"], name: string, plan: string) =>
  h.td.children(
    h.span.class("rr-rv-step").children(
      h.span
        .class("rr-rv-step-swatch")
        .attrs({ title: KIND_NAMES[kind], "aria-hidden": "true" })
        .style({ background: colorValue(stepKindColors[kind]) }),
      h.span.class("rr-rv-step-name").children(name),
      h.small(plan),
    ),
  );

/** The target cell of a row: the range bar, or `No target` for a row without one. */
const targetCell = <M>(h: Html.H<M>, range: PowerRange | null, power: number | null) =>
  h.td
    .class("rr-rv-target")
    .children(
      range === null
        ? h.span.class("rr-rv-micro").children("No target")
        : rangeBar(h, range, power),
    );

/** One step of the steps table. A step without a target has no range bar and no shares. */
const stepRow = <M>(h: Html.H<M>, detail: RunDetailDocument, step: RunStepResult) => {
  const shares =
    stepRange(step) === null ? NO_SHARES : rowShares(detail, [step], finite(step.inTargetPct));
  return h.tr
    .key(String(step.stepIndex))
    .attr("data-kind", step.kind)
    .children(
      stepNameCell(h, step.kind, step.name, stepPlanText(step)),
      numberCell(h, clockText(step.actualDurationSec)),
      numberCell(h, numberText(kilometres(step.actualDistanceM), 2)),
      numberCell(h, clockText(paceSecPerKm(step.averageSpeedMps))),
      numberCell(h, numberText(step.averagePowerW), true),
      targetCell(h, stepRange(step), finite(step.averagePowerW)),
      ...shareCells(h, shares),
      numberCell(h, numberText(step.averageHeartRateBpm)),
    );
};

/** The distance of a step in metres, or 0 without one. */
const stepMetres = (step: RunStepResult): number => finite(step.actualDistanceM) ?? 0;

/** The pace of a time over a distance in seconds per km, or `null` without a distance. */
const paceOf = (seconds: number, metres: number): number | null =>
  metres > 0 && seconds > 0 ? seconds / (metres / 1000) : null;

/** The reps of the total row, such as `5 x 4:00`, or `5 reps` when their plans differ. */
const repsText = (work: ReadonlyArray<RunStepResult>): string => {
  const planned = Arr.dedupe(
    Arr.map(work, (step) => step.plannedDurationSec ?? step.actualDurationSec),
  );
  return planned.length === 1 && planned[0] !== undefined
    ? `${work.length} x ${clockText(planned[0])}`
    : `${work.length} ${work.length === 1 ? "rep" : "reps"}`;
};

/** The total row of the work steps: their time, distance, pace, power, shares and heart rate. */
const workTotalRow = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
) => {
  const work = Arr.filter(steps, (step) => step.kind === "work");
  if (work.length === 0) {
    return null;
  }
  const seconds = Arr.reduce(work, 0, (total, step) => total + step.actualDurationSec);
  const metres = Arr.reduce(work, 0, (total, step) => total + stepMetres(step));
  const timed = Arr.filter(work, (step) => stepRange(step) !== null);
  const power = weightedMean(work, (step) => step.averagePowerW);
  const target = sharedRange(timed);
  const shares =
    timed.length === 0
      ? NO_SHARES
      : rowShares(
          detail,
          timed,
          weightedMean(timed, (step) => step.inTargetPct),
        );
  return h.tfoot(
    h.tr
      .attr("data-total", "work")
      .children(
        stepNameCell(h, "work", "Work total", repsText(work)),
        numberCell(h, clockText(seconds)),
        numberCell(h, numberText(kilometres(metres), 2)),
        numberCell(h, clockText(paceOf(seconds, metres))),
        numberCell(h, numberText(power), true),
        target === null ? h.td() : targetCell(h, target, power),
        ...shareCells(h, shares),
        numberCell(h, numberText(weightedMean(work, (step) => step.averageHeartRateBpm))),
      ),
  );
};

/**
 * The planned and actual numbers of the warm-up, the reps and the
 * cool-down, as the Paper review draws them: each step with its plan, the
 * target band and the power on one shared range, the time in, over and
 * under the target, and a total row of the reps. The recoveries are not in
 * the table: the strip and the chart show them.
 */
const stepsTable = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
) => {
  const shown = Arr.filter(steps, (step) => step.kind !== "recovery");
  const target = sharedRange(Arr.filter(shown, (step) => step.kind === "work"));
  return h.div.class("rr-card", "rr-rv-steps").children(
    h.div
      .class("rr-table-wrap")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Planned and actual steps" })
      .children(
        h.table
          .class("rr-table", "rr-rv-table")
          .attr("aria-label", "Steps")
          .children(
            h.thead(
              h.tr(
                Arr.map(stepColumns(target), ([label, align]) =>
                  h.th
                    .key(label)
                    .attrs({ scope: "col", "data-align": align })
                    .class(align === "end" && "rr-num")
                    .children(label),
                ),
              ),
            ),
            h.tbody(Arr.map(shown, (step) => stepRow(h, detail, step))),
            workTotalRow(h, detail, steps),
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
    : h.section.class("rr-card", "rr-rv-earlier").children(
        h.div
          .class("rr-rv-card-head")
          .children(cardHeading(h, "Earlier runs of this kind"), familyBadge(h, run.family)),
        h.div
          .class("rr-table-wrap")
          .attrs({ tabindex: "0", role: "region", "aria-label": "Earlier runs of this kind" })
          .children(
            h.table
              .class("rr-table", "rr-rv-table")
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

/** The message of a range event of the chart. */
const chartMessage = (event: ChartEvents): ReviewMessage =>
  event._tag === "SelectedRange"
    ? ReviewMessage.SelectedRange({
        startSeconds: event.startSeconds,
        endSeconds: event.endSeconds,
      })
    : ReviewMessage.ClearedRange();

/**
 * The streams card: the head with the legend, the workout strip above the
 * chart lanes with the target bands, or the chart alone for a run without
 * steps. A drag over the chart or the start and end controls below it
 * select a range.
 */
const streamsCard = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  selection: TimeRange | null,
) => {
  const seconds = reviewSeconds(detail);
  const targets = stepTargets(steps);
  const boundaries = steps.length === 0 ? {} : { boundaries: stepBoundaries(steps) };
  return h.section.class("rr-card", "rr-rv-streams").children(
    h.div
      .class("rr-rv-card-head")
      .children(
        cardHeading(h, steps.length === 0 ? "Samples" : "Streams"),
        targets.length === 0 ? null : chartLegend(h, streamLegend(sharedRange(steps))),
      ),
    h.div
      .class("rr-chart-scroll")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Run streams" })
      .children(
        h.div.class("rr-rv-streams-body").children(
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
              ...(targets.length === 0 ? {} : { targets }),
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

/** The frame of the route map, in pixels (Paper: 916 by 268). CSS scales it to the column. */
const MAP_FRAME: RouteFrame = { width: 916, height: 268, padding: 24 };

/** The plot of the elevation profile, in pixels (Paper: 324 by 40 in a 360 by 72 chart). */
const ELEVATION_FRAME: RouteFrame = { width: 324, height: 40, padding: 0 };

/** The fewest seconds with power and heart rate that give a decoupling readout: 10 minutes. */
const MIN_STEADY_SECONDS = 600;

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

/** The legend of the route map (Paper names): one line per tone that the route uses. */
const ROUTE_LEGEND: ReadonlyArray<readonly [RouteTone, string]> = [
  ["easy", "Warm-up and easy"],
  ["in", "In target"],
  ["over", "Over target"],
  ["under", "Under target"],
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

/** One stat of the side of the route card: the micro label, the value and its unit. */
const routeStat = <M>(h: Html.H<M>, label: string, value: string, unit: string) =>
  h.div.children(h.dt(label), h.dd(h.b(value), value === "-" ? null : h.small(` ${unit}`)));

/** The line after the route heading, such as `10.42 km · +24 m`. */
const routeLine = (distanceKm: number | null, gainM: number | null): string =>
  Arr.join(
    Arr.filter(
      [
        distanceKm === null ? "" : `${numberText(distanceKm, 2)} km`,
        gainM === null ? "" : `+${numberText(gainM)} m`,
      ],
      (part) => part !== "",
    ),
    " · ",
  );

/** The side of the route card: the distance, the elevation gain and the elevation profile. */
const routeSide = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  profile: ReturnType<typeof elevationProfile>,
) =>
  h.div
    .class("rr-rv-route-side")
    .children(
      h.dl
        .class("rr-rv-route-stats")
        .children(
          routeStat(h, "Distance", numberText(kilometres(detail.run.distanceM), 2), "km"),
          routeStat(h, "Elevation gain", numberText(finite(detail.run.elevationGainM)), "m"),
        ),
      profile === null ? null : elevationChart(h, profile, ELEVATION_FRAME),
    );

/** The head of the route card: the heading, the distance and gain line, and the legend. */
const routeHead = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  geometry: ReturnType<typeof routeGeometry>,
) => {
  const line = routeLine(kilometres(detail.run.distanceM), finite(detail.run.elevationGainM));
  return h.div.class("rr-rv-card-head").children(
    h.div
      .class("rr-rv-route-title")
      .children(
        cardHeading(h, geometry === null ? "Elevation" : "Route"),
        line === "" ? null : h.span.class("rr-rv-micro").children(line),
      ),
    geometry === null
      ? null
      : routeLegend(
          h,
          Arr.map(geometry.segments, (segment) => segment.tone),
        ),
  );
};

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
  const side = routeSide(h, detail, profile);
  const distance = `Route: ${numberText(kilometres(detail.run.distanceM), 2)} km`;
  return h.section
    .class("rr-card", "rr-rv-route")
    .attr("data-card", geometry === null ? "elevation" : "route")
    .children(
      routeHead(h, detail, geometry),
      geometry === null
        ? side
        : h.div
            .class("rr-rv-route-body")
            .children(
              h.div
                .class("rr-rv-route-map")
                .children(
                  routeMap(
                    h,
                    geometry,
                    MAP_FRAME,
                    distance,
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
        name: work.length === 0 ? "Steady run" : "Steady reps",
        decouplingPct: result.decouplingPct,
        efficiency: result.overallEfficiency,
      };
};

/** The steady block below the title: the micro label, the decoupling and the efficiency. */
const steadyLine = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
) => {
  const steady = steadySection(detail, steps);
  return steady === null
    ? null
    : h.p
        .class("rr-rv-steady")
        .attr("data-steady", "")
        .children(
          h.span.class("rr-rv-micro").children(steady.name),
          h.span(
            "Decoupling ",
            h.b(`${numberText(steady.decouplingPct, 1)}%`),
            " · ",
            h.b(numberText(steady.efficiency, 2)),
            " W/bpm",
          ),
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

/** The start of a run as `Tue 15 Dec 2026 · 06:42`, in UTC. */
const startLine = (epochMs: number): string =>
  `${rowDayText(epochMs)} ${Str.slice(-4)(shortDayText(epochMs))} · ${timeText(epochMs)}`;

const review = (
  h: Html.H<ReviewMessage>,
  userId: string,
  detail: RunDetailDocument,
  earlier: ReadonlyArray<RunSummary>,
  model: ReviewModel,
) => {
  const run = detail.run;
  const summary = model.selection === null ? null : rangeSummary(detail, model.selection);
  const steps = reviewSteps(detail);
  const readouts = reviewReadouts(detail, steps);
  const previous = earlier[0];
  return h.article.class("rr-page", "rr-review").children(
    h.header
      .class("rr-rv-head")
      .attr("data-family", run.family ?? "none")
      .children(
        h.div
          .class("rr-rv-head-main")
          .children(
            h.div
              .class("rr-rv-meta")
              .children(
                run.family === undefined ? null : familyBadge(h, run.family),
                h.time
                  .attr("datetime", isoText(run.startedAt) ?? undefined)
                  .children(startLine(run.startedAt)),
              ),
            h.h1(runTitle(run)),
            steadyLine(h, detail, steps),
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
      ),
    previous === undefined
      ? readoutsRow(h, readouts, null)
      : ReviewReadouts(h, {
          key: `readouts-${run.id}-${previous.id}`,
          props: { userId, earlierRunId: previous.id, readouts },
        }),
    inspectorSlot(h, userId, run, summary, model),
    routeCard(h, detail, steps, summary),
    streamsCard(h, detail, steps, model.selection),
    steps.length === 0 ? null : stepsTable(h, detail, steps),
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
 * The review of one run, as the Paper review draws it: the header with the
 * family, the start, the title, the steady-section decoupling and the edit,
 * delete, export and restore controls; the readouts row; the strip of a
 * selected range with its Save as Stretch sheet and its trim confirmation;
 * the route map with the elevation profile and the selected part; the
 * workout strip above the 1 Hz chart lanes with the target bands and the
 * range controls; the planned and actual steps; and the earlier runs of the
 * same family.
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

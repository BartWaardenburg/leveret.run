import type { PredictionEffect } from "@leveret/contract/Prediction";
import {
  type RunComparisonDocument,
  type RunDetailDocument,
  type RunStepResult,
  RunSummary,
  RunTrimRange,
} from "@leveret/contract/Runs";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { palette } from "@leveret/tokens/tokens";
import {
  elevationChart,
  PLANNED_ROUTE,
  ROUTE_TONE_COLORS,
  routeMap,
} from "@leveret/ui/components/RouteMapView";
import {
  type ChartEvents,
  chartLayout,
  chartLegend,
  type LegendEntry,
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
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { computeAerobicDecoupling } from "@leveret/models/Load";
import { decodePolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  clockText,
  finite,
  isRep,
  isoText,
  numberText,
  paceSecPerKm,
  rowDayText,
  runTitle,
  shortDayText,
  timeText,
  signedClock,
} from "../format.ts";
import { compareTable } from "../compareTable.ts";
import { raceName } from "../prediction.ts";
import { runClock } from "../days.ts";
import { DownloadGpx, gpxFilename, gpxFromRun, hasGpsTrack } from "../gpx.ts";
import { runPowerDisplay } from "../criticalPower.ts";
import {
  GetFitness,
  GetRun,
  GetRunComparison,
  GetSettings,
  isOld,
  keptResult,
  LeveretClient,
  ListRuns,
  ListWorkouts,
  RunsTag,
  ShoesTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../leveret.ts";
import { Writer } from "../pageUser.ts";
import { RangeBase, rangeRefusal, saveRange } from "../rangeWrite.ts";
import { NO_ANSWER, send, writerOf } from "../write.ts";
import { distanceNumber, distanceText, paceIn, type PowerDisplay, unitOf } from "../units.ts";
import { plannedCard, plannedLine } from "./review/PlannedCard.ts";
import { MapCanvas } from "../map/MapCanvas.ts";
import { runMapData } from "../map/mapData.ts";
import { clampRange, type RangeSummary, rangeSummary, type TimeRange } from "../rangeInspector.ts";
import { RunControls } from "./RunControls.ts";
import { canTrim, ReviewMessage, selectionStrip, TrimState } from "./review/RangeInspector.ts";
import {
  comparisonKind,
  familyCard,
  type FamilyComparison,
  familyComparison,
} from "./review/familyTable.ts";
import {
  leftPlan,
  type PlannedStep,
  plannedSteps,
  repCount,
  repCountText,
} from "./review/planSteps.ts";
import { readoutsRow, reviewReadouts } from "./review/readouts.ts";
import { repTable } from "./review/repTable.ts";
import { earlierSessions, sameRepsBefore, type Session, shownSession } from "./review/sessions.ts";
import { similarSessions } from "./review/similarSessions.ts";
import {
  KIND_NAMES,
  type ReviewUnits,
  structureTable,
  targetName,
  targetSide,
} from "./review/stepsTable.ts";
import { type TempUnit, weatherLine } from "./review/weather.ts";
import { CHART_WIDTH } from "./review/reviewStyle.ts";
import { SaveStretchSheet } from "./review/SaveStretchSheet.ts";
import {
  type PowerRange,
  reviewSteps,
  sharedRange,
  shownDetail,
  stepAt,
  stepRange,
} from "./review/steps.ts";
import {
  ariaFlag,
  cardHeading,
  familyBadge,
  raceBadge,
  loading,
  oldBanner,
  pageHeading,
  readFailure,
} from "../view.ts";
import { savedWorkoutsOf } from "../plannedName.ts";

/** The width of the plot area of the streams chart, in pixels. */
const PLOT_WIDTH = CHART_WIDTH - chartLayout.left - chartLayout.right;

/** The height of the workout strip above the chart lanes, in pixels (Paper: 20). */
const STRIP_HEIGHT = 20;

/** A share of the chart width as a CSS percentage. */
const percent = (pixels: number): string => `${(pixels / CHART_WIDTH) * 100}%`;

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
 * The power, heart rate and pace lanes of a run, one value per elapsed
 * second. The pace is in seconds per `unit`, as the pace lane shows it.
 */
const reviewLanes = (
  detail: RunDetailDocument,
  unit: DistanceUnit,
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
      values: atElapsedSeconds(
        elapsed,
        Arr.map(detail.columns.speedMps, (speed) => paceIn(paceSecPerKm(speed), unit)),
      ),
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

/**
 * The legend of the streams card, as the Paper review draws it: the target
 * band and the over and under lines. The lane labels name the series.
 */
const streamLegend = (target: PowerRange | null, unit: PowerUnit): ReadonlyArray<LegendEntry> => [
  {
    name: targetName(target, unit),
    color: palette.olive,
    mark: "band",
  },
  { name: "Over", color: palette.deepHeather, mark: "line" },
  { name: "Under", color: palette.ochre, mark: "dashed" },
];

/** The message of a range event of the chart. */
const chartMessage = (event: ChartEvents): ReviewMessage => {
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
const TouchGesture = Schema.Literals(["pan", "select"]);

type TouchGesture = typeof TouchGesture.Type;

/**
 * The streams card: the head with the legend, the workout strip above the
 * chart lanes with the target bands, or the chart alone for a run without
 * steps. A drag over the chart, or Shift with the arrow keys, Home and End
 * on the focused chart, selects a range. The style sheet shows the
 * `Select range` toggle only for a coarse pointer and a chart that is wider
 * than its viewport.
 */
const streamsCard = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  selection: TimeRange | null,
  touch: TouchGesture,
  units: ReviewUnits,
) => {
  const seconds = reviewSeconds(detail);
  const targets = stepTargets(steps);
  const boundaries = steps.length === 0 ? {} : { boundaries: stepBoundaries(steps) };
  return h.section.class("rr-card", "rr-rv-streams").children(
    h.div.class("rr-rv-card-head").children(
      cardHeading(h, steps.length === 0 ? "Samples" : "Streams"),
      targets.length === 0 ? null : chartLegend(h, streamLegend(sharedRange(steps), units.power)),
      h.button
        .class("rr-chip", "rr-rv-touch")
        .attrs({ type: "button", "aria-pressed": ariaFlag(touch === "select") })
        .on("click", ReviewMessage.ToggledTouch())
        .children("Select range"),
    ),
    h.div
      .class("rr-chart-scroll")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Run streams" })
      .children(
        h.div
          .class("rr-rv-streams-body")
          .attr("data-touch", touch)
          .children(
            steps.length === 0 ? null : alignedStrip(h, steps, seconds),
            TimeSeriesChartView(h, {
              key: "chart",
              props: {
                title: "Samples",
                lanes: reviewLanes(detail, units.distance),
                distanceUnit: units.distance,
                powerUnit: units.power,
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

const routeLegend = <M>(h: Html.H<M>, tones: ReadonlyArray<RouteTone>, planned: boolean) =>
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
      planned
        ? h.span
            .key("planned")
            .children(
              h.span
                .class("rr-swatch-line")
                .attrs({ "aria-hidden": "true", "data-dashed": "false" })
                .style({ color: PLANNED_ROUTE.color }),
              "Planned",
            )
        : null,
    );

/** One stat of the side of the route card: the micro label, the value and its unit. */
const routeStat = <M>(h: Html.H<M>, label: string, value: string, unit: string) =>
  h.div.children(h.dt(label), h.dd(h.b(value), value === "-" ? null : h.small(` ${unit}`)));

/** The line after the route heading, such as `10.42 km, +24 m`. */
const routeLine = (distanceM: number | null, gainM: number | null, unit: DistanceUnit): string =>
  Arr.join(
    Arr.filter(
      [
        distanceM === null ? "" : distanceText(distanceM, unit),
        gainM === null ? "" : `+${numberText(gainM)} m`,
      ],
      (part) => part !== "",
    ),
    ", ",
  );

/**
 * The side of the route card: the distance, the elevation gain and the
 * elevation profile. Beside the map, the profile has the `Elevation` micro
 * label of the Paper review. Without a map, the card heading names it.
 */
const routeSide = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  profile: ReturnType<typeof elevationProfile>,
  beside: "map" | "alone",
  unit: DistanceUnit,
) =>
  h.div
    .class("rr-rv-route-side")
    .children(
      h.dl
        .class("rr-rv-route-stats")
        .children(
          routeStat(h, "Distance", distanceNumber(detail.run.distanceM, unit), unit),
          routeStat(h, "Elevation gain", numberText(finite(detail.run.elevationGainM)), "m"),
        ),
      profile === null
        ? null
        : h.div
            .class("rr-rv-elevation")
            .children(
              beside === "map"
                ? h.span
                    .class("rr-rv-micro")
                    .attrs({ "data-elevation-label": "", "aria-hidden": "true" })
                    .children("Elevation")
                : null,
              elevationChart(h, profile, ELEVATION_FRAME, finite(detail.run.elevationGainM)),
            ),
    );

/** The head of the route card: the heading, the distance and gain line, and the legend. */
const routeHead = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  geometry: ReturnType<typeof routeGeometry>,
  unit: DistanceUnit,
) => {
  const line = routeLine(finite(detail.run.distanceM), finite(detail.run.elevationGainM), unit);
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
          geometry.planned !== null,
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
  unit: DistanceUnit,
) => {
  const tones = sampleTones(detail, steps);
  const route = detail.planned?.route;
  const trace = {
    ...detail.columns,
    planned: route === undefined ? [] : decodePolyline(route.polyline),
  };
  const geometry = routeGeometry(trace, tones, MAP_FRAME, unit);
  const profile = elevationProfile(
    detail.columns.distanceM,
    detail.columns.altitudeM,
    ELEVATION_FRAME,
    unit,
  );
  if (geometry === null && profile === null) {
    return null;
  }
  const side = routeSide(h, detail, profile, geometry === null ? "alone" : "map", unit);
  const distance = `Route: ${distanceText(detail.run.distanceM, unit)}`;
  return h.section
    .class("rr-card", "rr-rv-route")
    .attr("data-card", geometry === null ? "elevation" : "route")
    .children(
      routeHead(h, detail, geometry, unit),
      geometry === null
        ? side
        : h.div.class("rr-rv-route-body").children(
            h.div.class("rr-rv-route-map").children(
              MapCanvas(h, {
                key: `map-${detail.run.id}`,
                props: {
                  data: runMapData(trace, tones, summary, unit),
                  distanceUnit: unit,
                  interactive: "view",
                  label: distance,
                  frame: "review",
                },
                slots: {
                  fallback: routeMap(
                    h,
                    geometry,
                    MAP_FRAME,
                    distance,
                    summary === null ? null : routePart(trace, MAP_FRAME, summary.from, summary.to),
                  ),
                },
              }),
            ),
            side,
          ),
    );
};

/**
 * The aerobic decoupling and efficiency of the steady section of a run: the
 * work steps of a workout, or the whole run without them. `null` below 10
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
  const work = Arr.filter(steps, isRep);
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
          h.span("Decoupling ", h.b(`${numberText(steady.decouplingPct, 1)}%`)),
          " ",
          h.span("Efficiency ", h.b(`${numberText(steady.efficiency, 2)} W/bpm`)),
        );
};

/**
 * A selected range with the timeline of the run at the selection: the trim
 * and the length. The seconds of the range have a meaning only on it.
 */
const Selection = Schema.Struct({
  startSec: Schema.Finite,
  endSec: Schema.Finite,
  trim: Schema.NullOr(RunTrimRange),
  totalSec: Schema.Finite,
});

/**
 * The model without a selection from another timeline. A trim, a restore, or
 * a change on another device gives the run another timeline, and the same
 * seconds are then another part of the run. The text of a failed trim stays.
 */
const onTimeline = (model: ReviewModel, detail: RunDetailDocument): ReviewModel => {
  const { selection } = model;
  return selection === null ||
    (Equal.equals(selection.trim, detail.trim ?? null) &&
      selection.totalSec === reviewSeconds(detail))
    ? model
    : { ...model, selection: null, sheet: false, trim: "idle" };
};

/**
 * The model of the review: the selected range, what a swipe over the chart
 * does, whether the stretch sheet is open, the state of its trim, the text of a failed trim,
 * and the run that the controls received last.
 */
const ReviewModel = Schema.Struct({
  selection: Schema.NullOr(Selection),
  touch: TouchGesture,
  sheet: Schema.Boolean,
  trim: TrimState,
  trimFailure: Schema.NullOr(Schema.String),
  /** The sets of the steps table that the runner opened or closed, by the first step of each one. */
  sets: Schema.Array(Schema.Finite),
  received: Schema.NullOr(RunSummary),
});

type ReviewModel = typeof ReviewModel.Type;

/**
 * The newest version of the run that the page knows. The controls receive a
 * newer version from a save before the page has read the run again.
 */
const newestVersion = (read: RunSummary, { received }: Pick<ReviewModel, "received">): RunSummary =>
  received !== null && received.changeSeq > read.changeSeq ? received : read;

/** The slot of the selected range, so an open sheet can scroll into view. */
const INSPECTOR_SLOT = Html.ref("RangeInspectorSlot", "div");

/**
 * The slot of the strip of the selected range and its Save as Stretch sheet.
 * The slot is below the chart, so a strip that opens or grows during a drag
 * does not move the chart under the pointer. On a wide screen the strip
 * sticks to the bottom of the viewport. A range without a distance shows no
 * sheet, because a stretch needs the distance.
 */
const inspectorSlot = (
  h: Html.H<ReviewMessage>,
  userId: string,
  detail: RunDetailDocument,
  summary: RangeSummary | null,
  model: ReviewModel,
  unit: DistanceUnit,
  { old, shown, display }: PageState,
) => {
  const open =
    model.sheet && summary !== null && summary.distanceM !== null && summary.distanceM > 0;
  return h.div
    .ref(INSPECTOR_SLOT)
    .class("rr-inspector-slot")
    .children(
      summary === null
        ? model.trimFailure === null
          ? null
          : h.p.attr("role", "alert").class("rr-alert").children(model.trimFailure)
        : selectionStrip(
            h,
            summary,
            open,
            {
              state: model.trim,
              runDurationSec: detail.run.durationSec,
              failure: model.trimFailure,
            },
            unit,
            display,
            old,
          ),
      summary === null || !open
        ? null
        : SaveStretchSheet(h, {
            key: `sheet-${userId}-${summary.range.startSec}-${summary.range.endSec}`,
            props: {
              userId,
              unit,
              display,
              old,
              shown,
              source: { runId: detail.run.id, ...trimRequest(detail, summary.range) },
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

/** The start of a run as `Tue 15 Dec 2026 at 06:42`, from its own wall clock. */
const startLine = (epochMs: number): string =>
  `${rowDayText(epochMs)} ${Str.slice(-4)(shortDayText(epochMs))} at ${timeText(epochMs)}`;

/** Tells if the page shows, and if the run is older than its last read, with the banner that says so. */
interface PageState {
  /** How the page shows the powers of the run. */
  readonly display: PowerDisplay;
  readonly shown: boolean;
  /** The run list, for the names and the values of the compared runs. */
  readonly runs: ReadonlyArray<RunSummary>;
  readonly old: boolean;
  readonly banner: View.Content<ReviewMessage> | null;
  readonly tempUnit: TempUnit;
  /** The server could not read a best power or a step of the run. */
  readonly incomplete: boolean;
  /** The saved workouts, which tell the typed names. */
  readonly saved: ReadonlyArray<SavedWorkout>;
}

/** The done and the planned reps of a run that left its plan. */
const doneLine = <M>(h: Html.H<M>, plan: ReadonlyArray<PlannedStep>) =>
  repCount(plan).planned === 0 || !leftPlan(plan)
    ? null
    : h.p
        .class("rr-rv-done")
        .children(h.span.class("rr-rv-micro").children("Done"), h.b(repCountText(plan)));

/** The head of the review: the family, the race mark, the start, the title, the plan and the steady section. */
const reviewTitle = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  steps: ReturnType<typeof reviewSteps>,
  plan: ReadonlyArray<PlannedStep>,
  saved: ReadonlyArray<SavedWorkout>,
  unit: DistanceUnit,
  tempUnit: TempUnit,
) => {
  const run = detail.run;
  return h.div
    .class("rr-rv-head-main")
    .children(
      h.div
        .class("rr-rv-meta")
        .children(
          run.family === undefined ? null : familyBadge(h, run.family),
          run.isRace === true ? raceBadge(h) : null,
          h.time
            .attr("datetime", isoText(run.startedAt) ?? undefined)
            .children(startLine(runClock(run))),
        ),
      h.h1(runTitle(run)),
      detail.planned === undefined ? null : plannedLine(h, detail.planned, saved, unit),
      detail.planned === undefined ? null : doneLine(h, plan),
      steadyLine(h, detail, steps),
      run.weather === undefined ? null : weatherLine(h, run.weather, tempUnit, unit),
    );
};

/** The predicted time before and after the run. */
const effectRow = (h: Html.H<ReviewMessage>, effect: PredictionEffect, unit: DistanceUnit) =>
  h.div.class("rr-card", "rr-rv-effect").children(
    compareTable(h, {
      label: "Prediction",
      columns: ["Prediction", "Before", "After", "Change"],
      strong: [1],
      rows: [
        {
          key: "effect",
          name: raceName(effect.distanceM, unit),
          cells: [
            clockText(effect.beforeSeconds),
            clockText(effect.afterSeconds),
            signedClock(Math.round(effect.afterSeconds) - Math.round(effect.beforeSeconds)),
          ],
        },
      ],
    }),
  );

/** The label of a run that lacks a stored part. */
const incompleteLabel = (h: Html.H<ReviewMessage>, { incomplete }: PageState) =>
  incomplete ? h.p.key("incomplete").class("rr-unreadable").children("Incomplete") : null;

/** The comparison of the run as the page has it: `missing` after a failed read. */
type ComparisonRead = RunComparisonDocument | "waiting" | "missing";

/** The runs that the page compares: this run with its equal sessions, or the runs of its family. */
interface ComparedRuns {
  readonly read: "waiting" | "missing" | "stored";
  /** This run first, then the equal earlier sessions, newest first. */
  readonly sessions: ReadonlyArray<Session>;
  readonly family: FamilyComparison | null;
  readonly powerUnit: PowerUnit;
}

const comparedRuns = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  read: ComparisonRead,
  unit: DistanceUnit,
  { display, runs, tempUnit }: PageState,
): ComparedRuns => {
  const powerUnit = display.unit;
  return read === "waiting" || read === "missing"
    ? { read, sessions: [], family: null, powerUnit }
    : {
        read: "stored",
        sessions: [
          shownSession(detail, steps, powerUnit),
          ...earlierSessions(read.sessions, runs, powerUnit),
        ],
        family: familyComparison({
          comparison: read,
          detail,
          runs,
          steps,
          units: { distance: unit, temp: tempUnit },
        }),
        powerUnit,
      };
};

/**
 * The card beside the readouts: the reps against the newest equal session, or
 * the values of the family. A race and a test compare as a race and a test,
 * because their result counts and not their reps.
 */
const comparisonCard = (
  h: Html.H<ReviewMessage>,
  { run }: RunDetailDocument,
  { family, powerUnit, read, sessions: [now, before] }: ComparedRuns,
): View.Content<ReviewMessage> | null => {
  if (read === "missing") {
    return h.section
      .class("rr-card", "rr-rv-compare")
      .attr("aria-label", "Comparison")
      .children(h.p.class("rr-muted").children("Comparison not loaded"));
  }
  const kind = comparisonKind(run);
  return now !== undefined && before !== undefined && kind !== "race" && kind !== "test"
    ? repTable(h, now, before, powerUnit)
    : family === null || family.rows.length === 0
      ? null
      : familyCard(h, run, family);
};

/** The card of the equal sessions, or nothing without an earlier one. */
const sessionsCard = (
  h: Html.H<ReviewMessage>,
  { sessions }: ComparedRuns,
  units: ReviewUnits,
  tempUnit: PageState["tempUnit"],
): View.Content<ReviewMessage> | null =>
  sessions.length > 1 && Arr.isReadonlyArrayNonEmpty(sessions)
    ? similarSessions(h, sessions, { ...units, temp: tempUnit })
    : null;

/** The comparison for the page. It needs the list of runs for the values of each run. */
const comparisonRead = (
  comparison: Parameters<typeof shownValue<RunComparisonDocument, unknown>>[0],
  runs: Parameters<typeof shownRuns>[0],
): ComparisonRead => {
  const stored = shownValue(comparison);
  if (stored !== null && shownRuns(runs) !== null) {
    return stored;
  }
  return AsyncResult.isFailure(comparison) || AsyncResult.isFailure(runs) ? "missing" : "waiting";
};

const review = (
  h: Html.H<ReviewMessage>,
  userId: string,
  detail: RunDetailDocument,
  read: ComparisonRead,
  model: ReviewModel,
  unit: DistanceUnit,
  page: PageState,
) => {
  const run = newestVersion(detail.run, model);
  const summary = model.selection === null ? null : rangeSummary(detail, model.selection);
  const steps = reviewSteps(detail);
  const readouts = reviewReadouts(detail, steps);
  // The tables and the chart show the powers in the unit of the runner. The
  // ranges, the efficiency and the stored values need watts.
  const inUnit = shownDetail(detail, page.display);
  const stepsInUnit = reviewSteps(inUnit);
  const units: ReviewUnits = { distance: unit, power: page.display.unit };
  const plan = plannedSteps(inUnit, stepsInUnit);
  const compared = comparedRuns(detail, steps, read, unit, page);
  const before = sameRepsBefore(compared.sessions);
  return h.article.class("rr-page", "rr-review").children(
    page.banner,
    incompleteLabel(h, page),
    h.header
      .class("rr-rv-head")
      .attr("data-family", run.family ?? "none")
      .children(
        reviewTitle(h, { ...detail, run }, steps, plan, page.saved, unit, page.tempUnit),
        RunControls(h, {
          key: `controls-${run.id}`,
          props: {
            userId,
            run,
            old: page.old,
            shown: page.shown,
            gpx: hasGpsTrack(detail.columns.lat, detail.columns.lon),
            range: { changeSeq: detail.run.changeSeq, trim: detail.trim ?? null },
            canRestore: detail.canRestore === true,
          },
          onEmit: (event) =>
            event._tag === "ReceivedRun"
              ? ReviewMessage.ReceivedRun({ run: event.run })
              : ReviewMessage.ExportedGpx(),
        }),
      ),
    readoutsRow(h, readouts, before, unit, page.display, comparisonCard(h, detail, compared)),
    detail.predictionEffect === undefined ? null : effectRow(h, detail.predictionEffect, unit),
    routeCard(h, detail, steps, summary, unit),
    streamsCard(h, inUnit, stepsInUnit, model.selection, model.touch, units),
    inspectorSlot(h, userId, detail, summary, model, unit, page),
    detail.planned === undefined ? null : plannedCard(h, detail.planned, plan, run, unit),
    steps.length === 0 ? null : structureTable(h, inUnit, stepsInUnit, plan, units, model.sets),
    sessionsCard(h, compared, units, page.tempUnit),
  );
};

/**
 * Trims a run to a range of its original timeline with
 * `POST /runs/:runId/trim` and writes the new detail into the cache. The
 * API keeps the original recording, so a restore can undo the trim.
 */
class TrimRun extends Command.Service<TrimRun>()("leveret/TrimRun", {
  args: { writer: Writer, runId: Schema.String, seen: RangeBase, wanted: RunTrimRange },
  success: ReviewMessage,
  invalidates: () => [RunsTag, ShoesTag],
  writes: (message, { writer: { userId }, runId }) =>
    message._tag === "TrimmedRun" ? [GetRun.set({ userId, runId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, runId, seen, wanted }) =>
        send(
          writer,
          saveRange(client.runs.detail({ params: { runId } }), seen, wanted, (baseChangeSeq) =>
            client.runs.trim({ params: { runId }, payload: { ...wanted, baseChangeSeq } }),
          ),
          {
            stored: (document) => ReviewMessage.TrimmedRun({ document }),
            refused: (reason, error) =>
              ReviewMessage.FailedTrim({ reason: rangeRefusal(reason, error) }),
          },
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The trim request of a range on the shown timeline. A trimmed run shows
 * its samples from 0 s, and the API reads a trim on the original timeline,
 * so the range moves by the start of the current trim.
 */
export const trimRequest = (detail: RunDetailDocument, range: TimeRange): RunTrimRange => {
  const offset = detail.trim?.startSec ?? 0;
  return {
    startSec: Math.round(range.startSec) + offset,
    endSec: Math.round(range.endSec) + offset,
  };
};

/** The trim fields of a review without an open trim. */
const IDLE_TRIM = { trim: "idle", trimFailure: null } as const;

/**
 * The review of one run, as the Paper review draws it: the header with the
 * family, the start, the title, the steady-section decoupling and the edit,
 * delete, export and restore controls; the readouts row; the route map with
 * the elevation profile and the selected part; the workout strip above the
 * 1 Hz chart lanes with the target bands and the selected range; the strip
 * of a selected range with its Save as Stretch sheet and its trim
 * confirmation; and the planned and actual steps.
 */
export const RunReviewPage = Html.component({
  name: "RunReviewPage",
  props: Schema.Struct({ userId: Schema.String, runId: Schema.String, shown: Schema.Boolean }),
  model: ReviewModel,
  message: ReviewMessage,
  // After Back or Forward, no command waits for the answer of a trim.
  restore: (model) =>
    model.trim === "applying"
      ? { ...model, trim: "confirming" as const, trimFailure: NO_ANSWER }
      : model,
  queries: {
    run: {
      query: GetRun,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
    comparison: {
      query: GetRunComparison,
      args: ({ props }) => ({ userId: props.userId, runId: props.runId }),
    },
    runs: { query: ListRuns, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    workouts: {
      query: ListWorkouts,
      // Only the name of the planned workout needs the list.
      args: ({ props, queries }) =>
        shownValue(queries.run)?.planned === undefined ? undefined : { userId: props.userId },
    },
  },
})
  .make({
    init: () => ({
      selection: null,
      touch: "pan" as const,
      sheet: false,
      trim: "idle" as const,
      trimFailure: null,
      sets: [],
      received: null,
    }),
    update: {
      ToggledSet: ($, { stepIndex }) =>
        $.evolve({
          sets: (sets) =>
            Arr.contains(sets, stepIndex)
              ? Arr.filter(sets, (other) => other !== stepIndex)
              : [...sets, stepIndex],
        }),
      SelectedRange: ($, { startSeconds, endSeconds }) => {
        const shownDetail = shownValue($.queries.run);
        const totalSec = shownDetail === null ? 0 : reviewSeconds(shownDetail);
        const range = clampRange(startSeconds, endSeconds, totalSec);
        return $.evolve({
          selection: () =>
            range === null ? null : { ...range, trim: shownDetail?.trim ?? null, totalSec },
          sheet: false,
          ...IDLE_TRIM,
        });
      },
      ClearedRange: ($) => $.evolve({ selection: null, sheet: false, ...IDLE_TRIM }),
      FinishedRange: ($) => $.evolve({ touch: "pan" }),
      ToggledTouch: ($) => $.evolve({ touch: $.model.touch === "pan" ? "select" : "pan" }),
      OpenedSheet: ($) =>
        $.evolve({ sheet: $.model.selection !== null, ...IDLE_TRIM }).run(
          HtmlCommand.scrollIntoView(INSPECTOR_SLOT, () => Component.noop, { block: "nearest" }),
        ),
      AskedTrim: ($) => {
        const detail = shownValue($.queries.run);
        const selection = detail === null ? null : onTimeline($.model, detail).selection;
        const summary =
          detail === null || selection === null ? null : rangeSummary(detail, selection);
        return summary !== null && canTrim(summary)
          ? $.evolve({ trim: "confirming", trimFailure: null, sheet: false })
          : $.evolve({});
      },
      CancelledTrim: ($) =>
        $.model.trim === "applying" ? $.evolve({}) : $.evolve({ ...IDLE_TRIM }),
      ConfirmedTrim: ($) => {
        const detail = shownValue($.queries.run);
        const selection = detail === null ? null : onTimeline($.model, detail).selection;
        if ($.model.trim !== "confirming" || selection === null || detail === null) {
          return $.evolve({});
        }
        return $.evolve({ trim: "applying", trimFailure: null }).run(
          TrimRun.make({
            writer: writerOf($.props.userId),
            runId: detail.run.id,
            seen: { changeSeq: detail.run.changeSeq, trim: detail.trim ?? null },
            wanted: trimRequest(detail, selection),
          }),
        );
      },
      TrimmedRun: ($) => $.evolve({ selection: null, sheet: false, ...IDLE_TRIM }),
      // The reason is below the chart, which fills the screen of a phone.
      FailedTrim: ($, { reason }) =>
        $.evolve({ trim: "confirming", trimFailure: reason }).run(
          HtmlCommand.scrollIntoView(INSPECTOR_SLOT, () => Component.noop, {
            behavior: "instant",
            block: "nearest",
          }),
        ),
      ClosedSheet: ($) => $.evolve({ sheet: false }),
      ReceivedRun: ($, { run }) => $.evolve({ received: () => run }),
      ExportedGpx: ($) => {
        const detail = shownValue($.queries.run);
        if (detail === null) {
          return $.evolve({});
        }
        const name = runTitle(newestVersion(detail.run, $.model));
        const text = gpxFromRun({
          startedAt: detail.run.startedAt,
          cutStartSec: detail.trim?.startSec,
          name,
          elapsedSec: detail.columns.elapsedSec,
          lat: detail.columns.lat,
          lon: detail.columns.lon,
          altitudeM: detail.columns.altitudeM,
        });
        return text === null
          ? $.evolve({})
          : $.run(
              DownloadGpx.make({ filename: gpxFilename(name, runClock(detail.run)), text }).pipe(
                Command.asNoop,
              ),
            );
      },
    },
    head: ({ model, queries }) => {
      const detail = shownValue(queries.run);
      return [Head.title(detail === null ? "Run" : runTitle(newestVersion(detail.run, model)))];
    },
    view: (h, model) =>
      AsyncResult.match(keptResult(h.queries.run), {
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
        onSuccess: ({ value }) => {
          const settings = shownSettings(h.queries.settings);
          return review(
            h,
            h.props.userId,
            value,
            comparisonRead(h.queries.comparison, h.queries.runs),
            onTimeline(model, value),
            unitOf(h.queries.settings),
            {
              display: runPowerDisplay(value.run, settings),
              shown: h.props.shown,
              runs: shownRuns(h.queries.runs) ?? [],
              tempUnit: settings?.tempUnit ?? "c",
              old: isOld(h.queries.run),
              banner: oldBanner(h, [
                h.queries.run,
                h.queries.comparison,
                h.queries.runs,
                h.queries.settings,
              ]),
              incomplete: Arr.contains(
                shownValue(h.queries.runs)?.incompleteIds ?? [],
                value.run.id,
              ),
              saved: savedWorkoutsOf(h.queries.workouts),
            },
          );
        },
      }),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetRun.layer,
        GetRunComparison.layer,
        ListRuns.layer,
        ListWorkouts.layer,
        GetSettings.layer,
        GetFitness.layer,
        TrimRun.layer,
      ),
    ),
  );

import {
  colorValue,
  fontStack,
  numericFeature,
  palette,
  seriesColors,
} from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clamp, coordinate } from "../geometry/number.ts";
import { type TargetOverlay, type TargetSpan, targetOverlay } from "../geometry/targetBand.ts";
import {
  areaPath,
  clockLabel,
  defaultLaneFrame,
  type LaneGeometry,
  type LaneKind,
  laneUnits,
  laneY,
  timeSeriesLane,
  timeTicks,
} from "../geometry/timeSeries.ts";

const Lane = Schema.Struct({
  kind: Schema.Literals(["power", "heartRate", "pace"]),
  values: Schema.Array(Schema.NullOr(Schema.Finite)),
});

/** The planned power range of one step over its time span, in seconds from the start. */
const Target = Schema.Struct({
  startSeconds: Schema.Finite,
  endSeconds: Schema.Finite,
  min: Schema.Finite,
  max: Schema.Finite,
});

/** The name of one step over its time span, for the hover readout. */
const NamedStep = Schema.Struct({
  name: Schema.String,
  startSeconds: Schema.Finite,
  endSeconds: Schema.Finite,
});

/**
 * One entry of the legend below the chart: its name, its colour, and its
 * mark: a band, a line, or a dashed line.
 */
const LegendEntry = Schema.Struct({
  name: Schema.String,
  color: Schema.String,
  mark: Schema.Literals(["band", "line", "dashed"]),
  /** The opacity of a line mark, for a series that the chart draws lighter. */
  opacity: Schema.optional(Schema.String),
});

type LegendEntry = typeof LegendEntry.Type;

/** A selected time range of the chart, in seconds from the start. */
const ChartRange = Schema.Struct({
  startSeconds: Schema.Finite,
  endSeconds: Schema.Finite,
});

/** A selected time range of the chart, in seconds from the start. */
export type ChartRange = typeof ChartRange.Type;

/**
 * The props of the chart: a title, one lane per series, the time between two
 * samples, the step boundaries in seconds from the start, the seconds that
 * the time axis spans, the planned power targets, the named steps for the
 * hover readout, the legend entries, and the selected range that the chart
 * shades. The axis spans at least the samples, so a view that draws a
 * workout strip above the chart can give both the same time axis.
 */
const TimeSeriesChartProps = Schema.Struct({
  title: Schema.String,
  lanes: Schema.Array(Lane),
  sampleSeconds: Schema.optional(Schema.Finite),
  durationSeconds: Schema.optional(Schema.Finite),
  boundaries: Schema.optional(Schema.Array(Schema.Finite)),
  targets: Schema.optional(Schema.Array(Target)),
  steps: Schema.optional(Schema.Array(NamedStep)),
  legend: Schema.optional(Schema.Array(LegendEntry)),
  width: Schema.optional(Schema.Finite),
  selection: Schema.optional(Schema.NullOr(ChartRange)),
});

/**
 * The pointer state: the time slot under the pointer, or `null` while the
 * pointer is outside the plot, and the slot where a mouse or pen press
 * started a range drag, or `null` without a drag. The server render has no
 * pointer, so it draws no crosshair.
 */
const ChartModel = Schema.Struct({
  hover: Schema.NullOr(Schema.Int),
  anchor: Schema.NullOr(Schema.Int),
});

const ChartMessage = UiSchema.TaggedEnum({
  Hovered: { slot: Schema.Int },
  Pressed: { slot: Schema.Int, touch: Schema.Boolean },
  Released: { slot: Schema.Int },
  Left: { touch: Schema.Boolean },
  PressedKey: { key: Schema.String, slots: Schema.Int },
});

/**
 * What the chart tells its parent: a drag over the plot selected a time
 * range, or Escape cleared it. The parent owns the selection and gives it
 * back in the `selection` prop.
 */
export const ChartEvents = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
});

/** One event of the chart to its parent. */
export type ChartEvents = typeof ChartEvents.Type;

/**
 * The slot after a key on the focused chart: the arrows move one slot, Home
 * and End jump to the ends, and Escape clears the hover. Any other key keeps
 * the slot.
 */
export const slotAfterKey = (current: number | null, key: string, slots: number): number | null => {
  if (slots <= 0) {
    return null;
  }
  switch (key) {
    case "ArrowRight":
      return Math.min(slots - 1, (current ?? -1) + 1);
    case "ArrowLeft":
      return Math.max(0, (current ?? slots) - 1);
    case "Home":
      return 0;
    case "End":
      return slots - 1;
    case "Escape":
      return null;
    default:
      return current;
  }
};

/** The plain name of each lane. */
const laneNames: Readonly<Record<LaneKind, string>> = {
  power: "Power",
  heartRate: "Heart rate",
  pace: "Pace",
};

/** The height of the plot of each lane, in pixels. Power carries the target, so it is tallest. */
const laneHeights: Readonly<Record<LaneKind, number>> = {
  power: 132,
  heartRate: 64,
  pace: 64,
};

/** The number of y ticks that each lane aims for: a short lane gets fewer. */
const laneTickCounts: Readonly<Record<LaneKind, number>> = {
  power: 4,
  heartRate: 3,
  pace: 3,
};

/** The layout of the chart, in pixels. */
export const chartLayout = {
  left: 48,
  right: 12,
  laneTitle: 18,
  laneGap: 20,
  timeAxis: 22,
};

/** The most time slots that the hover reads, so the server render stays small. */
const MAX_HOVER_SLOTS = 160;

/** The id of the gradient under the power line. */
const POWER_FILL_ID = "rr-power-fill";

/** The opacity of the gradient under the power line at the top of the lane. */
const POWER_FILL_TOP = "0.18";

/** Ink at a low alpha, for the grid and the step lines. */
const GRID_OPACITY = "0.06";
const STEP_LINE_OPACITY = "0.12";

/** The olive of a target band and of its edges. */
const BAND_OPACITY = "0.18";
const BAND_EDGE_OPACITY = "0.42";

/**
 * The opacity of the line of each series. Heart rate is a lighter deep
 * heather, so it does not read as the deep heather line over the target.
 */
export const seriesOpacities: Readonly<Record<LaneKind, string>> = {
  power: "1",
  heartRate: "0.62",
  pace: "1",
};

/** The olive tint of the time span of a step with a target, through every lane. */
const WORK_COLUMN_OPACITY = "0.035";

/** The top of the plot of each lane: the lanes stack with a title above each. */
const laneTops = (kinds: ReadonlyArray<LaneKind>): ReadonlyArray<number> =>
  Arr.map(
    kinds,
    (_, index) =>
      chartLayout.laneTitle +
      Arr.reduce(
        Arr.take(kinds, index),
        0,
        (total, kind) => total + laneHeights[kind] + chartLayout.laneGap + chartLayout.laneTitle,
      ),
  );

const label = <M>(
  h: Html.H<M>,
  x: number,
  y: number,
  anchor: "start" | "middle" | "end",
  text: string,
  title: boolean,
) =>
  h.svgText
    .attrs({
      x: String(x),
      y: String(y),
      "text-anchor": anchor,
      fill: palette.muted,
      "font-size": title ? "11.5" : "11",
      "font-weight": title ? "500" : "400",
    })
    .children(text);

/** A horizontal hairline across a lane. */
const hairline = <M>(h: Html.H<M>, width: number, y: number, stroke: string, opacity: string) =>
  h.line.attrs({
    x1: "0",
    y1: String(y),
    x2: String(width),
    y2: String(y),
    stroke,
    "stroke-opacity": opacity,
    "stroke-width": "1",
    "shape-rendering": "crispEdges",
  });

/** The y grid of a lane: a hairline and a label at each tick. */
const laneGrid = <M>(h: Html.H<M>, lane: LaneGeometry) =>
  Arr.map(lane.yTicks, (tick) =>
    h.g
      .key(String(tick.value))
      .children(
        hairline(h, lane.width, tick.position, palette.ink, GRID_OPACITY),
        label(h, -8, coordinate(tick.position + 4), "end", tick.label, false),
      ),
  );

/** The target bands of a lane, each with a hairline on its top and bottom edge. */
const targetBands = <M>(h: Html.H<M>, overlay: TargetOverlay) =>
  h.g.attr("data-targets", String(overlay.bands.length)).children(
    Arr.map(overlay.bands, (band) =>
      h.g.key(`band-${band.startSeconds}`).children(
        h.rect.attrs({
          x: String(band.x),
          y: String(band.y),
          width: String(band.width),
          height: String(band.height),
          fill: palette.olive,
          "fill-opacity": BAND_OPACITY,
          "data-target": String(band.startSeconds),
        }),
        Arr.map([band.y, coordinate(band.y + band.height)], (y) =>
          h.line.key(String(y)).attrs({
            x1: String(band.x),
            y1: String(y),
            x2: String(coordinate(band.x + band.width)),
            y2: String(y),
            stroke: palette.olive,
            "stroke-opacity": BAND_EDGE_OPACITY,
            "stroke-width": "1",
            "shape-rendering": "crispEdges",
          }),
        ),
      ),
    ),
  );

/** The measured line of a lane, or `No data` in its middle for a lane without samples. */
const measuredLine = <M>(h: Html.H<M>, lane: LaneGeometry) =>
  lane.domain === null
    ? label(h, coordinate(lane.width / 2), coordinate(lane.height / 2), "middle", "No data", false)
    : h.path.attrs({
        d: lane.path,
        fill: "none",
        stroke: palette[seriesColors[lane.kind]],
        "stroke-width": lane.kind === "power" ? "1.6" : "1.4",
        "stroke-opacity": seriesOpacities[lane.kind],
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      });

/** The line of the samples over the target (deep heather) or under it (dashed ochre). */
const sideLine = <M>(h: Html.H<M>, d: string, side: "over" | "under") =>
  d === ""
    ? null
    : h.path.attrs({
        d,
        fill: "none",
        stroke: side === "over" ? palette.deepHeather : palette.ochre,
        "stroke-width": side === "over" ? "1.8" : "1.7",
        "stroke-dasharray": side === "over" ? undefined : "2 3.4",
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
        "data-side": side,
      });

/**
 * One lane: the title, the grid, the area under the power line, the target
 * bands over that area and behind the line, the measured line, and the over and under lines on
 * top of it.
 */
const LaneView = <M>(
  h: Html.H<M>,
  lane: LaneGeometry,
  index: number,
  top: number,
  values: ReadonlyArray<number | null>,
  sampleSeconds: number,
  targets: ReadonlyArray<TargetSpan>,
) => {
  const overlay =
    lane.kind === "power" && targets.length > 0
      ? targetOverlay(lane, values, sampleSeconds, targets)
      : null;
  const area = lane.kind === "power" ? areaPath(lane.segments, lane.height) : "";
  return h.g
    .key(`${lane.kind}-${index}`)
    .attrs({ transform: `translate(${chartLayout.left} ${top})`, "data-lane": lane.kind })
    .children(
      label(h, 0, -7, "start", `${laneNames[lane.kind]} (${laneUnits[lane.kind]})`, true),
      laneGrid(h, lane),
      area === ""
        ? null
        : h.path.attrs({ d: area, fill: `url(#${POWER_FILL_ID})`, "data-area": lane.kind }),
      overlay === null ? null : targetBands(h, overlay),
      measuredLine(h, lane),
      overlay === null ? null : sideLine(h, overlay.over, "over"),
      overlay === null ? null : sideLine(h, overlay.under, "under"),
    );
};

/**
 * The anchor of a time tick label: the first label starts at the axis and
 * the label at the end of the axis ends there, so neither leaves the chart.
 */
const tickAnchor = (position: number, plotWidth: number): "start" | "middle" | "end" => {
  if (position <= 0) {
    return "start";
  }
  return position >= plotWidth - 1 ? "end" : "middle";
};

/** `value` when it is a finite number above zero, otherwise `fallback`. */
const positiveOr = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;

/** The seconds of the time axis: the longest lane, or `requested` when it is longer. */
const axisSeconds = (
  lanes: ReadonlyArray<{ readonly values: ReadonlyArray<unknown> }>,
  sampleSeconds: number,
  requested: number | undefined,
): number =>
  Arr.reduce(lanes, positiveOr(requested, 0), (longest, lane) =>
    Math.max(longest, Math.max(0, lane.values.length - 1) * sampleSeconds),
  );

/**
 * The sample under the hovered time slot: its index and its second, or
 * `null` without a hover. The first slot reads the first sample and the last
 * slot reads the last, and the slots between spread evenly over the time
 * axis, each snapped to the nearest sample.
 */
const hoveredSample = (
  slot: number | null,
  slots: number,
  duration: number,
  sampleSeconds: number,
  samples: number,
): { readonly index: number; readonly seconds: number } | null => {
  if (slot === null || slot < 0 || slot >= slots || samples === 0) {
    return null;
  }
  const share = slots === 1 ? 0 : slot / (slots - 1);
  const index = Math.min(samples - 1, Math.max(0, Math.round((share * duration) / sampleSeconds)));
  return { index, seconds: index * sampleSeconds };
};

/**
 * The time range between two slots of a drag, in seconds from the start:
 * from the sample of the earlier slot to the sample of the later slot, in
 * either drag direction. `null` when the slots read one sample, as a tap
 * or a click does.
 */
export const slotRange = (
  from: number,
  to: number,
  frame: {
    readonly slots: number;
    readonly duration: number;
    readonly sampleSeconds: number;
    readonly samples: number;
  },
): ChartRange | null => {
  const read = (slot: number): number | null =>
    hoveredSample(slot, frame.slots, frame.duration, frame.sampleSeconds, frame.samples)?.seconds ??
    null;
  const a = read(Math.min(from, to));
  const b = read(Math.max(from, to));
  return a === null || b === null || b <= a ? null : { startSeconds: a, endSeconds: b };
};

/** The sample of `values` at `index`, or `null` when it is missing. */
const sampleAt = (values: ReadonlyArray<number | null>, index: number): number | null =>
  Option.getOrElse(Arr.get(values, index), () => null);

/** The text of one value of a lane in the hover readout. */
const readoutValue = (kind: LaneKind, value: number | null): string => {
  if (value === null) {
    return `- ${kind === "pace" ? "/km" : laneUnits[kind]}`;
  }
  return kind === "pace" ? `${clockLabel(value)} /km` : `${Math.round(value)} ${laneUnits[kind]}`;
};

/** The mark of one legend entry, in its colour. */
const legendMark = <M>(h: Html.H<M>, entry: LegendEntry) =>
  h.svg.attrs({ viewBox: "0 0 14 10", width: "14", height: "10", "aria-hidden": "true" }).children(
    entry.mark === "band"
      ? h.rect.attrs({
          x: "0.5",
          y: "0.5",
          width: "13",
          height: "9",
          rx: "2",
          fill: entry.color,
          "fill-opacity": BAND_OPACITY,
          stroke: entry.color,
          "stroke-opacity": BAND_EDGE_OPACITY,
        })
      : h.line.attrs({
          x1: "0",
          y1: "5",
          x2: "14",
          y2: "5",
          stroke: entry.color,
          "stroke-opacity": entry.opacity,
          "stroke-width": "2",
          "stroke-linecap": entry.mark === "dashed" ? "butt" : "round",
          "stroke-dasharray": entry.mark === "dashed" ? "3 2" : undefined,
        }),
  );

/** The legend of the chart, or nothing without entries. */
const legendView = <M>(h: Html.H<M>, entries: ReadonlyArray<LegendEntry>) =>
  entries.length === 0
    ? null
    : h.div
        .class("rr-legend")
        .attrs({ role: "group", "aria-label": "Legend" })
        .children(
          Arr.map(entries, (entry) =>
            h.span.key(entry.name).children(legendMark(h, entry), entry.name),
          ),
        );

/**
 * The hover readout: the step, the elapsed time and the value of each lane,
 * with quiet separators between them.
 */
const readout = <M>(
  h: Html.H<M>,
  step: string | null,
  seconds: number,
  values: ReadonlyArray<string>,
) => {
  const labels = [...(step === null ? [] : [step]), clockLabel(seconds)];
  const parts = [...labels, ...values];
  return h.span.children(
    Arr.flatMap(parts, (part, index) =>
      index === 0
        ? [h.span.key("part-0").children(part)]
        : [
            h.em.key(`sep-${index}`).children(index <= labels.length ? "·" : "/"),
            h.span.key(`part-${index}`).children(part),
          ],
    ),
  );
};

/** The step at `seconds`: the step whose span holds it, or the last step at its end. */
const stepAt = (steps: ReadonlyArray<typeof NamedStep.Type>, seconds: number): string | null =>
  Option.match(
    Arr.findFirst(
      steps,
      (step, index) =>
        seconds >= step.startSeconds &&
        (seconds < step.endSeconds || (index === steps.length - 1 && seconds <= step.endSeconds)),
    ),
    { onNone: () => null, onSome: (step) => step.name },
  );

/** The geometry of one chart render: the size, the time axis, the lanes and the hover slots. */
interface ChartFrame {
  readonly width: number;
  readonly height: number;
  readonly plotWidth: number;
  readonly plotTop: number;
  readonly plotBottom: number;
  readonly sampleSeconds: number;
  readonly duration: number;
  readonly lanes: ReadonlyArray<LaneGeometry>;
  readonly tops: ReadonlyArray<number>;
  readonly values: ReadonlyArray<ReadonlyArray<number | null>>;
  readonly samples: number;
  readonly slots: number;
  readonly slotWidth: number;
  readonly xOf: (seconds: number) => number;
}

/** The geometry of the chart for its props. */
const chartFrame = (props: typeof TimeSeriesChartProps.Type): ChartFrame => {
  const margins = chartLayout.left + chartLayout.right;
  const width = Math.max(
    margins,
    props.width !== undefined && Number.isFinite(props.width)
      ? props.width
      : defaultLaneFrame.width + margins,
  );
  const plotWidth = width - margins;
  const sampleSeconds = positiveOr(props.sampleSeconds, 1);
  const duration = axisSeconds(props.lanes, sampleSeconds, props.durationSeconds);
  const lanes = Arr.map(props.lanes, (lane) =>
    timeSeriesLane(
      { kind: lane.kind, values: lane.values, sampleSeconds, durationSeconds: duration },
      {
        ...defaultLaneFrame,
        width: plotWidth,
        height: laneHeights[lane.kind],
        yTickCount: laneTickCounts[lane.kind],
      },
    ),
  );
  const tops = laneTops(Arr.map(lanes, (lane) => lane.kind));
  const plotBottom = Option.match(Arr.last(lanes), {
    onNone: () => 0,
    onSome: (lane) => (tops[lanes.length - 1] ?? 0) + lane.height,
  });
  const samples = Arr.reduce(props.lanes, 0, (most, lane) => Math.max(most, lane.values.length));
  const slots =
    lanes.length === 0 || duration <= 0 ? 0 : Math.min(MAX_HOVER_SLOTS, Math.max(1, samples));
  return {
    width,
    height: plotBottom + chartLayout.timeAxis,
    plotWidth,
    plotTop: chartLayout.laneTitle,
    plotBottom,
    sampleSeconds,
    duration,
    lanes,
    tops,
    values: Arr.map(props.lanes, (lane) => lane.values),
    samples,
    slots,
    slotWidth: slots === 0 ? 0 : plotWidth / slots,
    xOf: (seconds) =>
      coordinate(
        chartLayout.left + (duration > 0 ? clamp(seconds / duration, 0, 1) : 0) * plotWidth,
      ),
  };
};

/** The samples of lane `index`, or none. */
const laneValues = (frame: ChartFrame, index: number): ReadonlyArray<number | null> =>
  Option.getOrElse(Arr.get(frame.values, index), () => []);

/** The soft olive gradient under the power line, from the top of the lane to its base. */
const powerFill = <M>(h: Html.H<M>) =>
  h.defs(
    h.linearGradient.attrs({ id: POWER_FILL_ID, x1: "0", y1: "0", x2: "0", y2: "1" }).children(
      h.stop.attrs({
        offset: "0",
        "stop-color": palette[seriesColors.power],
        "stop-opacity": POWER_FILL_TOP,
      }),
      h.stop.attrs({
        offset: "1",
        "stop-color": palette[seriesColors.power],
        "stop-opacity": "0",
      }),
    ),
  );

/** The faint olive tint of the time span of each step with a target, through every lane. */
const workColumns = <M>(h: Html.H<M>, frame: ChartFrame, targets: ReadonlyArray<TargetSpan>) =>
  frame.lanes.length === 0
    ? []
    : Arr.map(targets, (target) =>
        h.rect.key(`work-${target.startSeconds}`).attrs({
          x: String(frame.xOf(target.startSeconds)),
          y: String(frame.plotTop),
          width: String(
            Math.max(0, coordinate(frame.xOf(target.endSeconds) - frame.xOf(target.startSeconds))),
          ),
          height: String(Math.max(0, frame.plotBottom - frame.plotTop)),
          fill: palette.olive,
          "fill-opacity": WORK_COLUMN_OPACITY,
          "data-work": String(target.startSeconds),
        }),
      );

/** A vertical line through every lane at `seconds`. */
const verticalLine = <M>(h: Html.H<M>, frame: ChartFrame, seconds: number, opacity: string) =>
  h.line.attrs({
    x1: String(frame.xOf(seconds)),
    y1: String(frame.plotTop),
    x2: String(frame.xOf(seconds)),
    y2: String(frame.plotBottom),
    stroke: palette.ink,
    "stroke-opacity": opacity,
    "stroke-width": "1",
    "shape-rendering": "crispEdges",
  });

/** The step boundaries inside the time axis, each a line through every lane. */
const boundaryLines = <M>(h: Html.H<M>, frame: ChartFrame, boundaries: ReadonlyArray<number>) =>
  Arr.map(
    Arr.filter(boundaries, (seconds) => seconds > 0 && seconds < frame.duration),
    (seconds) =>
      verticalLine(h, frame, seconds, STEP_LINE_OPACITY)
        .key(`boundary-${seconds}`)
        .attr("data-boundary", String(seconds)),
  );

/** The labels of the time axis below the last lane. */
const timeAxis = <M>(h: Html.H<M>, frame: ChartFrame) =>
  frame.lanes.length === 0
    ? []
    : Arr.map(timeTicks(frame.duration, frame.plotWidth, defaultLaneFrame.xTickCount), (tick) =>
        h.g
          .key(`time-${tick.value}`)
          .children(
            label(
              h,
              coordinate(chartLayout.left + tick.position),
              frame.plotBottom + 16,
              tickAnchor(tick.position, frame.plotWidth),
              tick.label,
              false,
            ),
          ),
      );

/** The hovered sample of the chart. */
type HoveredSample = NonNullable<ReturnType<typeof hoveredSample>>;

/** The crosshair at the hovered sample, with a dot on each line that has a value there. */
const crosshair = <M>(h: Html.H<M>, frame: ChartFrame, hover: HoveredSample) =>
  h.g.attrs({ "data-crosshair": String(hover.seconds), "aria-hidden": "true" }).children(
    verticalLine(h, frame, hover.seconds, "0.4"),
    Arr.flatMap(frame.lanes, (lane, index) => {
      const value = sampleAt(laneValues(frame, index), hover.index);
      const y = value === null ? null : laneY(lane, value);
      return y === null
        ? []
        : [
            h.circle.key(lane.kind).attrs({
              cx: String(frame.xOf(hover.seconds)),
              cy: String(coordinate((frame.tops[index] ?? 0) + y)),
              r: lane.kind === "power" ? "3.2" : "2.8",
              fill: palette[seriesColors[lane.kind]],
              stroke: palette.surface,
              "stroke-width": "1.5",
            }),
          ];
    }),
  );

/** The heather of the selected range and of its edges. */
const SELECTION_OPACITY = "0.2";
const SELECTION_EDGE_OPACITY = "0.9";

/**
 * The selected range through every lane: a heather wash with a solid edge
 * at its start and its end, so the range reads apart from the hover line.
 */
const selectionShade = <M>(h: Html.H<M>, frame: ChartFrame, range: ChartRange) => {
  const start = frame.xOf(Math.min(range.startSeconds, range.endSeconds));
  const end = frame.xOf(Math.max(range.startSeconds, range.endSeconds));
  const edge = (x: number, key: string) =>
    h.line.key(key).attrs({
      x1: String(x),
      y1: String(frame.plotTop),
      x2: String(x),
      y2: String(frame.plotBottom),
      stroke: palette.deepHeather,
      "stroke-opacity": SELECTION_EDGE_OPACITY,
      "stroke-width": "1.5",
      "shape-rendering": "crispEdges",
    });
  return h.g
    .attrs({
      "aria-hidden": "true",
      "data-selection": `${range.startSeconds}-${range.endSeconds}`,
    })
    .children(
      h.rect.attrs({
        x: String(start),
        y: String(frame.plotTop),
        width: String(Math.max(1, coordinate(end - start))),
        height: String(Math.max(0, frame.plotBottom - frame.plotTop)),
        fill: palette.heather,
        "fill-opacity": SELECTION_OPACITY,
      }),
      edge(start, "start"),
      edge(end, "end"),
    );
};

/**
 * The transparent hit area of each time slot. A pointer over one, or a tap
 * on it, hovers it. A mouse or pen press starts a range drag, and the slot
 * where the press ends closes it.
 */
const hitSlots = (h: Html.H<typeof ChartMessage.Type>, frame: ChartFrame) =>
  frame.slots === 0
    ? null
    : h.g
        .class("rr-chart-hit")
        .attrs({ "aria-hidden": "true", "data-hover-slots": String(frame.slots) })
        .children(
          Arr.makeBy(frame.slots, (slot) =>
            h.rect
              .key(String(slot))
              .attrs({
                x: String(coordinate(chartLayout.left + slot * frame.slotWidth)),
                y: "0",
                width: String(coordinate(frame.slotWidth + 0.5)),
                height: String(frame.plotBottom),
                fill: "transparent",
                "data-slot": String(slot),
              })
              .on("pointerenter", ChartMessage.Hovered({ slot }))
              .on("pointerdown", ({ pointerType }) =>
                ChartMessage.Pressed({ slot, touch: pointerType === "touch" }),
              )
              .on("pointerup", ChartMessage.Released({ slot })),
          ),
        );

/** The row below the chart: the legend, and the readout of the hovered sample. */
const chartFoot = <M>(
  h: Html.H<M>,
  frame: ChartFrame,
  hover: HoveredSample | null,
  props: typeof TimeSeriesChartProps.Type,
) =>
  h.div.class("rr-chart-foot").children(
    legendView(h, props.legend ?? []),
    h.p
      .class("rr-readout")
      .attrs({ "data-readout": "", "aria-live": "polite" })
      .children(
        hover === null
          ? null
          : readout(
              h,
              stepAt(props.steps ?? [], hover.seconds),
              hover.seconds,
              Arr.map(frame.lanes, (lane, index) =>
                readoutValue(lane.kind, sampleAt(laneValues(frame, index), hover.index)),
              ),
            ),
      ),
  );

/**
 * Power, heart rate and pace over time, one lane per series, with a shared
 * time axis. The step boundaries go through all lanes, the planned target
 * is an olive band behind the power, and a soft olive gradient fills the
 * area under the power line (DESIGN.md).
 *
 * A pointer over the plot shows a crosshair with a dot on each line, and the
 * readout below the chart names the step, the elapsed time and each value.
 * The plot is split into time slots, each a transparent hit area, so the
 * hover needs no measure of the element in the page. A tap on a touch screen
 * reads one slot and keeps it after the finger lifts. On the focused chart
 * the arrow keys, Home and End move the crosshair, and the readout is a live
 * region. The server render draws neither the crosshair nor a readout. The
 * legend sits next to the readout.
 *
 * A mouse or pen drag over the plot selects a time range and emits it to
 * the parent, which shades it through the `selection` prop. Escape on the
 * focused chart clears the hover and asks the parent to clear the range.
 */
export const TimeSeriesChartView = Html.component({
  name: "TimeSeriesChartView",
  props: TimeSeriesChartProps,
  model: ChartModel,
  message: ChartMessage,
  events: ChartEvents,
}).make({
  init: () => ({ hover: null, anchor: null }),
  update: {
    Hovered: ($, { slot }) => {
      const range =
        $.model.anchor === null ? null : slotRange($.model.anchor, slot, chartFrame($.props));
      const next = $.set({ hover: slot, anchor: $.model.anchor });
      return range === null ? next : next.emit(ChartEvents.SelectedRange(range));
    },
    Pressed: ($, { slot, touch }) => $.set({ hover: slot, anchor: touch ? null : slot }),
    Released: ($, { slot }) => {
      const range =
        $.model.anchor === null ? null : slotRange($.model.anchor, slot, chartFrame($.props));
      const next = $.set({ hover: slot, anchor: null });
      return range === null ? next : next.emit(ChartEvents.SelectedRange(range));
    },
    Left: ($, { touch }) => $.set({ hover: touch ? $.model.hover : null, anchor: null }),
    PressedKey: ($, { key, slots }) => {
      const next = $.set({ hover: slotAfterKey($.model.hover, key, slots), anchor: null });
      return key === "Escape" ? next.emit(ChartEvents.ClearedRange()) : next;
    },
  },
  view: (h, model) => {
    const frame = chartFrame(h.props);
    const targets = h.props.targets ?? [];
    const selection = h.props.selection ?? null;
    const hover = hoveredSample(
      model.hover,
      frame.slots,
      frame.duration,
      frame.sampleSeconds,
      frame.samples,
    );
    return h.figure
      .style({ margin: "0", fontFamily: fontStack("sans"), color: colorValue("ink") })
      .children(
        h.figcaption.class("rr-visually-hidden").children(h.props.title),
        h.svg
          .attrs({
            viewBox: `0 0 ${frame.width} ${frame.height}`,
            width: String(frame.width),
            height: String(frame.height),
            role: "img",
            "aria-label": `${h.props.title}: ${Arr.join(
              Arr.map(frame.lanes, (lane) => laneNames[lane.kind]),
              ", ",
            )}`,
            "font-family": fontStack("sans"),
          })
          .style({
            display: "block",
            width: "100%",
            height: "auto",
            fontVariantNumeric: numericFeature,
          })
          .attrs(
            frame.slots === 0
              ? {}
              : { tabindex: "0", "aria-keyshortcuts": "ArrowLeft ArrowRight Home End Escape" },
          )
          .on("pointerleave", (pointer) =>
            ChartMessage.Left({ touch: pointer.pointerType === "touch" }),
          )
          .on(
            "keydown",
            ({ key }) =>
              key === "ArrowLeft" ||
              key === "ArrowRight" ||
              key === "Home" ||
              key === "End" ||
              key === "Escape"
                ? ChartMessage.PressedKey({ key, slots: frame.slots })
                : undefined,
            { preventDefault: true },
          )
          .on("blur", ChartMessage.Left({ touch: false }))
          .children(
            powerFill(h),
            workColumns(h, frame, targets),
            Arr.map(frame.lanes, (lane, index) =>
              LaneView(
                h,
                lane,
                index,
                frame.tops[index] ?? 0,
                laneValues(frame, index),
                frame.sampleSeconds,
                targets,
              ),
            ),
            boundaryLines(h, frame, h.props.boundaries ?? []),
            timeAxis(h, frame),
            // The selection and the hover sit in fixed groups. A new range or
            // hover then does not move the hit slots after them, and a moved
            // slot ends the pointer drag over it.
            h.g
              .attr("data-layer", "selection")
              .children(
                selection === null || frame.lanes.length === 0
                  ? null
                  : selectionShade(h, frame, selection),
              ),
            h.g
              .attr("data-layer", "hover")
              .children(hover === null ? null : crosshair(h, frame, hover)),
            hitSlots(h, frame),
          ),
        chartFoot(h, frame, hover, h.props),
      );
  },
});

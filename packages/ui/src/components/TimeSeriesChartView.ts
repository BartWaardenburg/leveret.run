import { colorValue, fontStack, numericFeature, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clamp, coordinate } from "../geometry/number.ts";
import { type TargetOverlay, type TargetSpan, targetOverlay } from "../geometry/targetBand.ts";
import {
  areaPath,
  clockLabel,
  defaultLaneFrame,
  type Domain,
  type LaneGeometry,
  type LaneKind,
  type LaneUnits,
  type Tick,
  laneUnit,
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

/** One entry of a chart legend. */
export type LegendEntry = typeof LegendEntry.Type;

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
 * shades. A pace lane holds seconds per `distanceUnit`, which is `km` when
 * it is absent, and a power lane and its targets hold `powerUnit`, which is
 * `W` when it is absent. The axis spans at least the samples, so a view that draws a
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
  distanceUnit: Schema.optional(Schema.Literals(["km", "mi"])),
  powerUnit: Schema.optional(Schema.Literals(["W", "% CP"])),
});

/** The place of the plot on the screen, in pixels of the viewport. */
const PlotPlace = Schema.Struct({ left: Schema.Finite, width: Schema.Finite });

/**
 * The range drag. `pointerId` names the pointer that drags: the events of
 * another pointer do not move the range. `slot` is the pressed slot, which
 * captures the pointer. `start` is the place of the press in seconds, not
 * rounded, and `before` is the selection at the press. `selecting` tells if
 * the parent holds a range of this drag.
 */
const Drag = UiSchema.TaggedEnum({
  Idle: {},
  Dragging: {
    pointerId: Schema.Int,
    slot: Schema.Int,
    start: Schema.Finite,
    before: Schema.NullOr(ChartRange),
    selecting: Schema.Boolean,
  },
});

type Drag = typeof Drag.Type;

type Dragging = Extract<Drag, { readonly _tag: "Dragging" }>;

/** A pointer event of a slot: `press`, `move`, `release` or `cancel`, and the pointer at `x` in the viewport. */
const PointerStep = Schema.Struct({
  phase: Schema.Literals(["press", "move", "release", "cancel"]),
  pointerId: Schema.Int,
  slot: Schema.Int,
  x: Schema.Finite,
});

type PointerStep = typeof PointerStep.Type;

/** What the crosshair reads: a time slot under the pointer or the keys, or the exact second of a drag at `x`. */
const Hover = UiSchema.TaggedEnum({
  Slot: { slot: Schema.Int },
  Second: { second: Schema.Finite, x: Schema.Finite },
});

/**
 * The pointer state: what the crosshair reads, or `null` while the pointer
 * is outside the plot, and the range drag.
 * `keyAnchor` is the fixed end of a keyboard range. The server render has no
 * pointer, so it draws no crosshair.
 */
const ChartModel = Schema.Struct({
  hover: Schema.NullOr(Hover),
  drag: Drag,
  keyAnchor: Schema.NullOr(Schema.Int),
});

type ChartModel = typeof ChartModel.Type;

const ChartMessage = UiSchema.TaggedEnum({
  Hovered: { slot: Schema.Int, x: Schema.Finite },
  Pointed: { step: PointerStep },
  Placed: { step: PointerStep, place: Schema.NullOr(PlotPlace) },
  PressedBeside: { pointerId: Schema.Int },
  Left: { touch: Schema.Boolean },
  PressedKey: { key: Schema.String, shift: Schema.Boolean, slots: Schema.Int },
});

/**
 * What the chart tells its parent: a drag over the plot selected a time
 * range, or Escape cleared it. `FinishedRange` follows the last range of a
 * drag when the pointer goes up. The parent owns the selection and gives it
 * back in the `selection` prop.
 */
export const ChartEvents = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
  FinishedRange: {},
});

/** One event of the chart to its parent. */
export type ChartEvents = typeof ChartEvents.Type;

/** The keys that the focused chart takes. Shift with a key that moves selects a range. */
const MOVE_KEYS = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
];
const CHART_KEYS: ReadonlySet<string> = new Set([...MOVE_KEYS, "Escape"]);
const KEY_SHORTCUTS = Arr.join(
  [...MOVE_KEYS, ...Arr.map(MOVE_KEYS, (key) => `Shift+${key}`), "Escape"],
  " ",
);

/** The share of the slots that Page Up and Page Down move over. */
const PAGE_SHARE = 0.1;

/**
 * The slot after a key on the focused chart, as the slider pattern of the
 * ARIA Authoring Practices Guide: Right and Up move one slot on, Left and
 * Down one slot back, Page Up and Page Down a tenth of the slots, and Home
 * and End jump to the ends. Escape clears the hover. Without a hover the
 * slider stands at its start, so a move counts from the first slot. Any other
 * key keeps the slot.
 */
export const slotAfterKey = (current: number | null, key: string, slots: number): number | null => {
  if (slots <= 0) {
    return null;
  }
  const page = Math.max(1, Math.round(slots * PAGE_SHARE));
  const moved = (by: number): number => clamp((current ?? 0) + by, 0, slots - 1);
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return moved(1);
    case "ArrowLeft":
    case "ArrowDown":
      return moved(-1);
    case "PageUp":
      return moved(page);
    case "PageDown":
      return moved(-page);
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

/** The short name of each lane in its micro label. */
const shortNames: Readonly<Record<LaneKind, string>> = { ...laneNames, heartRate: "HR" };

/** The micro label of a lane, at the top left of the lane (Paper: `POWER W`). */
const laneLabel = (kind: LaneKind, units: LaneUnits): string =>
  `${shortNames[kind]} ${laneUnit(kind, units)}`;

/** The units of the lanes: kilometres and watts, unless the props name others. */
const unitsOf = ({
  distanceUnit,
  powerUnit,
}: Pick<typeof TimeSeriesChartProps.Type, "distanceUnit" | "powerUnit">): LaneUnits => ({
  distance: distanceUnit ?? "km",
  power: powerUnit ?? "W",
});

/** The height of each lane, in pixels. Power carries the target, so it is tallest. */
const laneHeights: Readonly<Record<LaneKind, number>> = {
  power: 172,
  heartRate: 76,
  pace: 76,
};

/** The empty space above and below the plot of each lane, in pixels. */
const laneInsets: Readonly<Record<LaneKind, { readonly top: number; readonly bottom: number }>> = {
  power: { top: 18, bottom: 6 },
  heartRate: { top: 14, bottom: 6 },
  pace: { top: 8, bottom: 6 },
};

/** The number of y ticks that each lane aims for: a short lane gets fewer. */
const laneTickCounts: Readonly<Record<LaneKind, number>> = {
  power: 4,
  heartRate: 2,
  pace: 3,
};

/** The y of the micro label of a lane below the top of the lane, in pixels. */
const LANE_LABEL_Y = 14;

/** The layout of the chart, in pixels. */
export const chartLayout = {
  left: 60,
  right: 8,
  timeAxis: 20,
};

/** The most time slots that the hover reads, so the server render stays small. */
const MAX_HOVER_SLOTS = 160;

/** The size of the axis text, in pixels. */
const AXIS_FONT = "11";

/** The dotted grid line of a lane: ink at a low alpha. */
const GRID_STROKE = "rgb(31 29 26 / 13%)";

/** The step lines through every lane: ink at a low alpha. */
const STEP_LINE_STROKE = "rgb(31 29 26 / 16%)";

/** The olive of a target band and of its edges. */
const BAND_FILL = "rgb(86 99 63 / 13%)";
const BAND_EDGE = "rgb(86 99 63 / 60%)";

/** The deep heather wash under the heart rate line. */
const HEART_RATE_FILL = "rgb(125 68 112 / 7%)";

/** The olive tint of the time span of a step with a target, through every lane. */
const WORK_COLUMN_FILL = "rgb(86 99 63 / 4.5%)";

/** The colour of the line of each series: power is ink, the target is olive. */
const LINE_COLORS: Readonly<Record<LaneKind, string>> = {
  power: palette.ink,
  heartRate: palette.deepHeather,
  pace: palette.ochre,
};

/** The stroke width of the line of each series. */
const LINE_WIDTHS: Readonly<Record<LaneKind, string>> = {
  power: "1.35",
  heartRate: "1.25",
  pace: "1.35",
};

/**
 * The opacity of the line of each series. Every series is solid; the lanes
 * keep heart rate apart from the deep heather line over the target.
 */
export const seriesOpacities: Readonly<Record<LaneKind, string>> = {
  power: "1",
  heartRate: "1",
  pace: "1",
};

/** The total height of a lane: its plot and its insets. */
const laneSpan = (kind: LaneKind): number => laneHeights[kind];

/** The top of each lane: the lanes stack without a gap. */
const laneTops = (kinds: ReadonlyArray<LaneKind>): ReadonlyArray<number> =>
  Arr.map(kinds, (_, index) =>
    Arr.reduce(Arr.take(kinds, index), 0, (total, kind) => total + laneSpan(kind)),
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
      fill: palette.label,
      "font-size": AXIS_FONT,
      "font-weight": title ? "600" : undefined,
      "letter-spacing": title ? "0.08em" : undefined,
    })
    .children(title ? Str.toUpperCase(text) : text);

/** The dotted grid line of a lane at a tick. */
const gridLine = <M>(h: Html.H<M>, width: number, y: number) =>
  h.line.attrs({
    x1: "0",
    y1: String(y),
    x2: String(width),
    y2: String(y),
    stroke: GRID_STROKE,
    "stroke-dasharray": "1 3",
  });

/** The y grid of a lane: a dotted line and a label at each tick inside the plot. */
const laneGrid = <M>(h: Html.H<M>, lane: LaneGeometry) =>
  Arr.map(
    Arr.filter(lane.yTicks, (tick) => tick.position > 0.5 && tick.position < lane.height - 0.5),
    (tick) =>
      h.g
        .key(String(tick.value))
        .children(
          gridLine(h, lane.width, tick.position),
          label(h, -8, coordinate(tick.position + 4), "end", tick.label, false),
        ),
  );

/** The target bands of a lane, each with a thin olive line on its top and bottom edge. */
const targetBands = <M>(h: Html.H<M>, overlay: TargetOverlay) =>
  h.g.attr("data-targets", String(overlay.bands.length)).children(
    Arr.map(overlay.bands, (band) =>
      h.g.key(`band-${band.startSeconds}`).children(
        h.rect.attrs({
          x: String(band.x),
          y: String(band.y),
          width: String(band.width),
          height: String(band.height),
          fill: BAND_FILL,
          "data-target": String(band.startSeconds),
        }),
        Arr.map([band.y, coordinate(band.y + band.height)], (y) =>
          h.line.key(String(y)).attrs({
            x1: String(band.x),
            y1: String(y),
            x2: String(coordinate(band.x + band.width)),
            y2: String(y),
            stroke: BAND_EDGE,
            "stroke-width": "0.75",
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
        stroke: LINE_COLORS[lane.kind],
        "stroke-width": LINE_WIDTHS[lane.kind],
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
        "stroke-width": side === "over" ? "1.7" : "1.6",
        "stroke-dasharray": side === "over" ? undefined : "3 2.2",
        "stroke-linejoin": "round",
        "stroke-linecap": side === "over" ? "round" : undefined,
        "data-side": side,
      });

/** `true` when each sample has the same value, so an area under the line is one block. */
const isFlat = (values: ReadonlyArray<number | null>): boolean =>
  Arr.dedupe(Arr.filter(values, (value) => value !== null)).length <= 1;

/** The range of all targets, or `null` without a target. */
const targetReach = (targets: ReadonlyArray<TargetSpan>): Domain | null =>
  Arr.reduce(targets, null, (reach: Domain | null, { max, min }) => ({
    min: Math.min(reach?.min ?? min, min),
    max: Math.max(reach?.max ?? max, max),
  }));

/**
 * One lane: the micro label, the dotted grid, the wash under the heart
 * rate, the target bands behind the line, the measured line, the over and
 * under lines on top of it, and the border line at the foot of the lane.
 */
const LaneView = <M>(
  h: Html.H<M>,
  lane: LaneGeometry,
  index: number,
  top: number,
  values: ReadonlyArray<number | null>,
  sampleSeconds: number,
  targets: ReadonlyArray<TargetSpan>,
  units: LaneUnits,
) => {
  const overlay =
    lane.kind === "power" && targets.length > 0
      ? targetOverlay(lane, values, sampleSeconds, targets)
      : null;
  const area =
    lane.kind === "heartRate" && !isFlat(values) ? areaPath(lane.segments, lane.height) : "";
  const inset = laneInsets[lane.kind];
  return h.g
    .key(`${lane.kind}-${index}`)
    .attrs({ transform: `translate(${chartLayout.left} ${top})`, "data-lane": lane.kind })
    .children(
      label(h, -chartLayout.left, LANE_LABEL_Y, "start", laneLabel(lane.kind, units), true),
      h.g
        .attr("transform", `translate(0 ${inset.top})`)
        .children(
          laneGrid(h, lane),
          area === ""
            ? null
            : h.path.attrs({ d: area, fill: HEART_RATE_FILL, "data-area": lane.kind }),
          overlay === null ? null : targetBands(h, overlay),
          measuredLine(h, lane),
          overlay === null ? null : sideLine(h, overlay.over, "over"),
          overlay === null ? null : sideLine(h, overlay.under, "under"),
        ),
      h.line.attrs({
        x1: "0",
        y1: String(laneSpan(lane.kind)),
        x2: String(lane.width),
        y2: String(laneSpan(lane.kind)),
        stroke: palette.border,
      }),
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
 * The index of the sample at a time. The last sample also covers the interval
 * after it, because an axis of 600 s has its last sample at 599 s. A later
 * time has an index without a sample, so it reads as no data.
 */
const sampleIndexAt = (seconds: number, sampleSeconds: number, samples: number): number => {
  const index = Math.max(0, Math.round(seconds / sampleSeconds));
  return index === samples ? samples - 1 : index;
};

/**
 * The time under the hovered slot and the index of its sample, or `null`
 * without a hover. The first slot is the start of the time axis and the last
 * slot is its end, as for a drag. The slots between spread evenly over the
 * axis, each snapped to the nearest sample time.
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
  const seconds =
    slot === slots - 1
      ? duration
      : Math.round((slot / (slots - 1)) * (duration / sampleSeconds)) * sampleSeconds;
  return { index: sampleIndexAt(seconds, sampleSeconds, samples), seconds };
};

/**
 * The time range between two slots of a keyboard range, in seconds from the
 * start: from the sample of the earlier slot to the sample of the later
 * slot, in either direction. `null` when the slots read one sample.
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

/** A value of a lane without its unit: a clock for a pace, and else a whole number. */
const laneNumber = (kind: LaneKind, value: number): string =>
  kind === "pace" ? clockLabel(value) : String(Math.round(value));

/** The text of one value of a lane in the hover readout. */
const readoutValue = (kind: LaneKind, value: number | null, units: LaneUnits): string => {
  const unit = laneUnit(kind, units);
  if (value === null) {
    return `- ${unit}`;
  }
  return `${laneNumber(kind, value)} ${unit}`;
};

/** The value of a lane as a sentence part, such as `Power 250 W`. */
const spokenValue = (kind: LaneKind, value: number | null, units: LaneUnits): string =>
  `${laneNames[kind]} ${value === null ? "no data" : readoutValue(kind, value, units)}`;

/** The mark of one legend entry, in its colour (Paper: a 14 px band, line or dashed line). */
const legendMark = <M>(h: Html.H<M>, entry: LegendEntry) =>
  h.svg.attrs({ viewBox: "0 0 14 8", width: "14", height: "8", "aria-hidden": "true" }).children(
    entry.mark === "band"
      ? [
          h.rect.key("fill").attrs({ x: "0", y: "0", width: "14", height: "8", fill: BAND_FILL }),
          h.line.key("top").attrs({
            x1: "0",
            y1: "0.4",
            x2: "14",
            y2: "0.4",
            stroke: BAND_EDGE,
            "stroke-width": "0.75",
          }),
          h.line.key("bottom").attrs({
            x1: "0",
            y1: "7.6",
            x2: "14",
            y2: "7.6",
            stroke: BAND_EDGE,
            "stroke-width": "0.75",
          }),
        ]
      : h.line.attrs({
          x1: "0",
          y1: "4",
          x2: "14",
          y2: "4",
          stroke: entry.color,
          "stroke-opacity": entry.opacity,
          "stroke-width": "2",
          "stroke-dasharray": entry.mark === "dashed" ? "3 2.2" : undefined,
        }),
  );

/** The legend of a chart: a micro label after each mark, or nothing without entries. */
export const chartLegend = <M>(
  h: Html.H<M>,
  entries: ReadonlyArray<LegendEntry>,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> | null =>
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
 * The hover readout, as the dark tag of the Paper chart: the elapsed time,
 * the step, and the value of each lane. The tag separates its parts with a
 * gap. A hidden comma between the parts makes a screen reader read each part
 * on its own. The chart is a slider that tells the same values, so the
 * readout is no live region: it would speak at each move of the pointer.
 */
const readout = <M>(
  h: Html.H<M>,
  step: string | null,
  seconds: number,
  values: ReadonlyArray<string>,
) => {
  const separator = (key: string) =>
    h.span.key(`comma-${key}`).class("rr-visually-hidden").children(", ");
  return h.span
    .class("rr-readout-tag")
    .children(
      h.b.key("time").children(clockLabel(seconds)),
      step === null ? null : separator("step"),
      step === null ? null : h.span.key("step").class("rr-readout-step").children(step),
      ...Arr.flatMap(values, (value, index) => [
        separator(String(index)),
        h.b.key(`value-${index}`).children(value),
      ]),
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
      {
        kind: lane.kind,
        values: lane.values,
        sampleSeconds,
        durationSeconds: duration,
        powerUnit: props.powerUnit,
        reach: lane.kind === "power" ? targetReach(props.targets ?? []) : null,
      },
      {
        ...defaultLaneFrame,
        width: plotWidth,
        height: laneHeights[lane.kind] - laneInsets[lane.kind].top - laneInsets[lane.kind].bottom,
        yTickCount: laneTickCounts[lane.kind],
      },
    ),
  );
  const tops = laneTops(Arr.map(lanes, (lane) => lane.kind));
  const plotBottom = Option.match(Arr.last(lanes), {
    onNone: () => 0,
    onSome: (lane) => (tops[lanes.length - 1] ?? 0) + laneSpan(lane.kind),
  });
  const samples = Arr.reduce(props.lanes, 0, (most, lane) => Math.max(most, lane.values.length));
  const slots =
    samples === 0 || duration <= 0 ? 0 : Math.min(MAX_HOVER_SLOTS, Math.max(2, samples));
  return {
    width,
    height: plotBottom + chartLayout.timeAxis,
    plotWidth,
    plotTop: 0,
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
          fill: WORK_COLUMN_FILL,
          "data-work": String(target.startSeconds),
        }),
      );

/** A vertical line through every lane at `seconds`. */
const verticalLine = <M>(
  h: Html.H<M>,
  frame: ChartFrame,
  seconds: number,
  stroke: string,
  width: string,
) =>
  h.line.attrs({
    x1: String(frame.xOf(seconds)),
    y1: String(frame.plotTop),
    x2: String(frame.xOf(seconds)),
    y2: String(frame.plotBottom),
    stroke,
    "stroke-width": width,
  });

/** The step boundaries inside the time axis, each a line through every lane. */
const boundaryLines = <M>(h: Html.H<M>, frame: ChartFrame, boundaries: ReadonlyArray<number>) =>
  Arr.map(
    Arr.filter(boundaries, (seconds) => seconds > 0 && seconds < frame.duration),
    (seconds) =>
      verticalLine(h, frame, seconds, STEP_LINE_STROKE, "0.75")
        .key(`boundary-${seconds}`)
        .attr("data-boundary", String(seconds)),
  );

/** Seconds per minute. */
const MINUTE = 60;

/** The most intervals between two labelled time ticks. */
const AXIS_TICKS = 8;

/** The steps of a time axis in whole minutes, as the Paper chart labels them. */
const MINUTE_STEPS = [1, 2, 3, 5, 6, 10, 15, 20, 30, 60, 120];

/**
 * The labelled time ticks: whole minutes for a run of four minutes or more,
 * at the smallest step that gives at most `AXIS_TICKS` intervals, otherwise
 * the clock ticks of the lane geometry.
 */
const axisTicks = (duration: number, plotWidth: number): ReadonlyArray<Tick> => {
  const minutes = duration / MINUTE;
  const step = Arr.findFirst(MINUTE_STEPS, (candidate) => minutes / candidate <= AXIS_TICKS);
  if (minutes < 4 || Option.isNone(step)) {
    return timeTicks(duration, plotWidth, AXIS_TICKS + 1);
  }
  const seconds = step.value * MINUTE;
  return Arr.makeBy(Math.floor(duration / seconds) + 1, (index) => ({
    value: index * seconds,
    position: coordinate(((index * seconds) / duration) * plotWidth),
    label: clockLabel(index * seconds),
  }));
};

/**
 * The time axis below the last lane: a long tick and a label at each major
 * tick, and short ticks between them. When every major tick is a whole
 * minute, the labels are minutes and the last one says `MIN`, as in Paper.
 */
const timeAxis = <M>(h: Html.H<M>, frame: ChartFrame) => {
  if (frame.lanes.length === 0) {
    return [];
  }
  const ticks = axisTicks(frame.duration, frame.plotWidth);
  const step = Option.match(Arr.get(ticks, 1), { onNone: () => 0, onSome: (tick) => tick.value });
  const minutes = step > 0 && step % MINUTE === 0;
  const parts = step > 0 && step % (6 * MINUTE) === 0 ? 6 : 5;
  const y = frame.plotBottom;
  const tickLine = (x: number, long: boolean, key: string) =>
    h.line.key(key).attrs({
      x1: String(x),
      y1: String(y),
      x2: String(x),
      y2: String(y + (long ? 5 : 2.5)),
      stroke: long ? palette.label : palette.tick,
      "stroke-width": "0.75",
    });
  const minor =
    step === 0 || frame.duration <= 0
      ? []
      : Arr.flatMap(
          Arr.makeBy(Math.floor(frame.duration / (step / parts)) + 1, (index) => index),
          (index) =>
            index % parts === 0
              ? []
              : [tickLine(frame.xOf((index * step) / parts), false, `minor-${index}`)],
        );
  return [
    ...minor,
    ...Arr.map(ticks, (tick, index) => {
      const last = index === ticks.length - 1;
      const text = minutes
        ? `${tick.value / MINUTE}${last && index > 0 ? " MIN" : ""}`
        : tick.label;
      return h.g.key(`time-${tick.value}`).children(
        tickLine(coordinate(chartLayout.left + tick.position), true, "tick"),
        h.svgText
          .attrs({
            x: String(coordinate(chartLayout.left + tick.position)),
            y: String(y + 18),
            "text-anchor": tickAnchor(tick.position, frame.plotWidth),
            fill: palette.label,
            "font-size": AXIS_FONT,
            "letter-spacing": "0.06em",
          })
          .children(text),
      );
    }),
  ];
};

/** The hovered sample of the chart. */
type HoveredSample = NonNullable<ReturnType<typeof hoveredSample>>;

/** The crosshair at the hovered sample, with a ring on each line that has a value there. */
const crosshair = <M>(h: Html.H<M>, frame: ChartFrame, hover: HoveredSample) =>
  h.g.attrs({ "data-crosshair": String(hover.seconds), "aria-hidden": "true" }).children(
    verticalLine(h, frame, hover.seconds, palette.ink, "1"),
    Arr.flatMap(frame.lanes, (lane, index) => {
      const value = sampleAt(laneValues(frame, index), hover.index);
      const y = value === null ? null : laneY(lane, value);
      return y === null
        ? []
        : [
            h.circle.key(lane.kind).attrs({
              cx: String(frame.xOf(hover.seconds)),
              cy: String(coordinate((frame.tops[index] ?? 0) + laneInsets[lane.kind].top + y)),
              r: "3.2",
              fill: palette.surface,
              stroke: LINE_COLORS[lane.kind],
              "stroke-width": "1.6",
            }),
          ];
    }),
  );

/** The olive wash of the selected range. */
const SELECTION_FILL = "rgb(86 99 63 / 18%)";

/**
 * The selected range through every lane, as the Paper range inspector
 * draws it: an olive wash with a deep olive edge and a round handle at its
 * start and its end, so the range reads apart from the hover line.
 */
const selectionShade = <M>(h: Html.H<M>, frame: ChartFrame, range: ChartRange) => {
  const start = frame.xOf(Math.min(range.startSeconds, range.endSeconds));
  const end = frame.xOf(Math.max(range.startSeconds, range.endSeconds));
  const middle = coordinate((frame.plotTop + frame.plotBottom) / 2);
  const edge = (x: number, key: string) =>
    h.g.key(key).children(
      h.line.attrs({
        x1: String(x),
        y1: String(frame.plotTop),
        x2: String(x),
        y2: String(frame.plotBottom),
        stroke: palette.deepOlive,
        "stroke-width": "1.5",
      }),
      h.circle.attrs({
        cx: String(x),
        cy: String(middle),
        r: "4",
        fill: palette.surface,
        stroke: palette.deepOlive,
        "stroke-width": "1.5",
      }),
    );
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
        fill: SELECTION_FILL,
      }),
      edge(start, "start"),
      edge(end, "end"),
    );
};

/** The drawing of the chart, which a press measures. */
const CHART_REF = Html.ref("TimeSeriesChart", "svg");

/** The place of the plot of a chart whose drawing has the box `rect` on the screen. */
const plotPlace = (
  frame: ChartFrame,
  rect: Option.Option<Html.Rect>,
): typeof PlotPlace.Type | null => {
  const { left, width } = Option.getOrElse(rect, () => ({ left: 0, width: 0 }));
  const scale = frame.width > 0 ? width / frame.width : 0;
  return scale > 0 && frame.plotWidth > 0 && frame.duration > 0
    ? { left: left + chartLayout.left * scale, width: frame.plotWidth * scale }
    : null;
};

/** The time at `x` in the viewport, in seconds. A point beside the plot gives the start or the end. */
const timeAtX = (place: typeof PlotPlace.Type, x: number, duration: number): number =>
  clamp(((x - place.left) / place.width) * duration, 0, duration);

/** The movement of a pointer that a press allows before it is a drag, in pixels. */
const DRAG_SLOP = 4;

/** The range of a drag to `x`, or `null` while the pointer is at its start. */
const dragRange = (
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): ChartRange | null => {
  const startX = place.left + (drag.start / duration) * place.width;
  if (Math.abs(x - startX) < DRAG_SLOP) {
    return null;
  }
  const from = Math.round(drag.start);
  const to = Math.round(timeAtX(place, x, duration));
  return from === to ? null : { startSeconds: Math.min(from, to), endSeconds: Math.max(from, to) };
};

/** The model after a pointer step, and what the parent hears of it. */
interface DragResult {
  readonly model: ChartModel;
  readonly events: ReadonlyArray<ChartEvents>;
}

/** The event that gives the parent the selection from before a drag, when it holds a range of that drag. */
const undoDrag = (drag: Dragging): ReadonlyArray<ChartEvents> => {
  if (!drag.selecting) {
    return [];
  }
  return [
    drag.before === null ? ChartEvents.ClearedRange() : ChartEvents.SelectedRange(drag.before),
  ];
};

/** The end of a drag that selects nothing: the parent gets the selection from before it. */
const cancelDrag = (drag: Dragging): DragResult => ({
  model: { hover: null, drag: Drag.Idle(), keyAnchor: null },
  events: undoDrag(drag),
});

/** The drag with its pointer at `x`. */
const followDrag = (
  model: ChartModel,
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): DragResult => {
  const range = dragRange(drag, place, x, duration);
  return range === null
    ? {
        model: {
          ...model,
          hover: Hover.Slot({ slot: drag.slot }),
          drag: { ...drag, selecting: false },
        },
        events: undoDrag(drag),
      }
    : {
        model: {
          ...model,
          hover: Hover.Second({ second: Math.round(timeAtX(place, x, duration)), x }),
          drag: { ...drag, selecting: true },
        },
        events: [ChartEvents.SelectedRange(range)],
      };
};

/** A press on the plot without a drag of another pointer: a drag starts at `x`. */
const startDrag = (
  drag: Drag,
  step: PointerStep,
  place: typeof PlotPlace.Type,
  duration: number,
  selection: ChartRange | null,
): DragResult => {
  // A press of the pointer that drags means that the page did not get its release.
  const lost = drag._tag === "Dragging" && drag.selecting ? drag : null;
  return {
    model: {
      hover: Hover.Slot({ slot: step.slot }),
      drag: Drag.Dragging({
        pointerId: step.pointerId,
        slot: step.slot,
        start: timeAtX(place, step.x, duration),
        before: lost === null ? selection : lost.before,
        selecting: false,
      }),
      keyAnchor: null,
    },
    events: lost === null ? [] : undoDrag(lost),
  };
};

/** The end of a drag at `x`. A drag that selected a range tells the parent that the range is final. */
const releaseDrag = (
  model: ChartModel,
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): DragResult => {
  const end = followDrag(model, drag, place, x, duration);
  const selected = end.model.hover?._tag === "Second";
  return {
    model: { ...end.model, drag: Drag.Idle() },
    events: selected ? [...end.events, ChartEvents.FinishedRange()] : end.events,
  };
};

/** The press of a pointer without a drag of another pointer. A chart without a measure reads the slot only. */
const pressPlot = (
  model: ChartModel,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
  selection: ChartRange | null,
): DragResult =>
  place === null
    ? {
        model: { hover: Hover.Slot({ slot: step.slot }), drag: Drag.Idle(), keyAnchor: null },
        events: model.drag._tag === "Dragging" ? undoDrag(model.drag) : [],
      }
    : startDrag(model.drag, step, place, duration, selection);

/** The move, the release or the cancel of the pointer that drags. */
const moveDrag = (
  model: ChartModel,
  drag: Dragging,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
): DragResult => {
  if (step.phase === "cancel" || place === null) {
    return cancelDrag(drag);
  }
  return step.phase === "move"
    ? followDrag(model, drag, place, step.x, duration)
    : releaseDrag(model, drag, place, step.x, duration);
};

/** Tells if the drag belongs to another pointer. */
const isOtherDrag = (drag: Drag, pointerId: number): drag is Dragging =>
  drag._tag === "Dragging" && drag.pointerId !== pointerId;

/**
 * The model after a pointer step with the plot at `place`. During a drag the
 * press of another pointer cancels the drag, because two fingers zoom the
 * page. The chart ignores the other steps of that pointer.
 */
const pointerStep = (
  model: ChartModel,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
  selection: ChartRange | null,
): DragResult => {
  const drag = model.drag;
  if (isOtherDrag(drag, step.pointerId)) {
    return step.phase === "press" ? cancelDrag(drag) : { model, events: [] };
  }
  if (step.phase === "press") {
    return pressPlot(model, step, place, duration, selection);
  }
  return drag._tag === "Idle"
    ? { model, events: [] }
    : moveDrag(model, drag, step, place, duration);
};

/**
 * Tells if the pointer enters a slot at the place where its drag ended. The
 * browser sends this event when the pressed slot releases the pointer. The
 * crosshair keeps the exact second of the drag then.
 */
const isDragEnd = (hover: typeof Hover.Type | null, x: number): boolean =>
  hover !== null && hover._tag === "Second" && hover.x === x;

/** The sample that the crosshair reads. */
const crosshairSample = (
  frame: ChartFrame,
  hover: typeof Hover.Type | null,
): ReturnType<typeof hoveredSample> => {
  if (hover === null || frame.samples === 0) {
    return null;
  }
  if (hover._tag === "Slot") {
    return hoveredSample(
      hover.slot,
      frame.slots,
      frame.duration,
      frame.sampleSeconds,
      frame.samples,
    );
  }
  return {
    index: sampleIndexAt(hover.second, frame.sampleSeconds, frame.samples),
    seconds: hover.second,
  };
};

/** The slot of the crosshair, from which the keys move on. */
const crosshairSlot = (frame: ChartFrame, hover: typeof Hover.Type | null): number | null =>
  hover === null
    ? null
    : hover._tag === "Slot"
      ? hover.slot
      : Math.round((hover.second / frame.duration) * Math.max(0, frame.slots - 1));

/** What the parent hears of a keyboard range: the range, or a clear when an earlier one shrinks to nothing. */
const keyRangeEvent = (anchor: number | null, range: ChartRange | null): ChartEvents | null => {
  if (range !== null) {
    return ChartEvents.SelectedRange(range);
  }
  return anchor === null ? null : ChartEvents.ClearedRange();
};

/** The message of a pointer event of a slot. */
const pointed = (
  phase: PointerStep["phase"],
  slot: number,
  { pointerId, x }: Html.PointerPayload,
) => ChartMessage.Pointed({ step: { phase, pointerId, slot, x } });

/**
 * The transparent area under the time slots. It takes each press beside the
 * plot, for example on the time axis, so a second pointer there also cancels
 * the drag.
 */
const besideArea = (h: Html.H<typeof ChartMessage.Type>, frame: ChartFrame) =>
  frame.slots === 0
    ? null
    : h.rect
        .attrs({
          "aria-hidden": "true",
          x: "0",
          y: "0",
          width: String(frame.width),
          height: String(frame.height),
          fill: "transparent",
          "data-beside": "",
        })
        .on("pointerdown", ({ pointerId }) => ChartMessage.PressedBeside({ pointerId }));

/**
 * The transparent hit area of each time slot. A pointer over one, or a tap
 * on it, hovers it. A press with the main button or a finger starts a range
 * drag. The pressed slot captures the pointer, so it gets each move and the
 * release of the drag, also when the pointer is outside the chart.
 */
const hitSlots = (h: Html.H<typeof ChartMessage.Type>, frame: ChartFrame, drag: Drag) =>
  frame.slots === 0
    ? null
    : h.g
        .class("rr-chart-hit")
        .attrs({ "aria-hidden": "true", "data-hover-slots": String(frame.slots) })
        .children(
          Arr.makeBy(frame.slots, (slot) => {
            const hit = h.rect
              .key(String(slot))
              .attrs({
                x: String(coordinate(chartLayout.left + slot * frame.slotWidth)),
                y: "0",
                width: String(coordinate(frame.slotWidth + 0.5)),
                height: String(frame.plotBottom),
                fill: "transparent",
                "data-slot": String(slot),
              })
              .on("pointerenter", ({ x }) => ChartMessage.Hovered({ slot, x }))
              .on(
                "pointerdown",
                (pointer) =>
                  pointer.button === 0 || isOtherDrag(drag, pointer.pointerId)
                    ? pointed("press", slot, pointer)
                    : undefined,
                { capturePointer: true },
              )
              .on("pointerup", (pointer) => pointed("release", slot, pointer))
              .on("pointercancel", (pointer) => pointed("cancel", slot, pointer));
            return drag._tag === "Dragging" && slot === drag.slot
              ? hit.on("pointermove", (pointer) => pointed("move", slot, pointer))
              : hit;
          }),
        );

/**
 * The place of the hover readout: right of the crosshair in the left 70 %
 * of the plot, else left of it. No place without a hover.
 */
const readoutPlace = (
  frame: ChartFrame,
  hover: HoveredSample | null,
): {
  readonly side: "left" | "right" | undefined;
  readonly style: { readonly left?: string; readonly right?: string };
} => {
  if (hover === null || frame.width <= 0) {
    return { side: undefined, style: {} };
  }
  const share = (frame.xOf(hover.seconds) / frame.width) * 100;
  return share < 70
    ? { side: "right", style: { left: `calc(${coordinate(share)}% + 10px)` } }
    : { side: "left", style: { right: `calc(${coordinate(100 - share)}% + 10px)` } };
};

/** The words for the time at the crosshair, its step and its values, and for the selected range. */
const valueText = (
  frame: ChartFrame,
  hover: HoveredSample | null,
  props: typeof TimeSeriesChartProps.Type,
): string => {
  const step = hover === null ? null : stepAt(props.steps ?? [], hover.seconds);
  const selection = props.selection ?? null;
  return Arr.join(
    [
      ...(hover === null
        ? ["No time chosen"]
        : [
            clockLabel(hover.seconds),
            ...(step === null ? [] : [step]),
            ...Arr.map(frame.lanes, (lane, index) =>
              spokenValue(
                lane.kind,
                sampleAt(laneValues(frame, index), hover.index),
                unitsOf(props),
              ),
            ),
          ]),
      ...(selection === null
        ? []
        : [
            `selected ${clockLabel(selection.startSeconds)} to ${clockLabel(selection.endSeconds)}`,
          ]),
    ],
    ", ",
  );
};

/**
 * The role and the value of the drawing for assistive technology. The keys
 * move the crosshair over the time, so a chart with samples is a slider.
 */
const chartSemantics = (
  frame: ChartFrame,
  hover: HoveredSample | null,
  props: typeof TimeSeriesChartProps.Type,
): Readonly<Record<string, string>> =>
  frame.slots === 0
    ? { role: "img" }
    : {
        role: "slider",
        class: "rr-chart-select",
        tabindex: "0",
        "aria-valuemin": "0",
        "aria-valuemax": String(Math.round(frame.duration)),
        "aria-valuenow": String(Math.round(hover?.seconds ?? 0)),
        "aria-valuetext": valueText(frame, hover, props),
        "aria-keyshortcuts": KEY_SHORTCUTS,
      };

/** The values at each labelled time of the axis, as a table for assistive technology. */
const valuesTable = <M>(
  h: Html.H<M>,
  frame: ChartFrame,
  props: typeof TimeSeriesChartProps.Type,
) => {
  const units = unitsOf(props);
  return frame.slots === 0
    ? null
    : h.div
        .key("values")
        .class("rr-visually-hidden")
        .children(
          h.table.attr("aria-label", props.title).children(
            h.thead(
              h.tr(
                h.th.attr("scope", "col").children("Time"),
                Arr.map(frame.lanes, (lane, index) =>
                  h.th
                    .key(String(index))
                    .attr("scope", "col")
                    .children(`${laneNames[lane.kind]} ${laneUnit(lane.kind, units)}`),
                ),
              ),
            ),
            h.tbody(
              Arr.map(axisTicks(frame.duration, frame.plotWidth), (tick) => {
                const sample = sampleIndexAt(tick.value, frame.sampleSeconds, frame.samples);
                return h.tr.key(String(tick.value)).children(
                  h.th.attr("scope", "row").children(clockLabel(tick.value)),
                  Arr.map(frame.lanes, (lane, index) => {
                    const value = sampleAt(laneValues(frame, index), sample);
                    return h.td
                      .key(String(index))
                      .children(value === null ? "No data" : laneNumber(lane.kind, value));
                  }),
                );
              }),
            ),
          ),
        );
};

/**
 * The hover readout: a dark tag at the top of the crosshair, on the side of
 * the crosshair with the most room. It stays in the tree without a hover,
 * and the legend sits below the chart.
 */
const chartFoot = <M>(
  h: Html.H<M>,
  frame: ChartFrame,
  hover: HoveredSample | null,
  props: typeof TimeSeriesChartProps.Type,
) => {
  const place = readoutPlace(frame, hover);
  return [
    h.p
      .key("readout")
      .class("rr-readout")
      .attrs({ "data-readout": "", "data-side": place.side })
      .style({ ...place.style, pointerEvents: "none" })
      .children(
        hover === null
          ? null
          : readout(
              h,
              stepAt(props.steps ?? [], hover.seconds),
              hover.seconds,
              Arr.map(frame.lanes, (lane, index) =>
                readoutValue(
                  lane.kind,
                  sampleAt(laneValues(frame, index), hover.index),
                  unitsOf(props),
                ),
              ),
            ),
      ),
    h.div.key("legend").children(chartLegend(h, props.legend ?? [])),
  ];
};

/**
 * Power, heart rate and pace over time, one lane per series, with a shared
 * time axis. The step boundaries go through all lanes, the planned target
 * is an olive band behind the power, and a light area fills the space under
 * the heart rate line (Paper run review).
 *
 * A pointer over the plot shows a crosshair with a dot on each line, and the
 * readout below the chart names the step, the elapsed time and each value.
 * The plot is split into time slots, each a transparent hit area, so the
 * hover needs no measure of the element in the page. Each step of a drag
 * measures it, so a drag stays exact when the chart changes its size or scrolls.
 * A tap on a touch screen reads one slot and keeps it after the finger lifts. On the focused chart
 * the arrow keys, Page Up, Page Down, Home and End move the crosshair. For a screen reader the
 * chart is a slider over the time that tells the values at the crosshair, and
 * a hidden table holds the values at the times of the axis. The server
 * render draws neither the crosshair nor a readout. The legend, when the
 * chart has one, sits below the chart.
 *
 * A drag over the plot selects a time range and emits it to the parent,
 * which shades it through the `selection` prop. The ends are the whole
 * seconds under the pointer, and the crosshair reads the same second. The
 * drag goes on while the pointer is outside the chart, and ends at the
 * release. A pointer beside the plot reads the first or the last second. A
 * cancelled drag, and a drag that ends at its start, give the selection from
 * before the drag back. The press of a second pointer anywhere on the
 * drawing cancels the drag. A horizontal drag of a finger
 * selects, and a vertical one scrolls the page. A parent that scrolls the
 * chart sideways gives the horizontal drag to the browser with `touch-action`
 * on `.rr-chart-select`. Escape on the
 * focused chart clears the hover and asks the parent to clear the range.
 * Shift with a key that moves the crosshair selects a range from the keyboard:
 * the crosshair slot before the first Shift move is one end, and the
 * crosshair is the other end. The readout lets the pointer pass through, so
 * a drag over the readout still selects a range.
 */
export const TimeSeriesChartView = Html.component({
  name: "TimeSeriesChartView",
  props: TimeSeriesChartProps,
  model: ChartModel,
  message: ChartMessage,
  events: ChartEvents,
}).make({
  init: () => ({ hover: null, drag: Drag.Idle(), keyAnchor: null }),
  update: {
    Hovered: ($, { slot, x }) =>
      $.set(
        $.model.drag._tag === "Dragging" || isDragEnd($.model.hover, x)
          ? $.model
          : { ...$.model, hover: Hover.Slot({ slot }) },
      ),
    // The chart can change its size or scroll during a drag, so each step reads its place again.
    Pointed: ($, { step }) =>
      $.run(
        HtmlCommand.measure(CHART_REF, (rect) =>
          ChartMessage.Placed({ step, place: plotPlace(chartFrame($.props), rect) }),
        ),
      ),
    Placed: ($, { step, place }) => {
      const next = pointerStep(
        $.model,
        step,
        place,
        chartFrame($.props).duration,
        $.props.selection ?? null,
      );
      return $.set(next.model).emit(...next.events);
    },
    PressedBeside: ($, { pointerId }) => {
      if (!isOtherDrag($.model.drag, pointerId)) {
        return $.set($.model);
      }
      const next = cancelDrag($.model.drag);
      return $.set(next.model).emit(...next.events);
    },
    Left: ($, { touch }) =>
      $.set(
        $.model.drag._tag === "Idle"
          ? { hover: touch ? $.model.hover : null, drag: $.model.drag, keyAnchor: null }
          : $.model,
      ),
    PressedKey: ($, { key, shift, slots }) => {
      const frame = chartFrame($.props);
      const current = crosshairSlot(frame, $.model.hover);
      const slot = slotAfterKey(current, key, slots);
      const hover = slot === null ? null : Hover.Slot({ slot });
      if (key === "Escape" || !shift || slot === null) {
        const next = $.set({ hover, drag: Drag.Idle(), keyAnchor: null });
        return key === "Escape" ? next.emit(ChartEvents.ClearedRange()) : next;
      }
      // Shift holds the slot before the first move as one end of the range.
      const keyAnchor = $.model.keyAnchor ?? current ?? 0;
      const event = keyRangeEvent($.model.keyAnchor, slotRange(keyAnchor, slot, frame));
      const next = $.set({ hover, drag: Drag.Idle(), keyAnchor });
      return event === null ? next : next.emit(event);
    },
  },
  view: (h, model) => {
    const frame = chartFrame(h.props);
    const targets = h.props.targets ?? [];
    const selection = h.props.selection ?? null;
    const hover = crosshairSample(frame, model.hover);
    return h.figure
      .class("rr-chart")
      .style({ margin: "0", fontFamily: fontStack("sans"), color: colorValue("ink") })
      .children(
        h.figcaption.class("rr-visually-hidden").children(h.props.title),
        h.svg
          .ref(CHART_REF)
          .attrs({
            viewBox: `0 0 ${frame.width} ${frame.height}`,
            width: String(frame.width),
            height: String(frame.height),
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
          .attrs(chartSemantics(frame, hover, h.props))
          .on("pointerleave", (pointer) =>
            ChartMessage.Left({ touch: pointer.pointerType === "touch" }),
          )
          .on(
            "keydown",
            ({ key, shift }) =>
              CHART_KEYS.has(key)
                ? ChartMessage.PressedKey({ key, shift, slots: frame.slots })
                : undefined,
            { preventDefault: true },
          )
          .on("blur", ChartMessage.Left({ touch: false }))
          .children(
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
                unitsOf(h.props),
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
            besideArea(h, frame),
            hitSlots(h, frame, model.drag),
          ),
        valuesTable(h, frame, h.props),
        ...chartFoot(h, frame, hover, h.props),
      );
  },
});

/**
 * The geometry of one chart lane of a run: power, heart rate or pace over
 * time, sampled at a fixed rate (1 Hz by default).
 *
 * A missing sample splits the line, so the chart never draws across a gap.
 * The y axis spans nice tick values around the data, with two of them or more
 * between its ends. Each lane has a smallest span, so a small change of a
 * value stays small on the chart. Pace is seconds per distance unit, and the axis
 * puts the fastest pace at the top.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { DistanceUnit } from "./units.ts";
import { coordinate, finiteOrNull, size } from "./number.ts";

/** The measured series that a lane can show. */
export type LaneKind = "power" | "heartRate" | "pace";

/** The unit of a power: watts, or the share of the critical power. */
export type PowerUnit = "W" | "% CP";

/** The units that the runner chose for the lanes of a chart. */
export interface LaneUnits {
  readonly distance: DistanceUnit;
  readonly power: PowerUnit;
}

/** The unit of a value of each lane. The pace is per distance unit of the chart. */
export const laneUnit = (kind: LaneKind, units: LaneUnits): string => {
  switch (kind) {
    case "power":
      return units.power;
    case "heartRate":
      return "bpm";
    case "pace":
      return `/${units.distance}`;
  }
};

/** The samples of one lane. `sampleSeconds` is the time between two samples. */
export interface LaneInput {
  readonly kind: LaneKind;
  readonly values: ReadonlyArray<number | null>;
  readonly sampleSeconds?: number | undefined;
  readonly durationSeconds?: number | undefined;
  /** The unit of a power lane. Watts by default. */
  readonly powerUnit?: PowerUnit | undefined;
  /** The range that the axis of a flat series also shows, such as the targets of the lane. */
  readonly reach?: Domain | null | undefined;
}

/** The box of the lane and the number of ticks that the axes aim for. */
export interface LaneFrame {
  readonly width: number;
  readonly height: number;
  readonly yTickCount: number;
  readonly xTickCount: number;
}

/** A point of the line. */
export interface LanePoint {
  readonly x: number;
  readonly y: number;
}

/** An axis tick: the value, its position on the axis and its label. */
export interface Tick {
  readonly value: number;
  readonly position: number;
  readonly label: string;
}

/** The y range of the lane. */
export interface Domain {
  readonly min: number;
  readonly max: number;
}

/** The line, the ticks and the range of one lane. */
export interface LaneGeometry {
  readonly kind: LaneKind;
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
  /** The y range, or `null` when the lane has no sample. */
  readonly domain: Domain | null;
  /** The runs of samples without a gap. */
  readonly segments: ReadonlyArray<ReadonlyArray<LanePoint>>;
  /** The SVG path of the segments. A segment of one point is a dot: `M x y h0`. */
  readonly path: string;
  readonly yTicks: ReadonlyArray<Tick>;
  readonly xTicks: ReadonlyArray<Tick>;
}

/** The default frame: one lane of the review. */
export const defaultLaneFrame: LaneFrame = {
  width: 640,
  height: 120,
  yTickCount: 4,
  xTickCount: 6,
};

/** The nice fractions of a tick step: 1, 2, 2.5 and 5 times a power of ten. */
const NICE_FRACTIONS = [1, 2, 2.5, 5, 10];

/** The tick steps between two edges of the axis, so that two ticks or more are not on an edge. */
const MIN_STEPS = 3;

/** The smallest nice tick step that is not below `raw`. */
const niceStep = (raw: number): number => {
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const nice = Option.getOrElse(
    Arr.findFirst(NICE_FRACTIONS, (candidate) => candidate >= fraction),
    () => 10,
  );
  return nice * power;
};

/** Tick steps for time, in seconds. */
const TIME_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10_800, 21_600,
];

/** The smallest time step that is not below `raw`, in seconds. */
const timeStep = (raw: number): number =>
  Option.getOrElse(
    Arr.findFirst(TIME_STEPS, (step) => step >= raw),
    () => 21_600,
  );

/** Rounds away the binary error of a multiple of a tick step. */
const tickValue = (value: number): number => {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
};

const twoDigits = (value: number): string => Str.padStart(2, "0")(String(value));

/** `75` seconds becomes `1:15`, `3725` becomes `1:02:05`. */
export const clockLabel = (seconds: number): string => {
  const whole = Math.round(Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = twoDigits(whole % 60);
  return hours > 0 ? `${hours}:${twoDigits(minutes)}:${rest}` : `${minutes}:${rest}`;
};

/** The number of decimals of a tick step, such as 1 for 2.5. */
const decimals = (step: number): number => {
  const [, fraction = ""] = Str.split(".")(String(step));
  return fraction.length;
};

const valueLabel = (kind: LaneKind, value: number, step: number): string =>
  kind === "pace" ? clockLabel(value) : value.toFixed(decimals(step));

const extent = (values: ReadonlyArray<number | null>): Domain | null =>
  Arr.reduce(values, null, (range: Domain | null, value) => {
    if (value === null) {
      return range;
    }
    return range === null
      ? { min: value, max: value }
      : { min: Math.min(range.min, value), max: Math.max(range.max, value) };
  });

/** The smallest span of the axis of each lane: 20 bpm, a minute of pace, and 40 W or 15 % of the CP. */
const smallestSpan = (kind: LaneKind, powerUnit: PowerUnit): number => {
  switch (kind) {
    case "power":
      return powerUnit === "W" ? 40 : 15;
    case "heartRate":
      return 20;
    case "pace":
      return 60;
  }
};

/** A range of at least `span`, around the middle of `range`. A range of positive values stays positive. */
const widened = (range: Domain, span: number): Domain => {
  if (range.max - range.min >= span) {
    return range;
  }
  const low = (range.min + range.max - span) / 2;
  const min = range.min >= 0 ? Math.max(0, low) : low;
  return { min, max: min + span };
};

/** The space above and below the reach of a flat series, as a share of the range. */
const REACH_PAD = 0.1;

/** The range of the axis: the data, and for a flat series also its reach with space around it. */
const axisRange = (data: Domain, reach: Domain | null): Domain => {
  if (reach === null || data.max > data.min) {
    return data;
  }
  const min = Math.min(data.min, reach.min);
  const max = Math.max(data.max, reach.max);
  const pad = (max - min) * REACH_PAD;
  return { min: min - pad, max: max + pad };
};

const MAX_TICKS = 24;

const normalizeTickCount = (count: number, fallback: number): number =>
  Number.isFinite(count) && count >= 2 ? Math.min(MAX_TICKS, Math.floor(count)) : fallback;

/** The first tick step below `step` that `fits`. */
const finerStep = (kind: LaneKind, step: number, fits: (step: number) => boolean): number => {
  const power = 10 ** Math.floor(Math.log10(step));
  const finer =
    kind === "pace"
      ? Arr.filter(TIME_STEPS, (candidate) => candidate < step)
      : Arr.filter(
          Arr.flatMap([power / 10, power], (unit) =>
            Arr.map(NICE_FRACTIONS, (part) => part * unit),
          ),
          (candidate) => candidate < step,
        );
  return Option.getOrElse(Arr.findLast(finer, fits), () => step / MIN_STEPS);
};

const niceDomain = (
  kind: LaneKind,
  data: Domain,
  rawCount: number,
): { readonly domain: Domain; readonly step: number } => {
  const count = normalizeTickCount(rawCount, defaultLaneFrame.yTickCount);
  const span = data.max - data.min;
  const raw = span / Math.max(1, count - 1);
  const candidate = kind === "pace" ? timeStep(raw) : niceStep(raw);
  const first =
    Number.isFinite(span / candidate) && span / candidate <= MAX_TICKS ? candidate : niceStep(raw);
  const domainOf = (step: number): Domain => ({
    min: tickValue(Math.floor(data.min / step) * step),
    max: tickValue(Math.ceil(data.max / step) * step),
  });
  const stepsOf = (step: number): number => {
    const { min, max } = domainOf(step);
    return Math.round((max - min) / step);
  };
  const step =
    stepsOf(first) >= MIN_STEPS
      ? first
      : finerStep(kind, first, (next) => stepsOf(next) >= MIN_STEPS);
  return { domain: domainOf(step), step };
};

const yPosition = (kind: LaneKind, domain: Domain, height: number, value: number): number => {
  const share = (value - domain.min) / (domain.max - domain.min);
  return kind === "pace" ? share * height : height - share * height;
};

const yTicks = (
  kind: LaneKind,
  domain: Domain,
  step: number,
  height: number,
): ReadonlyArray<Tick> => {
  const rawTicks = Math.round((domain.max - domain.min) / step) + 1;
  const tickCount = Number.isFinite(rawTicks) && rawTicks > 0 ? Math.min(MAX_TICKS, rawTicks) : 2;
  return Arr.makeBy(tickCount, (index) => {
    const value = tickValue(domain.min + index * step);
    return {
      value,
      position: coordinate(yPosition(kind, domain, height, value)),
      label: valueLabel(kind, value, step),
    };
  });
};

/** The time ticks of a lane of `durationSeconds`, from 0 to the end. */
export const timeTicks = (
  durationSeconds: number,
  width: number,
  rawCount: number = defaultLaneFrame.xTickCount,
): ReadonlyArray<Tick> => {
  const duration = size(durationSeconds);
  if (duration === 0) {
    return [{ value: 0, position: 0, label: clockLabel(0) }];
  }
  const count = normalizeTickCount(rawCount, defaultLaneFrame.xTickCount);
  const rawStep = duration / Math.max(1, count - 1);
  const candidate = timeStep(rawStep);
  const step =
    Number.isFinite(duration / candidate) && duration / candidate <= MAX_TICKS
      ? candidate
      : niceStep(rawStep);
  const tickCount = Math.min(MAX_TICKS, Math.floor(duration / step) + 1);
  return Arr.makeBy(tickCount, (index) => ({
    value: index * step,
    position: coordinate(((index * step) / duration) * size(width)),
    label: clockLabel(index * step),
  }));
};

/** The y of `value` in a lane, or `null` when the lane has no sample or the value is not finite. */
export const laneY = (lane: LaneGeometry, value: number): number | null =>
  lane.domain === null || !Number.isFinite(value)
    ? null
    : coordinate(yPosition(lane.kind, lane.domain, lane.height, value));

/** The runs of samples without a gap, as points. */
const segmentsOf = (
  values: ReadonlyArray<number | null>,
  place: (index: number, value: number) => LanePoint,
): ReadonlyArray<ReadonlyArray<LanePoint>> => {
  const runs: Array<Array<LanePoint>> = [];
  let open: Array<LanePoint> | null = null;
  for (const [index, value] of values.entries()) {
    if (value === null) {
      open = null;
    } else if (open === null) {
      open = [place(index, value)];
      runs.push(open);
    } else {
      open.push(place(index, value));
    }
  }
  return runs;
};

const segmentPath = (segment: ReadonlyArray<LanePoint>): string =>
  segment.length === 1
    ? `M${segment[0]?.x ?? 0} ${segment[0]?.y ?? 0}h0`
    : Arr.join(
        Arr.map(segment, (point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`),
        "",
      );

/** The SVG path of the segments of a lane. */
export const linePath = (segments: ReadonlyArray<ReadonlyArray<LanePoint>>): string =>
  Arr.join(Arr.map(segments, segmentPath), "");

/**
 * The SVG path of the area under the segments of a lane, down to `baseline`.
 * A segment of one point has no area, so it draws nothing.
 */
export const areaPath = (
  segments: ReadonlyArray<ReadonlyArray<LanePoint>>,
  baseline: number,
): string =>
  Arr.join(
    Arr.flatMap(segments, (segment) => {
      const first = Arr.head(segment);
      const last = Arr.last(segment);
      return segment.length < 2 || Option.isNone(first) || Option.isNone(last)
        ? []
        : [`${segmentPath(segment)}L${last.value.x} ${baseline}L${first.value.x} ${baseline}Z`];
    }),
    "",
  );

/** The line and the axes of one chart lane in a frame. */
export const timeSeriesLane = (
  input: LaneInput,
  frame: LaneFrame = defaultLaneFrame,
): LaneGeometry => {
  const width = size(frame.width);
  const height = size(frame.height);
  const values = Arr.map(input.values, (value) => finiteOrNull(value));
  const sampleSeconds = size(input.sampleSeconds ?? 1) || 1;
  const ownDuration = Math.max(0, values.length - 1) * sampleSeconds;
  const durationSeconds = Math.max(ownDuration, size(input.durationSeconds ?? 0));
  const xTicks =
    values.length === 0 && durationSeconds === 0
      ? []
      : timeTicks(durationSeconds, width, frame.xTickCount);
  const data = extent(values);
  if (data === null) {
    return {
      kind: input.kind,
      width: coordinate(width),
      height: coordinate(height),
      durationSeconds: coordinate(durationSeconds),
      domain: null,
      segments: [],
      path: "",
      yTicks: [],
      xTicks,
    };
  }
  const { domain, step } = niceDomain(
    input.kind,
    widened(axisRange(data, input.reach ?? null), smallestSpan(input.kind, input.powerUnit ?? "W")),
    frame.yTickCount,
  );
  const segments = segmentsOf(values, (index, value) => ({
    x: coordinate(durationSeconds === 0 ? 0 : ((index * sampleSeconds) / durationSeconds) * width),
    y: coordinate(yPosition(input.kind, domain, height, value)),
  }));
  return {
    kind: input.kind,
    width: coordinate(width),
    height: coordinate(height),
    durationSeconds: coordinate(durationSeconds),
    domain,
    segments,
    path: linePath(segments),
    yTicks: yTicks(input.kind, domain, step, height),
    xTicks,
  };
};

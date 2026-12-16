/**
 * The planned target of a workout on a chart lane (DESIGN.md: the planned
 * target is a band behind the measured power). Each step with a target
 * draws one band over its time span. The measured samples above the band
 * and below it form two extra lines, so the chart can mark over and under.
 */
import * as Arr from "effect/Array";
import { clamp, coordinate, finiteOrNull, size } from "./number.ts";
import { type LaneGeometry, type LanePoint, laneY, linePath } from "./timeSeries.ts";

/** The target of one step: its time span in seconds and its value range. */
export interface TargetSpan {
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly min: number;
  readonly max: number;
}

/** One band in lane coordinates. */
export interface TargetRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly startSeconds: number;
}

/** The bands of a lane and the SVG paths of the samples over and under them. */
export interface TargetOverlay {
  readonly bands: ReadonlyArray<TargetRect>;
  readonly over: string;
  readonly under: string;
}

type Side = "over" | "under" | "in";

/** `true` for a span with a finite, ordered range and a positive duration. */
const isValidSpan = (span: TargetSpan): boolean =>
  Arr.every([span.startSeconds, span.endSeconds, span.min, span.max], (value) =>
    Number.isFinite(value),
  ) &&
  span.endSeconds > span.startSeconds &&
  span.max >= span.min;

/** The side of the target where a value is. */
const sideOf = (value: number, span: TargetSpan): Side => {
  if (value > span.max) {
    return "over";
  }
  return value < span.min ? "under" : "in";
};

/** The runs of consecutive samples of one span that are over or under its range. */
const outsideRuns = (
  span: TargetSpan,
  values: ReadonlyArray<number | null>,
  step: number,
  place: (index: number, value: number) => LanePoint | null,
): Record<"over" | "under", ReadonlyArray<ReadonlyArray<LanePoint>>> => {
  const runs: Record<"over" | "under", Array<Array<LanePoint>>> = { over: [], under: [] };
  let open: { readonly side: "over" | "under"; readonly points: Array<LanePoint> } | null = null;
  const first = Math.max(0, Math.ceil(span.startSeconds / step));
  const last = Math.min(values.length - 1, Math.ceil(span.endSeconds / step) - 1);
  for (let index = first; index <= last; index += 1) {
    const value = finiteOrNull(values[index]);
    const side: Side = value === null ? "in" : sideOf(value, span);
    const point = value === null ? null : place(index, value);
    if (side === "in" || point === null) {
      open = null;
    } else if (open === null || open.side !== side) {
      open = { side, points: [point] };
      runs[side].push(open.points);
    } else {
      open.points.push(point);
    }
  }
  return runs;
};

/**
 * The bands and the over and under lines of `values` on `lane`. `values`
 * are the samples of the lane, `sampleSeconds` apart. A lane without data
 * has no overlay. A band outside the lane range is clipped to the lane.
 */
export const targetOverlay = (
  lane: LaneGeometry,
  values: ReadonlyArray<number | null>,
  sampleSeconds: number,
  spans: ReadonlyArray<TargetSpan>,
): TargetOverlay => {
  const duration = size(lane.durationSeconds);
  const step = size(sampleSeconds) || 1;
  if (lane.domain === null || duration === 0) {
    return { bands: [], over: "", under: "" };
  }
  const xOf = (seconds: number): number => coordinate(clamp(seconds / duration, 0, 1) * lane.width);
  const place = (index: number, value: number): LanePoint | null => {
    const y = laneY(lane, value);
    return y === null ? null : { x: xOf(index * step), y };
  };
  const valid = Arr.filter(spans, isValidSpan);
  const bands = Arr.flatMap(valid, (span): ReadonlyArray<TargetRect> => {
    const top = laneY(lane, span.max);
    const bottom = laneY(lane, span.min);
    if (top === null || bottom === null) {
      return [];
    }
    const y0 = clamp(Math.min(top, bottom), 0, lane.height);
    const y1 = clamp(Math.max(top, bottom), 0, lane.height);
    const bandHeight = Math.min(lane.height, Math.max(1, y1 - y0));
    const bandTop = Math.min(y0, Math.max(0, lane.height - bandHeight));
    const x0 = xOf(span.startSeconds);
    const x1 = xOf(span.endSeconds);
    return x1 > x0
      ? [
          {
            x: x0,
            y: coordinate(bandTop),
            width: coordinate(x1 - x0),
            height: coordinate(bandHeight),
            startSeconds: coordinate(span.startSeconds),
          },
        ]
      : [];
  });
  const runs = Arr.map(valid, (span) => outsideRuns(span, values, step, place));
  return {
    bands,
    over: linePath(Arr.flatMap(runs, (run) => run.over)),
    under: linePath(Arr.flatMap(runs, (run) => run.under)),
  };
};

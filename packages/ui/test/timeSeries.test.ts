import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  areaPath,
  clockLabel,
  linePath,
  timeSeriesLane,
  timeTicks,
} from "../src/geometry/timeSeries.ts";
import { badNumbers } from "./finite.ts";

const frame = { width: 100, height: 50, yTickCount: 4, xTickCount: 6 };

const labels = (ticks: ReadonlyArray<{ readonly label: string }>): ReadonlyArray<string> =>
  Arr.map(ticks, (tick) => tick.label);

describe("timeSeriesLane", () => {
  it("draws a line over nice y ticks", () => {
    const lane = timeSeriesLane({ kind: "power", values: [200, 250, 300] }, frame);
    expect(lane.domain).toStrictEqual({ min: 200, max: 300 });
    expect(lane.path).toBe("M0 50L50 25L100 0");
    expect(labels(lane.yTicks)).toStrictEqual(["200", "225", "250", "275", "300"]);
    expect(Arr.map(lane.yTicks, (tick) => tick.position)).toStrictEqual([50, 37.5, 25, 12.5, 0]);
  });

  it("splits the line at a gap and never draws across it", () => {
    const lane = timeSeriesLane(
      { kind: "heartRate", values: [100, 110, null, null, 120, 130] },
      frame,
    );
    expect(lane.segments).toHaveLength(2);
    expect(lane.path).toBe("M0 50L20 33.33M80 16.67L100 0");
  });

  it("treats NaN and infinite samples as gaps", () => {
    const lane = timeSeriesLane(
      { kind: "power", values: [200, Number.NaN, 220, Number.POSITIVE_INFINITY, 240] },
      frame,
    );
    expect(lane.segments).toHaveLength(3);
    expect(lane.path).toBe("M0 50h0M50 25h0M100 0h0");
    expect(badNumbers(lane)).toStrictEqual([]);
  });

  it("puts the fastest pace at the top and labels pace as minutes per kilometre", () => {
    const lane = timeSeriesLane({ kind: "pace", values: [300, 240] }, frame);
    expect(lane.segments[0]).toStrictEqual([
      { x: 0, y: 50 },
      { x: 100, y: 0 },
    ]);
    expect(labels(lane.yTicks)).toStrictEqual(["4:00", "4:15", "4:30", "4:45", "5:00"]);
  });

  it("gives a flat series a span around its value", () => {
    const lane = timeSeriesLane({ kind: "power", values: Arr.replicate(250, 10) }, frame);
    expect(lane.domain).toStrictEqual({ min: 220, max: 280 });
    expect(new Set(Arr.map(lane.segments[0] ?? [], (point) => point.y))).toStrictEqual(
      new Set([25]),
    );
    expect(badNumbers(lane)).toStrictEqual([]);
  });

  it("shows the whole target of a flat series with space around it", () => {
    const reach = { min: 200, max: 300 };
    const flat = timeSeriesLane({ kind: "power", values: [250, 250], reach }, frame);
    expect(flat.domain?.min).toBeLessThan(200);
    expect(flat.domain?.max).toBeGreaterThan(300);
    const values = [240, 260];
    expect(timeSeriesLane({ kind: "power", values, reach }, frame).domain).toStrictEqual(
      timeSeriesLane({ kind: "power", values }, frame).domain,
    );
  });

  it("starts the span of a flat series of zeros at zero", () => {
    const lane = timeSeriesLane({ kind: "power", values: [0, 0, 0] }, frame);
    expect(lane.domain).toStrictEqual({ min: 0, max: 40 });
    expect(badNumbers(lane)).toStrictEqual([]);
  });

  it("has two ticks or more between the edges of each lane", () => {
    const starts = { power: [0, 87, 243], heartRate: [61, 142.5], pace: [201, 333] } as const;
    for (const kind of ["power", "heartRate", "pace"] as const) {
      for (const start of starts[kind]) {
        for (const spread of [0, 1, 7, 13, 21, 38, 55, 90, 140, 400, 1100]) {
          for (const yTickCount of [2, 3, 4]) {
            const lane = timeSeriesLane(
              { kind, values: [start, start + spread] },
              { ...frame, yTickCount },
            );
            const inner = Arr.filter(
              lane.yTicks,
              ({ position }) => position > 0.5 && position < 49.5,
            );
            expect(inner.length, `${kind} ${start} +${spread}`).toBeGreaterThanOrEqual(2);
            expect(inner.length).toBeLessThanOrEqual(5);
          }
        }
      }
    }
  });

  it("draws a change of 1 bpm as a small step", () => {
    const lane = timeSeriesLane({ kind: "heartRate", values: [142, 143] }, frame);
    const [from, to] = Arr.map(lane.segments[0] ?? [], ({ y }) => y);
    expect(Math.abs((from ?? 0) - (to ?? 0))).toBeLessThanOrEqual(frame.height / 20);
  });

  it("draws a single sample as a dot", () => {
    const lane = timeSeriesLane({ kind: "heartRate", values: [142] }, frame);
    expect(lane.path).toBe("M0 30h0");
    expect(lane.durationSeconds).toBe(0);
    expect(labels(lane.xTicks)).toStrictEqual(["0:00"]);
  });

  it("gives no line, no y ticks and no NaN for empty and all-null lanes", () => {
    for (const values of [[], [null, null], [Number.NaN]]) {
      const lane = timeSeriesLane({ kind: "power", values }, frame);
      expect(lane.domain).toBeNull();
      expect(lane.path).toBe("");
      expect(lane.yTicks).toStrictEqual([]);
      expect(badNumbers(lane)).toStrictEqual([]);
    }
  });

  it("uses the sample interval for the time axis", () => {
    const lane = timeSeriesLane(
      { kind: "power", values: Arr.replicate(200, 61), sampleSeconds: 60 },
      frame,
    );
    expect(lane.durationSeconds).toBe(3600);
    expect(labels(lane.xTicks)).toStrictEqual(["0:00", "15:00", "30:00", "45:00", "1:00:00"]);
  });

  it("falls back to 1 Hz for a broken sample interval and emits no NaN for a broken frame", () => {
    const lane = timeSeriesLane(
      { kind: "pace", values: [280, 270], sampleSeconds: Number.NaN },
      { width: Number.NaN, height: -1, yTickCount: 0, xTickCount: Number.NaN },
    );
    expect(lane.durationSeconds).toBe(1);
    expect(badNumbers(lane)).toStrictEqual([]);
  });
});

describe("timeTicks", () => {
  it("picks a clock step that gives at most the wanted number of ticks", () => {
    expect(labels(timeTicks(3600, 600, 6))).toStrictEqual([
      "0:00",
      "15:00",
      "30:00",
      "45:00",
      "1:00:00",
    ]);
    expect(labels(timeTicks(100, 600, 6))).toStrictEqual(["0:00", "0:30", "1:00", "1:30"]);
  });

  it("places the ticks along the width", () => {
    expect(Arr.map(timeTicks(60, 120, 3), (tick) => tick.position)).toStrictEqual([0, 60, 120]);
  });

  it("gives one tick for a zero or broken duration", () => {
    expect(timeTicks(0, 100)).toStrictEqual([{ value: 0, position: 0, label: "0:00" }]);
    expect(timeTicks(Number.NaN, 100)).toStrictEqual([{ value: 0, position: 0, label: "0:00" }]);
  });
});

describe("clockLabel", () => {
  it("shows minutes and seconds, and hours when the time has them", () => {
    expect(clockLabel(0)).toBe("0:00");
    expect(clockLabel(75)).toBe("1:15");
    expect(clockLabel(3725)).toBe("1:02:05");
  });

  it("shows 0:00 for a negative or broken time", () => {
    expect(clockLabel(-5)).toBe("0:00");
    expect(clockLabel(Number.NaN)).toBe("0:00");
  });
});

describe("linePath", () => {
  it("joins segments into one path", () => {
    expect(
      linePath([
        [
          { x: 0, y: 1 },
          { x: 2, y: 3 },
        ],
        [{ x: 4, y: 5 }],
      ]),
    ).toBe("M0 1L2 3M4 5h0");
    expect(linePath([])).toBe("");
  });
});

describe("areaPath", () => {
  it("closes each segment of two or more points down to the baseline", () => {
    expect(
      areaPath(
        [
          [
            { x: 0, y: 10 },
            { x: 5, y: 4 },
          ],
          [{ x: 8, y: 2 }],
          [
            { x: 10, y: 6 },
            { x: 12, y: 3 },
            { x: 14, y: 5 },
          ],
        ],
        20,
      ),
    ).toBe("M0 10L5 4L5 20L0 20ZM10 6L12 3L14 5L14 20L10 20Z");
    expect(areaPath([], 20)).toBe("");
  });
});

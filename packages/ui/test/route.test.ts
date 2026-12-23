import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { clearMarks } from "../src/geometry/marks.ts";
import {
  elevationProfile,
  distanceMarks,
  distanceStep,
  MIN_ROUTE_POINTS,
  projectRoute,
  routeGeometry,
  routePart,
  routeSegments,
} from "../src/geometry/route.ts";

/** A 200 by 100 map with 10 px of padding. */
const FRAME = { width: 200, height: 100, padding: 10 };

describe("the projection of a GPS trace", () => {
  it("has no trace with fewer than two positions or all on one spot", () => {
    expect(MIN_ROUTE_POINTS).toBe(2);
    expect(projectRoute([52], [4.9], FRAME)).toBeNull();
    expect(projectRoute([52, 52, 52], [4.9, 4.9, 4.9], FRAME)).toBeNull();
    expect(projectRoute([null, 0, 91], [null, 0, 4.9], FRAME)).toBeNull();
  });

  it("keeps the index of each sample and the shape of the trace in the frame", () => {
    const points = projectRoute([52, null, 52.001], [4.9, 4.9, 4.9], FRAME);
    expect(points).not.toBeNull();
    expect(points?.[1]).toBeNull();
    expect(points?.[0]).toStrictEqual({ x: 100, y: 90 });
    expect(points?.[2]).toStrictEqual({ x: 100, y: 10 });
  });

  it("scales both axes with one factor", () => {
    const points = projectRoute([0.001, 0.001], [10, 10.004], FRAME) ?? [];
    const [first, second] = points;
    expect(first?.y).toBe(50);
    expect(second?.y).toBe(50);
    expect(first?.x).toBe(10);
    expect(second?.x).toBe(190);
  });
});

describe("the strokes and the kilometre marks of a trace", () => {
  const points = Arr.makeBy(6, (index) => ({ x: index * 10, y: 0 }));

  it("starts a stroke at each tone change, from the last point of the stroke before", () => {
    const segments = routeSegments(points, ["easy", "easy", "in", "in", "easy", "easy"]);
    expect(segments).toStrictEqual([
      { tone: "easy", d: "M0 0L10 0L20 0" },
      { tone: "in", d: "M20 0L30 0L40 0" },
      { tone: "easy", d: "M40 0L50 0" },
    ]);
  });

  it("ends a stroke at a sample without a position", () => {
    const gapped = [
      points[0] ?? null,
      points[1] ?? null,
      null,
      points[3] ?? null,
      points[4] ?? null,
    ];
    expect(routeSegments(gapped, [])).toStrictEqual([
      { tone: "run", d: "M0 0L10 0" },
      { tone: "run", d: "M30 0L40 0" },
    ]);
  });

  it("keeps at most twelve distance marks on one map", () => {
    expect(distanceStep(8)).toBe(1);
    expect(distanceStep(21.1)).toBe(2);
    expect(distanceStep(42.2)).toBe(5);
    expect(distanceStep(5000)).toBe(100);
  });

  it("marks each whole kilometre before the last one", () => {
    const marks = distanceMarks(points, [0, 600, 1200, 1800, 2400, 2900], "km");
    expect(marks).toStrictEqual([
      { distance: 1, x: 20, y: 0 },
      { distance: 2, x: 40, y: 0 },
    ]);
  });

  it("marks each whole mile in miles", () => {
    const marks = distanceMarks(points, [0, 600, 1200, 1800, 2400, 2900], "mi");
    expect(marks).toStrictEqual([{ distance: 1, x: 30, y: 0 }]);
  });

  it("keeps the first of the marks that lie on one place", () => {
    const marks = [
      { distance: 1, x: 0, y: 0 },
      { distance: 2, x: 30, y: 0 },
      { distance: 3, x: 3, y: 4 },
      { distance: 4, x: 30, y: 17 },
      { distance: 5, x: 30, y: 18 },
    ];
    expect(Arr.map(clearMarks(marks, 18), ({ distance }) => distance)).toStrictEqual([1, 2, 5]);
  });

  it("draws one label per place for a route with laps", () => {
    const lap = 40;
    const samples = Arr.makeBy(lap * 8 + 1, (index) => (index / lap) * 2 * Math.PI);
    const geometry = routeGeometry(
      {
        lat: Arr.map(samples, (angle) => 52 + 0.0015 * Math.sin(angle)),
        lon: Arr.map(samples, (angle) => 5 + 0.0024 * Math.cos(angle)),
        distanceM: Arr.map(samples, (_, index) => index * 25.1),
      },
      [],
      FRAME,
      "km",
    );
    const marks = geometry?.marks ?? [];
    expect(marks.length).toBeGreaterThan(0);
    for (const [index, mark] of marks.entries()) {
      for (const other of marks.slice(index + 1)) {
        expect(Math.hypot(mark.x - other.x, mark.y - other.y)).toBeGreaterThanOrEqual(18);
      }
    }
  });

  it("gives no route to a run without GPS", () => {
    const columns = { lat: [null, null], lon: [null, null], distanceM: [0, 100] };
    expect(routeGeometry(columns, [], FRAME, "km")).toBeNull();
  });
});

describe("the elevation profile of a run", () => {
  it("has no profile with fewer than two samples with a distance and an altitude", () => {
    expect(elevationProfile([0, null], [5, 6], FRAME, "km")).toBeNull();
    expect(elevationProfile([0, 0], [5, 6], FRAME, "km")).toBeNull();
  });

  it("keeps a flat run flat on an axis of at least 10 m", () => {
    const profile = elevationProfile([0, 500, 1000], [4, 4, 4], FRAME, "km");
    expect(profile?.minM).toBe(4);
    expect(profile?.maxM).toBe(4);
    expect([profile?.axisMinM, profile?.axisMaxM]).toStrictEqual([-1, 9]);
    expect(profile?.total).toBe(1);
    expect(profile?.line).toBe("M10 50L100 50L190 50");
    expect(elevationProfile([0, 500, 1000], [4, 4, 4], FRAME, "mi")?.total).toBe(0.62);
  });

  it("puts the lowest and the highest altitude of a hilly run on the axis lines", () => {
    const profile = elevationProfile([0, 500, 1000], [4, 44, 24], FRAME, "km");
    expect([profile?.minM, profile?.maxM]).toStrictEqual([4, 44]);
    expect([profile?.axisMinM, profile?.axisMaxM]).toStrictEqual([4, 44]);
  });
});

describe("the part of a route in a selected range", () => {
  const columns = {
    lat: [52, 52.001, null, 52.003, 52.004],
    lon: [5, 5, null, 5.001, 5.001],
  };

  it("draws the samples of the range on the projection of the whole route", () => {
    const points = projectRoute(columns.lat, columns.lon, FRAME);
    const part = routePart(columns, FRAME, 3, 1);
    const second = points?.[1];
    const fourth = points?.[3];
    expect(second).toBeDefined();
    expect(fourth).toBeDefined();
    expect(part).toBe(`M${second?.x} ${second?.y}L${fourth?.x} ${fourth?.y}`);
  });

  it("gives no part with fewer than two positions or without a route", () => {
    expect(routePart(columns, FRAME, 1, 2)).toBeNull();
    expect(routePart({ lat: [null, null], lon: [null, null] }, FRAME, 0, 1)).toBeNull();
  });
});

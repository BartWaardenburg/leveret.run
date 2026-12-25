import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  cumulativeDistancesM,
  decodePolyline,
  directRoute,
  type ElevatedPoint,
  elevationGainM,
  elevationLossM,
  elevationSamples,
  elevationsAlong,
  encodePolyline,
  type GeoPoint,
  haversineM,
  isEncodedPolyline,
  nearestSegment,
  offsetPoint,
  pathDistanceM,
  resampleProfile,
  routeShape,
  simplifyPolyline,
  simplifyToLimit,
  syntheticElevationM,
} from "../src/Route.ts";

const VectorPoint = Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite, ele: Schema.Finite });

/** The shared route geometry vector, computed by an independent implementation. */
const RouteGeometryVector = Schema.Struct({
  version: Schema.Literal(1),
  polylines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      points: Schema.Array(VectorPoint),
      polyline: Schema.String,
      distanceM: Schema.Finite,
      elevationGainM: Schema.Finite,
      elevationLossM: Schema.Finite,
      simplifiedPointCount: Schema.Int,
    }),
  ),
});

const decodeVector = Schema.decodeUnknownEffect(Schema.fromJsonString(RouteGeometryVector));

const readVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "..", "contract", "vectors", "route-geometry.json"),
  );
  return yield* decodeVector(text);
}).pipe(Effect.provide(NodeServices.layer));

/** The distance of `point` to the segment from `a` to `b`, in metres, on a local flat projection. */
const offsetM = (point: GeoPoint, a: GeoPoint, b: GeoPoint): number => {
  const toPlane = (p: GeoPoint) => ({
    x:
      haversineM({ lat: a.lat, lon: a.lon }, { lat: a.lat, lon: p.lon }) * Math.sign(p.lon - a.lon),
    y:
      haversineM({ lat: a.lat, lon: a.lon }, { lat: p.lat, lon: a.lon }) * Math.sign(p.lat - a.lat),
  });
  const p = toPlane(point);
  const end = toPlane(b);
  const lengthSquared = end.x * end.x + end.y * end.y;
  const share =
    lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (p.x * end.x + p.y * end.y) / lengthSquared));
  return Math.hypot(p.x - share * end.x, p.y - share * end.y);
};

/** The largest distance of any point of `line` to the simplified line, in metres. */
const largestOffsetM = (line: ReadonlyArray<GeoPoint>, kept: ReadonlyArray<GeoPoint>): number => {
  let largest = 0;
  for (const point of line) {
    let nearest = Number.POSITIVE_INFINITY;
    for (let index = 1; index < kept.length; index += 1) {
      const a = kept[index - 1];
      const b = kept[index];
      if (a !== undefined && b !== undefined) {
        nearest = Math.min(nearest, offsetM(point, a, b));
      }
    }
    largest = Math.max(largest, nearest);
  }
  return largest;
};

describe("the route geometry", () => {
  it.effect("matches the shared vector for each polyline", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      expect(vector.polylines).toHaveLength(3);
      for (const line of vector.polylines) {
        const elevations = Arr.map(line.points, (point) => point.ele);
        expect(encodePolyline(line.points), line.name).toBe(line.polyline);
        expect(pathDistanceM(line.points), line.name).toBeCloseTo(line.distanceM, 2);
        expect(elevationGainM(elevations), line.name).toBeCloseTo(line.elevationGainM, 6);
        expect(elevationLossM(elevations), line.name).toBeCloseTo(line.elevationLossM, 6);
        expect(simplifyPolyline(line.points), line.name).toHaveLength(line.simplifiedPointCount);
        const decoded = decodePolyline(line.polyline);
        expect(decoded).toHaveLength(line.points.length);
        for (const [index, point] of decoded.entries()) {
          expect(point.lat).toBeCloseTo(line.points[index]?.lat ?? Number.NaN, 5);
          expect(point.lon).toBeCloseTo(line.points[index]?.lon ?? Number.NaN, 5);
        }
      }
    }),
  );

  it("measures 0.01 degree of latitude as 1111.95 m", () => {
    expect(haversineM({ lat: 52, lon: 5 }, { lat: 52.01, lon: 5 })).toBeCloseTo(1111.949, 3);
    expect(cumulativeDistancesM([])).toStrictEqual([]);
    expect(pathDistanceM([{ lat: 52, lon: 5 }])).toBe(0);
  });

  it("reads and writes the Valhalla shape with six decimals", () => {
    const points = [
      { lat: 52.370216, lon: 4.895168 },
      { lat: 52.373056, lon: 4.892222 },
    ];
    const text = encodePolyline(points, 6);
    expect(decodePolyline(text, 6)).toStrictEqual(points);
    expect(decodePolyline(text, 5)[0]?.lat).toBeCloseTo(523.70216, 5);
  });

  it("keeps the ends, keeps every point within 2.5 m, and removes each point of a straight line", () => {
    const straight = Array.from({ length: 40 }, (_, index) => ({
      lat: 52 + index * 0.0001,
      lon: 5,
    }));
    expect(simplifyPolyline(straight)).toStrictEqual([straight[0], straight[39]]);

    const wiggle: Array<GeoPoint> = Array.from({ length: 200 }, (_, index) => ({
      lat: 52.3 + index * 0.00005,
      lon: 4.9 + 0.00008 * Math.sin(index / 3),
    }));
    const kept = simplifyPolyline(wiggle);
    expect(kept[0]).toBe(wiggle[0]);
    expect(kept[kept.length - 1]).toBe(wiggle[wiggle.length - 1]);
    expect(kept.length).toBeLessThan(wiggle.length);
    expect(largestOffsetM(wiggle, kept)).toBeLessThanOrEqual(2.5 + 1e-6);
    expect(simplifyPolyline([])).toStrictEqual([]);
  });

  it("counts no climb on a saw of 2 m steps, and counts the descent with the same rule", () => {
    const saw = Array.from({ length: 50 }, (_, index) => (index % 2 === 0 ? 10 : 12));
    expect(elevationGainM(saw)).toBe(0);
    expect(elevationLossM(saw)).toBe(0);
    expect(elevationLossM([30, 20, 22, 10])).toBe(22);
  });

  it("resamples a profile at a fixed step with linear interpolation, and caps the sample count", () => {
    const profile = resampleProfile(
      [
        { distanceM: 0, elevationM: 0 },
        { distanceM: 100, elevationM: 10 },
      ],
      30,
    );
    expect(profile.distanceM).toStrictEqual([0, 30, 60, 90, 100]);
    expect(profile.elevationM).toStrictEqual([0, 3, 6, 9, 10]);

    const long = resampleProfile(
      [
        { distanceM: 0, elevationM: 5 },
        { distanceM: 100_000, elevationM: 5 },
      ],
      30,
      600,
    );
    expect(long.distanceM).toHaveLength(600);
    expect(long.distanceM[599]).toBe(100_000);
    expect(resampleProfile([])).toStrictEqual({ distanceM: [], elevationM: [] });
  });

  it("builds samples from the points with a known elevation", () => {
    const points: ReadonlyArray<ElevatedPoint> = [
      { lat: 52, lon: 5, ele: 1 },
      { lat: 52.001, lon: 5, ele: null },
      { lat: 52.002, lon: 5, ele: 3 },
    ];
    const samples = elevationSamples(points);
    expect(samples).toHaveLength(2);
    expect(samples[1]?.distanceM).toBeCloseTo(222.39, 1);
  });

  it("gives a deterministic synthetic elevation rounded to 0.1 m", () => {
    const value = syntheticElevationM(52.37, 4.89);
    expect(value).toBe(syntheticElevationM(52.37, 4.89));
    expect(Math.round(value * 10)).toBe(value * 10);
    expect(value).toBeGreaterThanOrEqual(2);
    expect(value).toBeLessThanOrEqual(22);
  });

  it("joins direct legs without a duplicate point and gives the same output for the same input", () => {
    const waypoints = [
      { lat: 52.3731, lon: 4.8926 },
      { lat: 52.3752, lon: 4.8897 },
      { lat: 52.3731, lon: 4.8926 },
    ];
    const route = directRoute(waypoints);
    expect(directRoute(waypoints)).toStrictEqual(route);
    expect(route.legs).toHaveLength(2);
    const [first, second] = route.legs;
    expect(first?.startIndex).toBe(0);
    expect(second?.startIndex).toBe(first?.endIndex);
    expect(second?.endIndex).toBe(route.points.length - 1);
    for (let index = 1; index < route.points.length; index += 1) {
      const previous = route.points[index - 1];
      const current = route.points[index];
      if (previous !== undefined && current !== undefined) {
        expect(haversineM(previous, current)).toBeGreaterThan(0);
        expect(haversineM(previous, current)).toBeLessThanOrEqual(50);
      }
    }
    expect(route.distanceM).toBeCloseTo(pathDistanceM(route.points), 3);
    expect(route.points[0]?.ele).toBe(syntheticElevationM(52.3731, 4.8926));
    expect(directRoute([]).points).toStrictEqual([]);
  });

  it("crosses the antimeridian the short way", () => {
    const route = directRoute([
      { lat: 0, lon: 179.999 },
      { lat: 0, lon: -179.999 },
    ]);
    expect(route.distanceM).toBeCloseTo(222.4, 1);
    expect(pathDistanceM(route.points)).toBeCloseTo(222.4, 1);
    expect(route.points.length).toBeLessThanOrEqual(6);
    for (const point of route.points) {
      expect(Math.abs(point.lon)).toBeGreaterThan(179.99);
      expect(Math.abs(point.lon)).toBeLessThanOrEqual(180);
    }
    expect(route.points[route.points.length - 1]).toMatchObject({ lat: 0, lon: -179.999 });
  });

  it("tells a whole encoded polyline from a cut or foreign text", () => {
    const text = encodePolyline([
      { lat: 52.3731, lon: 4.8926 },
      { lat: 52.3752, lon: 4.8897 },
    ]);
    expect(isEncodedPolyline(text)).toBe(true);
    expect(isEncodedPolyline("")).toBe(true);
    // A cut value at the end, a latitude without its longitude, and a space.
    expect(isEncodedPolyline(Str.slice(0, -1)(text))).toBe(false);
    expect(
      isEncodedPolyline(Str.slice(0, 5)(encodePolyline([{ lat: 52.3731, lon: 4.8926 }]))),
    ).toBe(false);
    expect(isEncodedPolyline(`${text} `)).toBe(false);
    expect(decodePolyline(Str.slice(0, -1)(text))).toHaveLength(1);
  });

  it("names the shape of a closed and an open line", () => {
    const out = Array.from({ length: 11 }, (_, index) => ({ lat: 52 + index * 0.001, lon: 5 }));
    expect(routeShape([...out, ...[...out].reverse()], 2220)).toBe("out_and_back");
    expect(routeShape(out, 1100)).toBe("point_to_point");
  });

  it("finds the nearest segment of a line and its distance in metres", () => {
    const line = [
      { lat: 52, lon: 5 },
      { lat: 52.01, lon: 5 },
      { lat: 52.01, lon: 5.01 },
    ];
    const east = offsetPoint({ lat: 52.005, lon: 5 }, 30, 0);
    const nearFirst = nearestSegment(east, line);
    expect(nearFirst?.index).toBe(0);
    expect(nearFirst?.distanceM).toBeCloseTo(30, 0);
    const north = offsetPoint({ lat: 52.01, lon: 5.005 }, 0, 12);
    expect(nearestSegment(north, line)?.index).toBe(1);
    expect(nearestSegment(north, line)?.distanceM).toBeCloseTo(12, 0);
    expect(nearestSegment(east, [{ lat: 52, lon: 5 }])).toBeNull();
  });

  it("offsets a point by metres east and north", () => {
    const start = { lat: 52.36, lon: 4.88 };
    const moved = offsetPoint(start, 100, 0);
    expect(haversineM(start, moved)).toBeCloseTo(100, 1);
    expect(moved.lat).toBe(start.lat);
    const up = offsetPoint(start, 0, 25);
    expect(haversineM(start, up)).toBeCloseTo(25, 3);
    expect(up.lon).toBe(start.lon);
  });

  it("reads the elevation of each point of a line from its profile", () => {
    const line = [
      { lat: 52, lon: 5 },
      { lat: 52.0005, lon: 5 },
      { lat: 52.001, lon: 5 },
    ];
    const lengthM = pathDistanceM(line);
    const profile = { distanceM: [0, lengthM], elevationM: [10, 20] };
    expect(elevationsAlong(line, profile)).toStrictEqual([10, 15, 20]);
    expect(elevationsAlong(line, { distanceM: [], elevationM: [] })).toStrictEqual([
      null,
      null,
      null,
    ]);
  });
});

describe("simplifyToLimit", () => {
  it("simplifies a zigzag that splits at its end each time, in a short time", () => {
    const line = Arr.makeBy(4000, (index) => ({
      lat: 52 + (index % 2 === 0 ? -1 : 1) * 0.01 * (1 + index / 4000),
      lon: 5 + index * 0.0001,
    }));
    const from = process.cpuUsage();
    const { points, toleranceM } = simplifyToLimit(line, 1500);
    const used = process.cpuUsage(from);
    expect((used.user + used.system) / 1000).toBeLessThan(1000);
    expect(points.length).toBeLessThanOrEqual(1500);
    expect(largestOffsetM(line, points)).toBeLessThanOrEqual(toleranceM + 0.01);
  });

  const start = { lat: 52.3, lon: 4.9 };
  /** A zigzag whose teeth are 12 to 36 m wide, so a small tolerance keeps each point. */
  const zigzag = Arr.map(Arr.range(0, 4999), (index) =>
    offsetPoint(start, index * 10, index % 2 === 0 ? 0 : 12 + (index % 7) * 4),
  );

  it("keeps each point of a long line within the final tolerance", () => {
    const { points, toleranceM } = simplifyToLimit(zigzag, 1500);
    expect(points.length).toBeLessThanOrEqual(1500);
    expect(points[0]).toEqual(zigzag[0]);
    expect(points.at(-1)).toEqual(zigzag.at(-1));
    const farthest = Math.max(
      ...Arr.map(zigzag, (point) => nearestSegment(point, points)?.distanceM ?? Infinity),
    );
    expect(farthest).toBeLessThanOrEqual(toleranceM + 0.01);
  });

  it("keeps the first tolerance for a line inside the limit", () => {
    const line = Arr.take(zigzag, 10);
    expect(simplifyToLimit(line, 1500, 1)).toEqual({ points: line, toleranceM: 1 });
  });

  it("ends for a line that goes back to its start and for a limit below 2", () => {
    const loop = [...Arr.take(zigzag, 50), start];
    expect(simplifyToLimit(loop, 2).points).toHaveLength(2);
    expect(simplifyToLimit(zigzag, 0).points).toHaveLength(2);
    expect(simplifyToLimit([], 5).points).toEqual([]);
  });

  it("ends for each tolerance and each limit", () => {
    const numbers = [0, -1, Number.NaN, Number.MIN_VALUE, Infinity, -Infinity];
    const line = Arr.take(zigzag, 60);
    for (const tolerance of numbers) {
      const { points, toleranceM } = simplifyToLimit(line, 10, tolerance);
      expect(points.length).toBeLessThanOrEqual(10);
      expect(toleranceM).toBeGreaterThan(0);
    }
    for (const limit of [Number.NaN, -1, 2.5]) {
      expect(simplifyToLimit(line, limit, 0).points).toHaveLength(2);
    }
    const broken = [...line, { lat: Number.NaN, lon: 4.9 }, { lat: Infinity, lon: 4.9 }, start];
    expect(simplifyToLimit(broken, 5, 0).points.length).toBeLessThanOrEqual(5);
    expect(simplifyToLimit(line, 100, 0)).toEqual({ points: line, toleranceM: 0 });
  });
});

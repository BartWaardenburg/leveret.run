/**
 * Made-up tracks with a known time at each place. A path is a list of points
 * in metres east and north of a fixed origin. The runner follows it with a
 * known speed, so the second of each place follows from the path alone.
 */
import { type GeoPoint, offsetPoint } from "../../src/Route.ts";

export type PathPoint = readonly [eastM: number, northM: number];

const MADE_ORIGIN: GeoPoint = { lat: 52.1, lon: 5.1 };

export const onMap = ([eastM, northM]: PathPoint): GeoPoint =>
  offsetPoint(MADE_ORIGIN, eastM, northM);

/** Numbers from 0 to 1 that are equal for each run with one seed. */
const seededRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state + 0.5) / 4_294_967_296;
  };
};

const gaussian = (random: () => number): number =>
  Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());

export const pathLengthM = (path: ReadonlyArray<PathPoint>): number => {
  let total = 0;
  for (const [index, point] of path.entries()) {
    const before = path[index - 1];
    total += before === undefined ? 0 : Math.hypot(point[0] - before[0], point[1] - before[1]);
  }
  return total;
};

export const placeAt = (path: ReadonlyArray<PathPoint>, distanceM: number): PathPoint => {
  let rest = distanceM;
  let last: PathPoint = path[0] ?? [0, 0];
  for (const [index, point] of path.entries()) {
    const before = path[index - 1];
    if (before !== undefined) {
      const segmentM = Math.hypot(point[0] - before[0], point[1] - before[1]);
      if (rest <= segmentM && segmentM > 0) {
        const share = rest / segmentM;
        return [
          before[0] + (point[0] - before[0]) * share,
          before[1] + (point[1] - before[1]) * share,
        ];
      }
      rest -= segmentM;
      last = point;
    }
  }
  return last;
};

/** Points of a circle, counterclockwise from the angle `fromRad`. */
export const circle = (
  radiusM: number,
  laps = 1,
  center: PathPoint = [0, 0],
  fromRad = 0,
): ReadonlyArray<PathPoint> => {
  const points: Array<PathPoint> = [];
  const count = Math.ceil(120 * Math.abs(laps));
  for (let index = 0; index <= count; index += 1) {
    const angle = fromRad + (2 * Math.PI * laps * index) / count;
    points.push([center[0] + radiusM * Math.cos(angle), center[1] + radiusM * Math.sin(angle)]);
  }
  return points;
};

interface Stop {
  readonly atM: number;
  readonly seconds: number;
}

export interface MadeRun {
  readonly path: ReadonlyArray<PathPoint>;
  readonly speedMps?: number;
  /** A share of the speed that it changes by, as a slow wave. */
  readonly speedWave?: number;
  readonly everySec?: number;
  readonly noiseM?: number;
  /** The part of the error of a fix that comes from the fix one second before it. */
  readonly noiseMemory?: number;
  readonly seed?: number;
  readonly stops?: ReadonlyArray<Stop>;
  readonly startSec?: number;
}

export interface MadeTrack {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly powerW: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
  /** The second at which the runner reaches a distance along the path. */
  readonly secondAt: (distanceM: number) => number;
}

/** The time in steps of 0.05 seconds, so a crossing is known to better than that. */
const TICK_SEC = 0.05;

export const madeTrack = (run: MadeRun): MadeTrack => {
  const { path, speedMps = 3, speedWave = 0, everySec = 1, noiseM = 0, noiseMemory = 0 } = run;
  const random = seededRandom(run.seed ?? 1);
  const total = pathLengthM(path);
  const stops = [...(run.stops ?? [])];
  const distances: Array<number> = [0];
  let distanceM = 0;
  let restSec = 0;
  while (distanceM < total) {
    const stop = stops[0];
    if (stop !== undefined && distanceM >= stop.atM) {
      restSec = stop.seconds;
      stops.shift();
    }
    if (restSec > 0) {
      restSec -= TICK_SEC;
    } else {
      const sec = distances.length * TICK_SEC;
      distanceM += speedMps * (1 + speedWave * Math.sin(sec / 40)) * TICK_SEC;
    }
    distances.push(distanceM);
  }
  const startSec = run.startSec ?? 0;
  const elapsedSec: Array<number> = [];
  const lat: Array<number> = [];
  const lon: Array<number> = [];
  const powerW: Array<number> = [];
  const heartRateBpm: Array<number> = [];
  const memory = noiseMemory ** everySec;
  let east = gaussian(random) * noiseM;
  let north = gaussian(random) * noiseM;
  const ticks = Math.round(everySec / TICK_SEC);
  for (let tick = 0; tick < distances.length; tick += ticks) {
    const [x, y] = placeAt(path, distances[tick] ?? total);
    const point = onMap([x + east, y + north]);
    elapsedSec.push(startSec + tick * TICK_SEC);
    lat.push(point.lat);
    lon.push(point.lon);
    powerW.push(200 + (elapsedSec.length % 7));
    heartRateBpm.push(140 + (elapsedSec.length % 3));
    east = memory * east + Math.sqrt(1 - memory * memory) * gaussian(random) * noiseM;
    north = memory * north + Math.sqrt(1 - memory * memory) * gaussian(random) * noiseM;
  }
  return {
    elapsedSec,
    lat,
    lon,
    powerW,
    heartRateBpm,
    secondAt: (wantedM) => {
      let tick = 0;
      while (tick < distances.length - 1 && (distances[tick] ?? 0) < wantedM) {
        tick += 1;
      }
      return startSec + tick * TICK_SEC;
    },
  };
};

/**
 * The second at which a track passes an end of a stretch.
 *
 * The progress of a position is its way along the line: negative before the
 * end, positive after it. The passing is the second that divides a visit to
 * the end best in a part before the end and a part after it. All positions of
 * a stop then decide together on which side of the end the runner stood, so
 * the error of one position does not end a pass at the start of a stop.
 */

/** A point on the plane of a stretch, in metres. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A position of a track on the plane of a stretch. */
export interface Place extends Point {
  readonly sec: number;
  /** The track between the place before this one and this one is known. */
  readonly joined: boolean;
}

/** The part of a line before its end that gives the progress, in metres. */
const TAIL_M = 40;

/** The part of a line before its end that gives its direction there, in metres. */
const DIRECTION_M = 20;

/** The way to the side of the line that is no progress, because a position with an error lies there too, in metres. */
const SIDE_M = 10;

/** The largest progress that counts, so a place far from the end weighs no more than one near it, in metres. */
const FAR_M = 25;

/** The way back from the farthest place that is no turn, in metres. */
const TURN_M = 5;

/** The time around the passing in which the nearest place to the end counts, in seconds. */
const REFINE_SEC = 5;

/** The end of a line: its last points, and its direction there as a vector of length 1. */
export interface LineEnd {
  readonly tail: ReadonlyArray<Point>;
  readonly end: Point;
  readonly direction: Point;
}

/** The end of a line that is known as points in order. */
export const lineEndOf = (line: ReadonlyArray<Point>): LineEnd | null => {
  const end = line[line.length - 1];
  if (end === undefined) {
    return null;
  }
  const tail: Array<Point> = [end];
  let from = end;
  let lengthM = 0;
  for (let index = line.length - 2; index >= 0 && lengthM < TAIL_M; index -= 1) {
    const point = line[index];
    const next = tail[0];
    if (point !== undefined && next !== undefined) {
      from = lengthM < DIRECTION_M ? point : from;
      lengthM += Math.hypot(next.x - point.x, next.y - point.y);
      tail.unshift(point);
    }
  }
  const x = end.x - from.x;
  const y = end.y - from.y;
  const size = Math.hypot(x, y);
  return { tail, end, direction: size === 0 ? { x: 0, y: 0 } : { x: x / size, y: y / size } };
};

/** The progress of a point: the way along the line to its end, or the way past the end. */
const progressM = ({ direction, end, tail }: LineEnd, { x, y }: Point): number => {
  let nearestM = Infinity;
  let leftM = 0;
  let restM = 0;
  for (let index = tail.length - 1; index > 0; index -= 1) {
    const from = tail[index - 1] ?? end;
    const to = tail[index] ?? end;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const segmentM = Math.hypot(dx, dy);
    const along = segmentM === 0 ? 0 : ((x - from.x) * dx + (y - from.y) * dy) / segmentM ** 2;
    const share = Math.min(1, Math.max(0, along));
    const sideM = Math.hypot(from.x + dx * share - x, from.y + dy * share - y);
    if (sideM < nearestM) {
      nearestM = sideM;
      leftM = restM + segmentM * (1 - share);
    }
    restM += segmentM;
  }
  const aheadM = (x - end.x) * direction.x + (y - end.y) * direction.y;
  const besideM = nearestM - SIDE_M;
  const progress = leftM > 0 ? Math.max(0, besideM) - leftM : Math.max(0, aheadM, besideM);
  return Math.min(FAR_M, Math.max(-FAR_M, progress));
};

/** The progress at one second of a visit. */
interface Progress {
  readonly sec: number;
  readonly m: number;
}

/** The progress of the places of a visit, up to the last one that is near the farthest one. A runner who turns at the end goes back after it. */
const visitProgress = (
  places: ReadonlyArray<Place>,
  end: LineEnd,
  fromSec: number,
  toSec: number,
): ReadonlyArray<Progress> => {
  const progress: Array<Progress> = [];
  let farthestM = -Infinity;
  for (const place of places) {
    if (place.sec >= fromSec && place.sec <= toSec) {
      const m = progressM(end, place);
      farthestM = Math.max(farthestM, m);
      progress.push({ sec: place.sec, m });
    }
  }
  while ((progress[progress.length - 1]?.m ?? Infinity) < farthestM - TURN_M) {
    progress.pop();
  }
  return progress;
};

/** The second that divides the progress best in a part below `borderM` and a part above it. */
const dividingSec = (progress: ReadonlyArray<Progress>, borderM: number): number | null => {
  let previous = progress[0];
  if (previous === undefined) {
    return null;
  }
  let best = { sec: previous.sec, sum: 0 };
  let sum = 0;
  for (const at of progress) {
    sum += ((at.m + previous.m) / 2 - borderM) * (at.sec - previous.sec);
    if (sum < best.sum) {
      best = { sec: at.sec, sum };
    }
    previous = at;
  }
  return best.sec;
};

/** The nearest place of one segment of a track to a point, inside a time range. */
interface NearPlace {
  readonly sec: number;
  readonly distanceM: number;
}

const nearOnSegment = (
  a: Place,
  b: Place,
  { x, y }: Point,
  fromSec: number,
  toSec: number,
): NearPlace => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const squared = dx * dx + dy * dy;
  const span = b.sec - a.sec;
  const low = Math.min(1, Math.max(0, (fromSec - a.sec) / span));
  const high = Math.min(1, Math.max(0, (toSec - a.sec) / span));
  const nearest = squared === 0 ? 0 : ((x - a.x) * dx + (y - a.y) * dy) / squared;
  const share = Math.min(high, Math.max(low, nearest));
  return {
    sec: a.sec + span * share,
    distanceM: Math.hypot(a.x + dx * share - x, a.y + dy * share - y),
  };
};

/** The nearest known place to a point between the place before `place` and `place`, inside a time range. */
const nearUpTo = (
  previous: Place | null,
  place: Place,
  point: Point,
  fromSec: number,
  toSec: number,
): NearPlace | null => {
  if (place.joined && previous !== null && previous.sec <= toSec) {
    return nearOnSegment(previous, place, point, fromSec, toSec);
  }
  return place.sec > toSec
    ? null
    : { sec: place.sec, distanceM: Math.hypot(place.x - point.x, place.y - point.y) };
};

/** The nearest place of a track to a point in a time range, or `null` without a known place. */
const nearestPlace = (
  places: ReadonlyArray<Place>,
  point: Point,
  fromSec: number,
  toSec: number,
): NearPlace | null => {
  let best: NearPlace | null = null;
  let previous: Place | null = null;
  for (const place of places) {
    const near = place.sec < fromSec ? null : nearUpTo(previous, place, point, fromSec, toSec);
    if (near !== null && (best === null || near.distanceM < best.distanceM)) {
      best = near;
    }
    previous = place;
  }
  return best;
};

/**
 * The second at which a track passes the end of a line in a visit from
 * `fromSec` to `toSec`, or `null` when no known place there is inside
 * `radiusM`. A stop with a progress below `borderM` is before the end, so a
 * border above zero gives the longer time for a stop on the end.
 */
export const passingSec = (
  places: ReadonlyArray<Place>,
  end: LineEnd,
  fromSec: number,
  toSec: number,
  radiusM: number,
  borderM: number,
): number | null => {
  const sec = dividingSec(visitProgress(places, end, fromSec, toSec), borderM);
  if (sec === null) {
    return null;
  }
  const near = nearestPlace(
    places,
    end.end,
    Math.max(fromSec, sec - REFINE_SEC),
    Math.min(toSec, sec + REFINE_SEC),
  );
  return near === null || near.distanceM > radiusM ? null : near.sec;
};

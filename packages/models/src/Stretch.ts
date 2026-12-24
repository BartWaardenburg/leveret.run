/**
 * The passes of a run over a Personal Stretch: a track with times and a line
 * in, the start and the end of each pass out.
 *
 * The track and the line become points at one spacing. An alignment then
 * walks both of them in order from the start of the line to its end. Each
 * step where the two lie more than `STRETCH_NEAR_M` apart costs its length,
 * so a detour, a shortcut and a GPS gap all use the same budget. The other
 * direction reaches the end of the line before its start, so it gives no pass.
 */
import { computeEfficiency } from "./Load.ts";
import { decodePolyline, EARTH_RADIUS_M, encodePolyline, type GeoPoint } from "./Route.ts";
import { type LineEnd, lineEndOf, passingSec, type Place, type Point } from "./StretchEnd.ts";

/** The largest distance of a pass to each end of the line, in metres. */
export const STRETCH_END_RADIUS_M = 25;

/** The largest distance of the track to the line at one place, in metres. */
export const STRETCH_NEAR_M = 30;

/** The part of the line that the track can miss or add. */
export const STRETCH_MISS_SHARE = 0.1;

/** The shortest line with matching, in metres. Below it, the circles around its two ends overlap. */
export const STRETCH_MIN_LINE_M = 2 * STRETCH_END_RADIUS_M;

/** Two positions farther apart than this have no known track between them, in metres. */
const GAP_M = 50;

/** The time on each side of a position that the smoothing uses, in seconds. */
const SMOOTH_SEC = 2;

/** The distance between two points of a stored line, in metres. */
const LINE_SPACING_M = 10;

/** The bounds of the distance between two aligned points, in metres. */
const MIN_STEP_M = 2;
const MAX_STEP_M = 10;

/** The number of steps of a short line. */
const LINE_STEPS = 50;

/** The steps off the line that a visit to an end can add, as with one bad position there. */
const VISIT_SLACK_STEPS = 2.5;

/**
 * A stop up to this far past an end counts in the time. The error of the
 * positions hides on which side of the end it was, and a time that is too
 * long is no false best. In metres.
 */
const STOP_MARGIN_M = 4;

/** The part of the way of a pass that the next one can share, as on a loop with a range just over one lap. */
const OVERLAP_SHARE = 0.1;

/** The part of the range that the runner chose that another pass can share. */
const SOURCE_OVERLAP_SHARE = 0.5;

/** A runner who stays inside this distance rests or stands, also when the position drifts. In metres. */
const REST_RADIUS_M = 25;

/**
 * The least way of a pass, as a part of the line. A line that comes back to
 * its own start can seem to end a few seconds after it starts.
 */
const LEAST_WAY_SHARE = 0.5;

/** The longest time from a bound of a range to a known position, in seconds. */
const RANGE_FIX_SEC = 10;

/** The space around a track box: the end radius and the rounding of a stored line, in metres. */
const BOX_PADDING_M = STRETCH_END_RADIUS_M + 5;

const METRES_PER_DEGREE = (EARTH_RADIUS_M * Math.PI) / 180;

/** The sample columns of a run that the matcher reads. */
export interface StretchColumns {
  readonly elapsedSec: ReadonlyArray<number>;
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly powerW: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
}

/** A time range of a recording, in seconds from its start. */
export interface StretchRange {
  readonly startSec: number;
  readonly endSec: number;
}

/** One pass over a stretch with its mean power and heart rate. */
export interface StretchEffort {
  readonly startSec: number;
  readonly elapsedSeconds: number;
  readonly averagePowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly efficiencyWPerBpm: number | null;
}

/** The degrees that hold a track with a space around it. */
export interface TrackBox {
  readonly minLat: number;
  readonly minLon: number;
  readonly maxLat: number;
  readonly maxLon: number;
}

/** The known positions of a run in time order, without GPS spikes and smoothed. */
export interface StretchTrack {
  readonly fixes: ReadonlyArray<TrackFix>;
}

interface TrackFix extends GeoPoint {
  readonly sec: number;
  /** The track between the fix before this one and this one is known. */
  readonly joined: boolean;
}

/** Points at one spacing. A point in a GPS gap is not known. */
interface Steps {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly known: Uint8Array;
  readonly sec: Float64Array;
}

/** Indexes from `from` to `to`, both included. */
interface Span {
  readonly from: number;
  readonly to: number;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

const shortLon = (delta: number): number => {
  if (delta > 180) {
    return delta - 360;
  }
  return delta < -180 ? delta + 360 : delta;
};

/** The distance between two near positions, in metres. */
const flatDistanceM = (a: GeoPoint, b: GeoPoint): number =>
  Math.hypot(
    (b.lat - a.lat) * METRES_PER_DEGREE,
    shortLon(b.lon - a.lon) * METRES_PER_DEGREE * Math.cos((a.lat * Math.PI) / 180),
  );

interface RawFix extends GeoPoint {
  readonly sec: number;
}

const isPosition = (
  lat: number | null | undefined,
  lon: number | null | undefined,
): lat is number =>
  lat !== null &&
  lat !== undefined &&
  lon !== null &&
  lon !== undefined &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180 &&
  // A receiver without a position can write zero for both.
  !(lat === 0 && lon === 0);

const readFixes = (
  { elapsedSec, lat, lon }: Pick<StretchColumns, "elapsedSec" | "lat" | "lon">,
  range: StretchRange | null,
): ReadonlyArray<RawFix> => {
  const fixes: Array<RawFix> = [];
  let last = -Infinity;
  for (const [index, sec] of elapsedSec.entries()) {
    const latitude = lat[index];
    const longitude = lon[index];
    const isInside = range === null || (sec >= range.startSec && sec <= range.endSec);
    if (isInside && sec > last && isPosition(latitude, longitude)) {
      fixes.push({ sec, lat: latitude, lon: longitude ?? 0 });
      last = sec;
    }
  }
  return fixes;
};

/** The fixes without each one that jumps away from its two neighbours, which lie together. */
const withoutSpikes = (fixes: ReadonlyArray<RawFix>): ReadonlyArray<RawFix> => {
  const kept: Array<RawFix> = [];
  for (const [index, fix] of fixes.entries()) {
    const before = kept[kept.length - 1];
    const after = fixes[index + 1];
    const isSpike =
      before !== undefined &&
      after !== undefined &&
      flatDistanceM(before, fix) > GAP_M &&
      flatDistanceM(fix, after) > GAP_M &&
      flatDistanceM(before, after) <= GAP_M;
    if (!isSpike) {
      kept.push(fix);
    }
  }
  return kept;
};

/** The two fixes at `offset` places from a fix, or `null` when a gap or too much time is between them. */
const nearPair = (
  fixes: ReadonlyArray<TrackFix>,
  index: number,
  offset: number,
  { sec }: TrackFix,
): readonly [TrackFix, TrackFix] | null => {
  const before = fixes[index - offset];
  const after = fixes[index + offset];
  if (before === undefined || after === undefined) {
    return null;
  }
  const isJoined = after.joined && fixes[index - offset + 1]?.joined === true;
  return isJoined && sec - before.sec <= SMOOTH_SEC && after.sec - sec <= SMOOTH_SEC
    ? [before, after]
    : null;
};

/** The mean position of a fix and the same number of near fixes on each side. */
const smoothed = (fixes: ReadonlyArray<TrackFix>, index: number, fix: TrackFix): TrackFix => {
  let lat = 0;
  let lon = 0;
  let count = 1;
  let pair = nearPair(fixes, index, 1, fix);
  for (let offset = 2; pair !== null; offset += 1) {
    for (const near of pair) {
      lat += near.lat - fix.lat;
      lon += shortLon(near.lon - fix.lon);
      count += 1;
    }
    pair = nearPair(fixes, index, offset, fix);
  }
  return { ...fix, lat: fix.lat + lat / count, lon: fix.lon + lon / count };
};

/**
 * The track of a run for the matcher. With a range, the track holds only the
 * positions in it, so no pass goes outside a trim.
 */
export const stretchTrack = (
  columns: Pick<StretchColumns, "elapsedSec" | "lat" | "lon">,
  range: StretchRange | null = null,
): StretchTrack => {
  const joined: Array<TrackFix> = [];
  let previous: RawFix | null = null;
  for (const fix of withoutSpikes(readFixes(columns, range))) {
    joined.push({ ...fix, joined: previous !== null && flatDistanceM(previous, fix) <= GAP_M });
    previous = fix;
  }
  const fixes: Array<TrackFix> = [];
  for (const [index, fix] of joined.entries()) {
    fixes.push(smoothed(joined, index, fix));
  }
  return { fixes };
};

/** The box of a track with its padding, or `null` for a run without a position. */
export const trackBox = ({ fixes }: StretchTrack): TrackBox | null => {
  if (fixes.length === 0) {
    return null;
  }
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (const { lat, lon } of fixes) {
    minLat = Math.min(minLat, lat);
    minLon = Math.min(minLon, lon);
    maxLat = Math.max(maxLat, lat);
    maxLon = Math.max(maxLon, lon);
  }
  const latPadding = BOX_PADDING_M / METRES_PER_DEGREE;
  const farLat = Math.max(Math.abs(minLat), Math.abs(maxLat));
  const lonPadding = latPadding / Math.max(1e-6, Math.cos((farLat * Math.PI) / 180));
  return {
    minLat: minLat - latPadding,
    minLon: minLon - lonPadding,
    maxLat: maxLat + latPadding,
    maxLon: maxLon + lonPadding,
  };
};

const betweenFixes = (before: TrackFix, after: TrackFix, sec: number): GeoPoint => {
  const share = (sec - before.sec) / (after.sec - before.sec);
  return {
    lat: before.lat + (after.lat - before.lat) * share,
    lon: before.lon + shortLon(after.lon - before.lon) * share,
  };
};

/** The position at a second of the track, or `null` where the track is not known. */
const positionAt = (fixes: ReadonlyArray<TrackFix>, sec: number): GeoPoint | null => {
  let before: TrackFix | null = null;
  for (const fix of fixes) {
    if (fix.sec === sec) {
      return fix;
    }
    if (fix.sec > sec) {
      return before !== null && fix.joined ? betweenFixes(before, fix, sec) : null;
    }
    before = fix;
  }
  return null;
};

/** The points of a line with a distance of at least `LINE_SPACING_M` between them, and its last point. */
const spaced = (points: ReadonlyArray<GeoPoint>): ReadonlyArray<GeoPoint> => {
  const kept: Array<GeoPoint> = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (last === undefined || flatDistanceM(last, point) >= LINE_SPACING_M) {
      kept.push(point);
    }
  }
  const end = points[points.length - 1];
  if (end !== undefined && end !== kept[kept.length - 1]) {
    kept.push(end);
  }
  return kept;
};

const lengthM = (points: ReadonlyArray<GeoPoint>): number => {
  let total = 0;
  let previous: GeoPoint | null = null;
  for (const point of points) {
    total += previous === null ? 0 : flatDistanceM(previous, point);
    previous = point;
  }
  return total;
};

/** The fixes in a time range, and the length of the gaps between them. */
const fixesInRange = (
  fixes: ReadonlyArray<TrackFix>,
  { endSec, startSec }: StretchRange,
): { readonly inside: ReadonlyArray<TrackFix>; readonly gapM: number } => {
  const inside: Array<TrackFix> = [];
  let gapM = 0;
  for (const fix of fixes) {
    if (fix.sec >= startSec && fix.sec <= endSec) {
      const previous = inside[inside.length - 1];
      gapM += previous === undefined || fix.joined ? 0 : flatDistanceM(previous, fix);
      inside.push(fix);
    }
  }
  return { inside, gapM };
};

/** The position at a bound of a range, or the nearest fix in the range when it is not far in time. */
const boundOf = (
  fixes: ReadonlyArray<TrackFix>,
  sec: number,
  nearest: TrackFix | undefined,
): GeoPoint | null => {
  const isNear = nearest !== undefined && Math.abs(nearest.sec - sec) <= RANGE_FIX_SEC;
  return positionAt(fixes, sec) ?? (isNear ? nearest : null);
};

/**
 * The line of a time range of a track as an encoded polyline, or `null` when
 * the range gives no line to match: no position at one of its ends, too many
 * gaps, or a line below `STRETCH_MIN_LINE_M`.
 */
export const stretchLine = ({ fixes }: StretchTrack, range: StretchRange): string | null => {
  const { gapM, inside } = fixesInRange(fixes, range);
  const start = boundOf(fixes, range.startSec, inside[0]);
  const end = boundOf(fixes, range.endSec, inside[inside.length - 1]);
  if (start === null || end === null) {
    return null;
  }
  const line = spaced([start, ...inside, end]);
  const total = lengthM(line);
  return total < STRETCH_MIN_LINE_M || gapM > total * STRETCH_MISS_SHARE
    ? null
    : encodePolyline(line);
};

/** The two ends of an encoded line, or `null` for a line without two points. */
export const lineEnds = (
  line: string,
): { readonly start: GeoPoint; readonly end: GeoPoint } | null => {
  const points = decodePolyline(line);
  const start = points[0];
  const end = points[points.length - 1];
  return start === undefined || end === undefined || points.length < 2 ? null : { start, end };
};

/** Positions on a flat projection around `origin`. The track and the line use one, so a scale error is in both. */
const toPlaces = (fixes: ReadonlyArray<TrackFix>, origin: GeoPoint): ReadonlyArray<Place> => {
  const lonScale = METRES_PER_DEGREE * Math.cos((origin.lat * Math.PI) / 180);
  const places: Array<Place> = [];
  for (const { joined, lat, lon, sec } of fixes) {
    places.push({
      sec,
      x: shortLon(lon - origin.lon) * lonScale,
      y: (lat - origin.lat) * METRES_PER_DEGREE,
      joined,
    });
  }
  return places;
};

/** Steps that grow at their end. */
interface OpenSteps {
  readonly x: Array<number>;
  readonly y: Array<number>;
  readonly known: Array<number>;
  readonly sec: Array<number>;
}

const addStep = (
  steps: OpenSteps,
  { sec, x, y }: Pick<Place, "x" | "y" | "sec">,
  isKnown: boolean,
): void => {
  steps.x.push(x);
  steps.y.push(y);
  steps.known.push(isKnown ? 1 : 0);
  steps.sec.push(sec);
};

/** Adds the points between two places, the first one at `firstM`. Gives the way left after the last one. */
const addSegment = (
  steps: OpenSteps,
  from: Place,
  to: Place,
  spacingM: number,
  firstM: number,
): number => {
  const segmentM = Math.hypot(to.x - from.x, to.y - from.y);
  let at = firstM;
  for (; at <= segmentM; at += spacingM) {
    const share = at / segmentM;
    addStep(
      steps,
      {
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
        sec: from.sec + (to.sec - from.sec) * share,
      },
      to.joined,
    );
  }
  return segmentM - (at - spacingM);
};

/**
 * Points along a track, one each `stepM`. A gap gives points that are not
 * known, `maxGapPoints` at most, because that many already end each pass.
 */
const toSteps = (places: ReadonlyArray<Place>, stepM: number, maxGapPoints: number): Steps => {
  const steps: OpenSteps = { x: [], y: [], known: [], sec: [] };
  let previous: Place | null = null;
  let restM = 0;
  for (const place of places) {
    if (previous === null) {
      addStep(steps, place, true);
    } else if (place.joined) {
      restM = addSegment(steps, previous, place, stepM, stepM - restM);
    } else {
      const gapM = Math.hypot(place.x - previous.x, place.y - previous.y);
      const spacingM = Math.max(stepM, gapM / maxGapPoints);
      addSegment(steps, previous, place, spacingM, spacingM);
      addStep(steps, place, true);
      restM = 0;
    }
    previous = place;
  }
  if (previous !== null && restM > 0) {
    addStep(steps, previous, true);
  }
  return {
    x: Float64Array.from(steps.x),
    y: Float64Array.from(steps.y),
    known: Uint8Array.from(steps.known),
    sec: Float64Array.from(steps.sec),
  };
};

const reversedSteps = ({ known, sec, x, y }: Steps): Steps => ({
  x: x.toReversed(),
  y: y.toReversed(),
  known: known.toReversed(),
  sec: sec.toReversed().map((value) => -value),
});

const reversedPlaces = (places: ReadonlyArray<Place>): ReadonlyArray<Place> => {
  const reversed: Array<Place> = [];
  for (let index = places.length - 1; index >= 0; index -= 1) {
    const place = places[index];
    if (place !== undefined) {
      reversed.push({ ...place, sec: -place.sec, joined: places[index + 1]?.joined ?? false });
    }
  }
  return reversed;
};

const stepDistanceM = (track: Steps, index: number, { x, y }: Point): number =>
  track.known[index] === 1
    ? Math.hypot((track.x[index] ?? Infinity) - x, (track.y[index] ?? Infinity) - y)
    : Infinity;

/** The parts of a track near a place. A part ends when the track goes twice the radius away. */
const visitsOf = (track: Steps, place: Point, stepM: number): ReadonlyArray<Span> => {
  const visits: Array<Span> = [];
  let from = -1;
  for (let index = 0; index < track.x.length; index += 1) {
    const distanceM = stepDistanceM(track, index, place);
    if (from < 0 && distanceM <= STRETCH_END_RADIUS_M + stepM / 2) {
      from = index;
    } else if (from >= 0 && distanceM > 2 * STRETCH_END_RADIUS_M) {
      visits.push({ from, to: index - 1 });
      from = -1;
    }
  }
  if (from >= 0) {
    visits.push({ from, to: track.x.length - 1 });
  }
  return visits;
};

/** One row of the alignment: the lowest cost of each point of the line at one point of the track. */
interface Row {
  readonly cost: Float64Array;
  low: number;
  high: number;
}

const emptyRow = (size: number): Row => ({
  cost: new Float64Array(size).fill(Infinity),
  low: size,
  high: -1,
});

const clearRow = (row: Row): void => {
  if (row.high >= row.low) {
    row.cost.fill(Infinity, row.low, row.high + 1);
  }
  row.low = row.cost.length;
  row.high = -1;
};

interface Alignment {
  readonly track: Steps;
  readonly line: Steps;
  readonly stepM: number;
  readonly budgetM: number;
}

/** The place of a step. A step that is not known has no number, so it is near no point. */
const placeOfStep = (steps: Steps, index: number): Point =>
  steps.known[index] === 1
    ? { x: steps.x[index] ?? NaN, y: steps.y[index] ?? NaN }
    : { x: NaN, y: NaN };

const isNearStep = (line: Steps, at: number, { x, y }: Point): boolean => {
  const dx = (line.x[at] ?? NaN) - x;
  const dy = (line.y[at] ?? NaN) - y;
  return dx * dx + dy * dy <= STRETCH_NEAR_M * STRETCH_NEAR_M;
};

/** The cost of a pass that starts here: nothing near the start of the line. */
const startCost = (line: Steps, place: Point): number =>
  isNearStep(line, 0, place) ? 0 : Infinity;

/** Fills the row of one point of the track from the row before it. */
const advance = (
  { budgetM, line, stepM, track }: Alignment,
  index: number,
  previous: Row,
  row: Row,
  isStart: boolean,
): void => {
  clearRow(row);
  const { cost } = row;
  const before = previous.cost;
  const size = cost.length;
  const place = placeOfStep(track, index);
  const first = isStart ? 0 : previous.low;
  const lastOpen = Math.max(previous.high + 1, first);
  let diagonal = isStart ? startCost(line, place) : Infinity;
  let beside = Infinity;
  for (let at = first; at < size && (at <= lastOpen || beside <= budgetM); at += 1) {
    const above = before[at] ?? Infinity;
    beside = Math.min(diagonal, above, beside) + (isNearStep(line, at, place) ? 0 : stepM);
    diagonal = above;
    if (beside <= budgetM) {
      cost[at] = beside;
      row.low = Math.min(row.low, at);
      row.high = at;
    }
  }
};

/** One point of a visit to the end of the line. */
interface Reached {
  readonly costM: number;
  /** The point lies inside the radius around the end. */
  readonly isInside: boolean;
}

/**
 * The first part of a visit that reaches the end of the line with about the
 * lowest cost. Only a part with a point inside the radius counts.
 */
const cheapestSpan = (
  points: ReadonlyArray<Reached>,
  from: number,
  slackM: number,
): Span | null => {
  let best = Infinity;
  for (const { costM, isInside } of points) {
    best = isInside ? Math.min(best, costM) : best;
  }
  if (best === Infinity) {
    return null;
  }
  let start = -1;
  let hasInside = false;
  for (const [index, { costM, isInside }] of points.entries()) {
    if (costM <= best + slackM) {
      start = start < 0 ? index : start;
      hasInside ||= isInside;
    } else if (hasInside) {
      return { from: from + start, to: from + index - 1 };
    } else {
      start = -1;
    }
  }
  return { from: from + start, to: from + points.length - 1 };
};

/** An alignment in progress. `row` belongs to the point of the track before `index`. */
interface Walk {
  readonly alignment: Alignment;
  readonly start: Span;
  index: number;
  row: Row;
  spare: Row;
}

/** What the row of the walk gives for the end of the line. */
const reachedNow = ({ alignment: { line, stepM, track }, index, row }: Walk): Reached => {
  const last = line.x.length - 1;
  const end = placeOfStep(line, last);
  return {
    costM: row.cost[last] ?? Infinity,
    isInside: stepDistanceM(track, index, end) <= STRETCH_END_RADIUS_M + stepM / 2,
  };
};

/** Walks to the end of one visit. Gives the part of the visit that reaches the end of the line. */
const reachVisit = (walk: Walk, visit: Span): Span | null => {
  const points: Array<Reached> = [];
  for (; walk.index <= visit.to; walk.index += 1) {
    const isStart = walk.index <= walk.start.to;
    advance(walk.alignment, walk.index, walk.row, walk.spare, isStart);
    [walk.row, walk.spare] = [walk.spare, walk.row];
    if (walk.index >= visit.from) {
      points.push(reachedNow(walk));
    } else if (walk.row.high < 0 && !isStart) {
      return null;
    }
  }
  return cheapestSpan(points, walk.index - points.length, VISIT_SLACK_STEPS * walk.alignment.stepM);
};

/**
 * Walks the track and the line in order from `start` to the first of the
 * `ends` that the line reaches inside the budget. Gives the part of the track
 * there, or `null` when no end is reached.
 */
const follow = (alignment: Alignment, start: Span, ends: ReadonlyArray<Span>): Span | null => {
  const size = alignment.line.x.length;
  const walk: Walk = {
    alignment,
    start,
    index: start.from,
    row: emptyRow(size),
    spare: emptyRow(size),
  };
  for (const end of ends) {
    const reached = end.to < start.from ? null : reachVisit(walk, end);
    if (reached !== null) {
      return reached;
    }
    if (walk.row.high < 0 && walk.index > start.to) {
      return null;
    }
  }
  return null;
};

/** One way over the line: the alignment, the places of its track, and the end of its line. */
interface Direction {
  readonly alignment: Alignment;
  readonly places: ReadonlyArray<Place>;
  readonly end: LineEnd;
}

/** The two seconds at which a track can pass an end: with each doubtful stop, and without one. */
interface Passing {
  readonly longSec: number;
  readonly shortSec: number;
}

/** The passing of the end of the line in a part of the track, or `null` outside the radius. */
const passingOf = ({ alignment, end, places }: Direction, { from, to }: Span): Passing | null => {
  const { sec } = alignment.track;
  const at = (borderM: number): number | null =>
    passingSec(places, end, sec[from] ?? 0, sec[to] ?? 0, STRETCH_END_RADIUS_M, borderM);
  const longSec = at(STOP_MARGIN_M);
  const shortSec = at(-STOP_MARGIN_M);
  return longSec === null || shortSec === null
    ? null
    : { longSec: Math.max(longSec, shortSec), shortSec: Math.min(longSec, shortSec) };
};

/** A pass with its shortest time, which has no doubtful stop. */
interface Pass extends StretchRange {
  readonly core: StretchRange;
}

/**
 * The way of a track in a time range, in metres. It counts from one place to
 * the next one that is `REST_RADIUS_M` away, so a rest adds almost no way.
 */
const wayM = (places: ReadonlyArray<Place>, { endSec, startSec }: StretchRange): number => {
  let countedM = 0;
  let openM = 0;
  let from: Place | null = null;
  for (const place of places) {
    if (place.sec >= startSec && place.sec <= endSec) {
      from ??= place;
      openM = Math.hypot(place.x - from.x, place.y - from.y);
      if (openM >= REST_RADIUS_M) {
        countedM += openM;
        openM = 0;
        from = place;
      }
    }
  }
  return countedM + openM;
};

/**
 * Tells if a pass has less than `share` of the way of another range of its
 * track. The times do not tell this, because a rest can be longer than a pass.
 */
const isApart = (
  places: ReadonlyArray<Place>,
  range: StretchRange,
  pass: StretchRange,
  share: number,
): boolean => {
  const sharedM = wayM(places, {
    startSec: Math.max(range.startSec, pass.startSec),
    endSec: Math.min(range.endSec, pass.endSec),
  });
  return sharedM < wayM(places, range) * share;
};

/**
 * Tells if a pass is another attempt than the range that the runner chose. The
 * store knows an attempt by the second of its start, so two attempts never
 * start within one second.
 */
const isOtherAttempt = (
  places: ReadonlyArray<Place>,
  source: StretchRange,
  pass: StretchRange,
): boolean =>
  Math.abs(pass.startSec - source.startSec) >= 1 &&
  isApart(places, source, pass, SOURCE_OVERLAP_SHARE);

const byEndThenLatestStart = ({ core: a }: Pass, { core: b }: Pass): number =>
  a.endSec - b.endSec || b.startSec - a.startSec;

/**
 * The passes that do not cover the same way at the same time. For one end, the
 * latest start counts. A rest on the start of a loop can count in the lap
 * before it and in the lap after it.
 */
const separatePasses = (
  places: ReadonlyArray<Place>,
  passes: ReadonlyArray<Pass>,
): ReadonlyArray<Pass> => {
  const kept: Array<Pass> = [];
  for (const pass of [...passes].sort(byEndThenLatestStart)) {
    const last = kept[kept.length - 1];
    if (last === undefined || isApart(places, last.core, pass.core, OVERLAP_SHARE)) {
      kept.push(pass);
    }
  }
  return kept;
};

/** The line in both directions against the track, which the matcher walks from each end. */
interface Match {
  readonly forward: Direction;
  readonly backward: Direction;
}

const pointsOf = ({ x, y }: Steps): ReadonlyArray<Point> => {
  const points: Array<Point> = [];
  for (const [index, value] of x.entries()) {
    points.push({ x: value, y: y[index] ?? 0 });
  }
  return points;
};

const matchOf = (
  fixes: ReadonlyArray<TrackFix>,
  points: ReadonlyArray<GeoPoint>,
  origin: GeoPoint,
): Match | null => {
  const totalM = lengthM(points);
  const stepM = clamp(totalM / LINE_STEPS, MIN_STEP_M, MAX_STEP_M);
  const maxGapPoints = Math.ceil(totalM / stepM) + 1;
  const lineFixes: Array<TrackFix> = [];
  for (const [sec, point] of points.entries()) {
    lineFixes.push({ ...point, sec, joined: sec > 0 });
  }
  const line = toSteps(toPlaces(lineFixes, origin), stepM, maxGapPoints);
  const places = toPlaces(fixes, origin);
  const track = toSteps(places, stepM, maxGapPoints);
  const shared = { stepM, budgetM: totalM * STRETCH_MISS_SHARE };
  const end = lineEndOf(pointsOf(line));
  const start = lineEndOf(pointsOf(reversedSteps(line)));
  if (end === null || start === null) {
    return null;
  }
  return {
    forward: {
      alignment: { ...shared, track, line },
      places,
      end,
    },
    backward: {
      alignment: { ...shared, track: reversedSteps(track), line: reversedSteps(line) },
      places: reversedPlaces(places),
      end: start,
    },
  };
};

/**
 * The pass from one visit to the start of the line, or `null`. The walk back
 * from the end that it reaches finds the last start before that end.
 */
const passFrom = (
  { backward, forward }: Match,
  start: Span,
  ends: ReadonlyArray<Span>,
): Pass | null => {
  const lastIndex = forward.alignment.track.x.length - 1;
  const mirrored = ({ from, to }: Span): Span => ({ from: lastIndex - to, to: lastIndex - from });
  const reachedEnd = follow(forward.alignment, start, ends);
  if (reachedEnd === null) {
    return null;
  }
  const reachedStart = follow(backward.alignment, mirrored(reachedEnd), [mirrored(start)]);
  if (reachedStart === null) {
    return null;
  }
  const end = passingOf(forward, reachedEnd);
  const mirroredStart = passingOf(backward, reachedStart);
  if (end === null || mirroredStart === null || end.shortSec <= -mirroredStart.shortSec) {
    return null;
  }
  return {
    startSec: -mirroredStart.longSec,
    endSec: end.longSec,
    core: { startSec: -mirroredStart.shortSec, endSec: end.shortSec },
  };
};

/**
 * The passes of a track over an encoded line, in time order. A pass starts
 * and ends at the places on the track nearest to the two ends of the line,
 * and follows the line in order between them. A stop counts in its time.
 * The pass over the way of `source` is left out.
 */
export const stretchPasses = (
  { fixes }: StretchTrack,
  encodedLine: string,
  source: StretchRange | null = null,
): ReadonlyArray<StretchRange> => {
  const points = decodePolyline(encodedLine);
  const origin = points[0];
  const totalM = lengthM(points);
  if (origin === undefined || totalM < STRETCH_MIN_LINE_M || fixes.length < 2) {
    return [];
  }
  const match = matchOf(fixes, points, origin);
  if (match === null) {
    return [];
  }
  const { alignment, end, places } = match.forward;
  const ends = visitsOf(alignment.track, end.end, alignment.stepM);
  const passes: Array<Pass> = [];
  for (const start of visitsOf(alignment.track, match.backward.end.end, alignment.stepM)) {
    const pass = passFrom(match, start, ends);
    if (pass !== null && wayM(places, pass.core) >= totalM * LEAST_WAY_SHARE) {
      passes.push(pass);
    }
  }
  const ranges: Array<StretchRange> = [];
  for (const pass of separatePasses(places, passes)) {
    if (source === null || isOtherAttempt(places, source, pass)) {
      ranges.push({ startSec: pass.startSec, endSec: pass.endSec });
    }
  }
  return ranges;
};

const rounded = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const meanInRange = (
  { elapsedSec }: StretchColumns,
  values: ReadonlyArray<number | null>,
  { endSec, startSec }: StretchRange,
  isValid: (value: number) => boolean,
): number | null => {
  let total = 0;
  let count = 0;
  for (const [index, sec] of elapsedSec.entries()) {
    const value = values[index] ?? null;
    if (sec >= startSec && sec <= endSec && value !== null && isValid(value)) {
      total += value;
      count += 1;
    }
  }
  return count === 0 ? null : rounded(total / count, 1);
};

/** The time, the mean power and the mean heart rate of a range of a recording. */
export const stretchEffort = (columns: StretchColumns, range: StretchRange): StretchEffort => {
  const averagePowerW = meanInRange(columns, columns.powerW, range, (watts) => watts >= 0);
  const averageHeartRateBpm = meanInRange(columns, columns.heartRateBpm, range, (bpm) => bpm > 0);
  const efficiency =
    averagePowerW === null || averageHeartRateBpm === null
      ? null
      : computeEfficiency(averagePowerW, averageHeartRateBpm);
  return {
    startSec: rounded(range.startSec, 1),
    elapsedSeconds: rounded(range.endSec - range.startSec, 1),
    averagePowerW,
    averageHeartRateBpm,
    efficiencyWPerBpm: efficiency === null ? null : rounded(efficiency, 3),
  };
};

/** Tells if a range of a recording lies inside its trim. */
export const isInsideTrim = (range: StretchRange, trim: StretchRange | null): boolean =>
  trim === null || (range.startSec >= trim.startSec && range.endSec <= trim.endSec);

/**
 * The efforts of a run on a stretch, in time order. `source` is the range
 * that made the stretch, when it comes from this run. That range is an effort
 * as the runner chose it, and the pass over the same way is not a second one.
 * A stretch without a line has no other effort.
 */
export const stretchEfforts = (
  columns: StretchColumns,
  track: StretchTrack,
  line: string | null,
  source: StretchRange | null,
): ReadonlyArray<StretchEffort> => {
  const ranges: Array<StretchRange> = source === null ? [] : [source];
  if (line !== null) {
    ranges.push(...stretchPasses(track, line, source));
  }
  const efforts: Array<StretchEffort> = [];
  for (const range of [...ranges].sort((a, b) => a.startSec - b.startSec)) {
    efforts.push(stretchEffort(columns, range));
  }
  return efforts;
};

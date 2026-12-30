/**
 * What a map draws, as a Schema for the props of `MapCanvas` and the args of
 * its mount, and the builders of that data from a run and from a saved route.
 */
import type { MapRouteTone } from "@leveret/tokens/mapTheme";
import { cumulativeDistancesM } from "@leveret/models/Route";
import {
  distanceMarks,
  distanceStep,
  type RoutePoint,
  type RouteTone,
} from "@leveret/ui/geometry/route";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The most points of all lines of one map. A longer run keeps every n-th sample. */
export const MAX_MAP_POINTS = 2000;

/** The fewest positions that make a line. */
const MIN_LINE_POINTS = 2;

const LonLat = Schema.Tuple([Schema.Finite, Schema.Finite]);

/** The route tones of the map style. `satisfies` keeps each one a tone of the style. */
const MapRouteToneSchema = Schema.Literals([
  "easy",
  "in",
  "run",
  "over",
  "under",
  "route",
] as const satisfies ReadonlyArray<MapRouteTone>);

const MapLine = Schema.Struct({
  role: Schema.Literals(["line", "planned", "highlight", "selected"]),
  tone: MapRouteToneSchema,
  /** The colour of a lens, as `#RRGGBB`. It goes before the colour of the tone. */
  color: Schema.optionalKey(Schema.String),
  coordinates: Schema.Array(LonLat),
});

const LonLatPlace = Schema.Struct({ lon: Schema.Finite, lat: Schema.Finite });

const MapMark = Schema.Struct({
  kind: Schema.Literals(["start", "finish", "distance"]),
  label: Schema.String,
  lon: Schema.Finite,
  lat: Schema.Finite,
});

const MapWaypoint = Schema.Struct({
  id: Schema.String,
  lon: Schema.Finite,
  lat: Schema.Finite,
  selected: Schema.Boolean,
});

/** The part of a route line between two waypoints, with the places of those two. */
const MapLeg = Schema.Struct({
  from: LonLatPlace,
  to: LonLatPlace,
  coordinates: Schema.Array(LonLat),
});

/** A position with its sample index of the run, or its profile index of the route. */
const TrackPoint = Schema.Struct({
  index: Schema.Int,
  lon: Schema.Finite,
  lat: Schema.Finite,
});

/** What a map draws. `track` holds the positions that a scrub can choose, and `legs` the line that a drag can take. `bounds` is west, south, east, north, or `null` without a line. */
export const MapData = Schema.Struct({
  lines: Schema.Array(MapLine),
  marks: Schema.Array(MapMark),
  waypoints: Schema.Array(MapWaypoint),
  track: Schema.Array(TrackPoint),
  legs: Schema.optionalKey(Schema.Array(MapLeg)),
  bounds: Schema.NullOr(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite])),
});
export type MapData = typeof MapData.Type;

const equalLegs = Schema.toEquivalence(Schema.Array(MapLeg));

/** Tells if two maps have the same legs. A new selection gives new data with the same legs. */
export const sameLegs = (a: MapData["legs"], b: MapData["legs"]): boolean =>
  a === b || equalLegs(a ?? [], b ?? []);

type Line = typeof MapLine.Type;
type Mark = typeof MapMark.Type;
type Position = readonly [number, number];

/** How the map draws a sample: the tone of its step, or the colour of a lens. */
interface SamplePaint {
  readonly tone: RouteTone;
  readonly color?: string;
}

/** The colour that a lens gives each sample. `null` is a sample without a value. */
export type LensColors = ReadonlyArray<string | null>;

/** A lens colours every sample. A sample without a value has the tone of an easy step. */
const paintAt = (
  tones: ReadonlyArray<RouteTone>,
  colors: LensColors | undefined,
  index: number,
): SamplePaint => {
  if (colors === undefined) {
    return { tone: tones[index] ?? "run" };
  }
  const color = colors[index] ?? null;
  return color === null ? { tone: "easy" } : { tone: "run", color };
};

const PLAIN: SamplePaint = { tone: "run" };

const samePaint = (a: SamplePaint = PLAIN, b: SamplePaint = PLAIN): boolean =>
  a.tone === b.tone && a.color === b.color;

/** The position of a sample as `[lon, lat]`, or `null` without a fix. */
const positionAt = (
  lat: ReadonlyArray<number | null>,
  lon: ReadonlyArray<number | null>,
  index: number,
): Position | null => {
  const latitude = lat[index];
  const longitude = lon[index];
  return typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude)
    ? [longitude, latitude]
    : null;
};

/** The west, south, east and north edges of the positions, or `null` without one. */
const boundsOf = (
  positions: ReadonlyArray<Position | null>,
): readonly [number, number, number, number] | null => {
  const known = Arr.filter(positions, (position): position is Position => position !== null);
  if (known.length === 0) {
    return null;
  }
  const lons = Arr.map(known, ([lon]) => lon);
  const lats = Arr.map(known, ([, lat]) => lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
};

/**
 * Tells if the map keeps the sample at `index`. A run of more than
 * `MAX_MAP_POINTS` positions keeps every n-th sample, and always the samples
 * where a tone, a colour or a gap starts or ends, so each line keeps its ends.
 */
const keeps = (
  positions: ReadonlyArray<Position | null>,
  paints: ReadonlyArray<SamplePaint>,
  stride: number,
  index: number,
): boolean =>
  index % stride === 0 ||
  index === positions.length - 1 ||
  positions[index - 1] === null ||
  positions[index + 1] === null ||
  !samePaint(paints[index - 1], paints[index]) ||
  !samePaint(paints[index + 1], paints[index]);

/**
 * The lines of a run: one line per row of samples that share a tone and a colour. A new
 * line starts at the last position of the line before it, so the route has
 * no gap at a change. A sample without a position ends a line, as on
 * the SVG map.
 */
const toneLines = (
  positions: ReadonlyArray<Position | null>,
  paints: ReadonlyArray<SamplePaint>,
): ReadonlyArray<Line> => {
  const lines: Array<Line> = [];
  let current: Array<Position> = [];
  let paint: SamplePaint | null = null;
  const close = (): void => {
    if (paint !== null && current.length >= MIN_LINE_POINTS) {
      lines.push({ role: "line", ...paint, coordinates: current });
    }
  };
  for (const [index, position] of positions.entries()) {
    const next = paints[index] ?? PLAIN;
    if (position === null) {
      close();
      current = [];
      paint = null;
    } else if (paint === null || samePaint(next, paint)) {
      current.push(position);
      paint = next;
    } else {
      current.push(position);
      close();
      current = [position];
      paint = next;
    }
  }
  close();
  return lines;
};

/**
 * The finish mark and the start mark, also for a loop: the map sets the two
 * side by side. One position alone has only a start.
 */
const endMarks = (positions: ReadonlyArray<Position | null>): ReadonlyArray<Mark> => {
  const known = Arr.filter(positions, (position): position is Position => position !== null);
  const first = known[0];
  const last = known[known.length - 1];
  if (first === undefined || last === undefined) {
    return [];
  }
  const start: Mark = { kind: "start", label: "", lon: first[0], lat: first[1] };
  return known.length < MIN_LINE_POINTS
    ? [start]
    : [{ kind: "finish", label: "", lon: last[0], lat: last[1] }, start];
};

/** At most `MAX_MAP_POINTS` positions of a line, with both ends. */
const thinned = (positions: ReadonlyArray<Position>): ReadonlyArray<Position> => {
  const stride = Math.max(1, Math.ceil(positions.length / MAX_MAP_POINTS));
  return Arr.filter(
    positions,
    (_, index) => index % stride === 0 || index === positions.length - 1,
  );
};

/** The positions of a run that a scrub can choose, with their sample index. */
const trackOf = (positions: ReadonlyArray<Position | null>, stride: number): MapData["track"] => {
  const known = Arr.flatMap(positions, (position, index) =>
    position === null ? [] : [{ index, lon: position[0], lat: position[1] }],
  );
  return Arr.filter(known, (_, at) => at % stride === 0 || at === known.length - 1);
};

/**
 * The map of a run: the lines in the tones of the steps or the colours of a lens, the start,
 * the finish and a pin at each whole kilometre or mile. A selected range from sample `from` to
 * sample `to` adds `highlight` lines over the route, split at each sample
 * without a position. The planned route is a `planned` line under the run.
 */
export const runMapData = (
  columns: {
    readonly lat: ReadonlyArray<number | null>;
    readonly lon: ReadonlyArray<number | null>;
    readonly distanceM: ReadonlyArray<number | null>;
    /** The points of the planned route. */
    readonly planned?: ReadonlyArray<{ readonly lat: number; readonly lon: number }> | undefined;
  },
  tones: ReadonlyArray<RouteTone>,
  selection: { readonly from: number; readonly to: number } | null,
  unit: DistanceUnit,
  colors?: LensColors,
): MapData => {
  const paints = Arr.makeBy(columns.lat.length, (index) => paintAt(tones, colors, index));
  const all = Arr.makeBy(columns.lat.length, (index) =>
    positionAt(columns.lat, columns.lon, index),
  );
  const count = Arr.filter(all, (position) => position !== null).length;
  const stride = Math.max(1, Math.ceil(count / MAX_MAP_POINTS));
  const kept = Arr.filter(
    Arr.makeBy(all.length, (index) => index),
    (index) => stride === 1 || all[index] === null || keeps(all, paints, stride, index),
  );
  const lines = toneLines(
    Arr.map(kept, (index) => all[index] ?? null),
    Arr.map(kept, (index) => paints[index] ?? PLAIN),
  );
  const points = Arr.map(all, (position): RoutePoint | null =>
    position === null ? null : { x: position[0], y: position[1] },
  );
  const pins = Arr.map(distanceMarks(points, columns.distanceM, unit), (mark): Mark => ({
    kind: "distance",
    label: String(mark.distance),
    lon: mark.x,
    lat: mark.y,
  }));
  const planned = thinned(
    Arr.map(columns.planned ?? [], (point): Position => [point.lon, point.lat]),
  );
  return {
    lines: [
      ...(planned.length < MIN_LINE_POINTS
        ? []
        : [{ role: "planned", tone: "route", coordinates: planned } as const]),
      ...lines,
      ...highlightLines(all, selection),
    ],
    marks: [...pins, ...endMarks(all)],
    waypoints: [],
    track: trackOf(all, stride),
    bounds: boundsOf([...all, ...planned]),
  };
};

/**
 * The `highlight` lines of a selected range: one line per row of positions
 * without a gap, so a highlight never bridges a sample without a fix, as the
 * route lines do. A long range keeps every n-th position and the ends of
 * each line. A row with fewer than two positions draws no line.
 */
const highlightLines = (
  positions: ReadonlyArray<Position | null>,
  selection: { readonly from: number; readonly to: number } | null,
): ReadonlyArray<Line> => {
  if (selection === null) {
    return [];
  }
  const low = Math.max(0, Math.min(selection.from, selection.to));
  const high = Math.max(selection.from, selection.to);
  const part = positions.slice(low, high + 1);
  const count = Arr.filter(part, (position) => position !== null).length;
  const stride = Math.max(1, Math.ceil(count / MAX_MAP_POINTS));
  const lines: Array<Line> = [];
  let current: Array<Position> = [];
  const close = (): void => {
    if (current.length >= MIN_LINE_POINTS) {
      lines.push({ role: "highlight", tone: "route", coordinates: current });
    }
    current = [];
  };
  for (const [index, position] of part.entries()) {
    if (position === null) {
      close();
    } else if (
      index % stride === 0 ||
      (part[index - 1] ?? null) === null ||
      (part[index + 1] ?? null) === null
    ) {
      current.push(position);
    }
  }
  close();
  return lines;
};

interface GeoPosition {
  readonly lat: number;
  readonly lon: number;
}

/** A whole kilometre or mile on an outline: its place between the points `index - 1` and `index`. */
export interface OutlineMark {
  readonly distance: number;
  readonly index: number;
  readonly share: number;
}

/**
 * The distance marks of a saved line, before its end. The distance along the
 * outline is scaled to the saved distance, so the marks fall at its whole
 * kilometres or miles.
 */
export const outlineMarks = (
  points: ReadonlyArray<GeoPosition>,
  distanceM: number,
  unit: DistanceUnit,
): ReadonlyArray<OutlineMark> => {
  const along = cumulativeDistancesM(points);
  const outline = along[along.length - 1] ?? 0;
  if (outline <= 0 || distanceM <= 0) {
    return [];
  }
  const total = distanceM / METRES_PER_UNIT[unit];
  const step = distanceStep(total);
  const marks: Array<OutlineMark> = [];
  for (let distance = step; distance < total; distance += step) {
    const target = (distance * outline) / total;
    const index = Option.getOrElse(
      Arr.findFirstIndex(along, (value) => value >= target),
      () => 0,
    );
    const start = along[index - 1];
    const end = along[index];
    if (start !== undefined && end !== undefined && end > start) {
      marks.push({ distance, index, share: (target - start) / (end - start) });
    }
  }
  return marks;
};

/** The pins of the distance marks of a saved line. */
const outlinePins = (
  points: ReadonlyArray<GeoPosition>,
  distanceM: number,
  unit: DistanceUnit,
): ReadonlyArray<Mark> =>
  Arr.flatMap(outlineMarks(points, distanceM, unit), ({ distance, index, share }) => {
    const from = points[index - 1];
    const to = points[index];
    return from === undefined || to === undefined
      ? []
      : [
          {
            kind: "distance" as const,
            label: String(distance),
            lon: from.lon + (to.lon - from.lon) * share,
            lat: from.lat + (to.lat - from.lat) * share,
          },
        ];
  });

/**
 * The map of a saved line: one line in the route tone, the start and the
 * finish. With `length`, it also has a pin at each whole kilometre or mile.
 */
export const routeMapData = (
  points: ReadonlyArray<GeoPosition>,
  length?: { readonly distanceM: number; readonly unit: DistanceUnit },
): MapData => {
  const positions = Arr.map(points, (point): Position => [point.lon, point.lat]);
  return {
    lines:
      positions.length < MIN_LINE_POINTS
        ? []
        : [{ role: "line", tone: "route", coordinates: positions }],
    marks: [
      ...(length === undefined ? [] : outlinePins(points, length.distanceM, length.unit)),
      ...endMarks(positions),
    ],
    waypoints: [],
    track: [],
    bounds: boundsOf(positions),
  };
};

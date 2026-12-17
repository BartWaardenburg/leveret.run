/**
 * The GPX import of the route library: the track points of a GPX file, the
 * distance, the elevation gain and the shape of the route, and the encoded
 * polyline that the API stores. A GPX file holds no waytype or surface
 * data, so an imported route has no breakdown.
 */
import type { CreateRouteRequest, RouteShape } from "@leveret/contract/Routes";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { isoText } from "./format.ts";

/** One track point: the position in degrees and the elevation in metres, or `null`. */
interface TrackPoint {
  readonly lat: number;
  readonly lon: number;
  readonly ele: number | null;
}

/** The result of a GPX import: the route to create, or the reason that it failed. */
type GpxImport =
  | { readonly ok: true; readonly route: CreateRouteRequest }
  | { readonly ok: false; readonly reason: string };

/** The fewest track points that make a route. */
const MIN_POINTS = 2;

/** The most points of a stored polyline. A longer track keeps every n-th point. */
const MAX_POLYLINE_POINTS = 400;

/** The mean radius of the earth, in metres. */
const EARTH_RADIUS_M = 6_371_000;

/** The smallest climb that counts toward the elevation gain, in metres. */
const CLIMB_THRESHOLD_M = 3;

/** A finish closer to the start than this share of the distance closes a loop. */
const CLOSED_SHARE = 0.03;

/** The closest finish to the start that always closes a loop, in metres. */
const CLOSED_MIN_M = 150;

/** The mean gap of an out-and-back between the way out and the way back, in metres. */
const RETRACE_MAX_M = 80;

const POINT_PATTERN = /<(trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gu;
const LAT_PATTERN = /\blat\s*=\s*["']([^"']+)["']/u;
const LON_PATTERN = /\blon\s*=\s*["']([^"']+)["']/u;
const ELE_PATTERN = /<ele>\s*([^<\s]+)\s*<\/ele>/u;
const NAME_PATTERN = /<name>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/name>/u;

/** The XML entities that a GPX name can hold. `&amp;` comes last, so no text decodes twice. */
const ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&amp;", "&"],
];

/** A number from an attribute or element text, or `null`. */
const numberOf = (text: string | undefined): number | null => {
  if (text === undefined) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/** The point of one `trkpt` or `rtept` match, or `null` without a valid position. */
const pointOf = (attributes: string, body: string): TrackPoint | null => {
  const lat = numberOf(LAT_PATTERN.exec(attributes)?.[1]);
  const lon = numberOf(LON_PATTERN.exec(attributes)?.[1]);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return { lat, lon, ele: numberOf(ELE_PATTERN.exec(body)?.[1]) };
};

/**
 * The track points of a GPX text, in order. Route points count only when
 * the file has no track points: a file can hold a route and the track of
 * the same path, and the two together count the distance twice.
 */
const gpxPoints = (text: string): ReadonlyArray<TrackPoint> => {
  const trackPoints: Array<TrackPoint> = [];
  const routePoints: Array<TrackPoint> = [];
  for (const match of Str.matchAll(POINT_PATTERN)(text)) {
    const point = pointOf(match[2] ?? "", match[3] ?? "");
    if (point !== null) {
      (match[1] === "trkpt" ? trackPoints : routePoints).push(point);
    }
  }
  return trackPoints.length > 0 ? trackPoints : routePoints;
};

/** The first `name` of a GPX text, or `null`. */
const gpxName = (text: string): string | null => {
  const raw = Str.trim(NAME_PATTERN.exec(text)?.[1] ?? "");
  const name = Arr.reduce(ENTITIES, raw, (current, [entity, character]) =>
    Str.replaceAll(entity, character)(current),
  );
  return name === "" ? null : name;
};

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** The great-circle distance between two points, in metres. */
const haversineM = (
  a: Pick<TrackPoint, "lat" | "lon">,
  b: Pick<TrackPoint, "lat" | "lon">,
): number => {
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** The length of a track, in metres. */
const trackDistanceM = (points: ReadonlyArray<TrackPoint>): number => {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (previous !== undefined && current !== undefined) {
      total += haversineM(previous, current);
    }
  }
  return total;
};

/**
 * The elevation gain of a track, in metres. A climb counts once it passes
 * `CLIMB_THRESHOLD_M` above the last low point, so GPS noise adds nothing.
 */
export const elevationGainM = (points: ReadonlyArray<TrackPoint>): number => {
  let gain = 0;
  let base: number | null = null;
  for (const point of points) {
    if (point.ele === null) {
      continue;
    }
    if (base === null || point.ele < base) {
      base = point.ele;
    } else if (point.ele - base >= CLIMB_THRESHOLD_M) {
      gain += point.ele - base;
      base = point.ele;
    }
  }
  return gain;
};

/** The point at a share of the track, by index. */
const pointAt = (points: ReadonlyArray<TrackPoint>, share: number): TrackPoint | undefined =>
  points[Math.round(share * (points.length - 1))];

/** The mean gap between the way out and the way back, in metres. */
const retraceGapM = (points: ReadonlyArray<TrackPoint>): number => {
  const shares = [0.1, 0.2, 0.3, 0.4];
  let total = 0;
  for (const share of shares) {
    const out = pointAt(points, share);
    const back = pointAt(points, 1 - share);
    total += out === undefined || back === undefined ? Infinity : haversineM(out, back);
  }
  return total / shares.length;
};

/**
 * The shape of a track: a point-to-point route ends away from its start. A
 * closed route is an out-and-back when the way back retraces the way out,
 * and a loop otherwise.
 */
export const routeShape = (points: ReadonlyArray<TrackPoint>, distanceM: number): RouteShape => {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) {
    return "point_to_point";
  }
  const closed = haversineM(first, last) <= Math.max(CLOSED_MIN_M, distanceM * CLOSED_SHARE);
  if (!closed) {
    return "point_to_point";
  }
  return retraceGapM(points) <= RETRACE_MAX_M ? "out_and_back" : "loop";
};

/** One signed value of the encoded polyline format. */
const encodeValue = (value: number): string => {
  let rest = value < 0 ? ~(value << 1) : value << 1;
  let text = "";
  while (rest >= 0x20) {
    text += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
    rest >>= 5;
  }
  return text + String.fromCharCode(rest + 63);
};

/** Positions as an encoded polyline with five decimals, the format of most map services. */
export const encodePolyline = (points: ReadonlyArray<Pick<TrackPoint, "lat" | "lon">>): string => {
  let lat = 0;
  let lon = 0;
  let text = "";
  for (const point of points) {
    const nextLat = Math.round(point.lat * 1e5);
    const nextLon = Math.round(point.lon * 1e5);
    text += encodeValue(nextLat - lat) + encodeValue(nextLon - lon);
    lat = nextLat;
    lon = nextLon;
  }
  return text;
};

/** The values of an encoded polyline, in order. A cut value at the end is dropped. */
const decodeValues = (text: string): ReadonlyArray<number> => {
  const values: Array<number> = [];
  let index = 0;
  while (index < text.length) {
    let result = 0;
    let shift = 0;
    let byte = 0x20;
    while (byte >= 0x20 && index < text.length) {
      byte = Option.getOrElse(Str.charCodeAt(index)(text), () => 0) - 63;
      index += 1;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    }
    if (byte >= 0x20 || byte < 0) {
      break;
    }
    values.push(result & 1 ? ~(result >> 1) : result >> 1);
  }
  return values;
};

/** The positions of an encoded polyline. Text that is not a polyline gives fewer or no points. */
export const decodePolyline = (
  text: string,
): ReadonlyArray<{ readonly lat: number; readonly lon: number }> => {
  const values = decodeValues(text);
  const points: Array<{ readonly lat: number; readonly lon: number }> = [];
  let lat = 0;
  let lon = 0;
  for (let index = 0; index + 1 < values.length; index += 2) {
    lat += values[index] ?? 0;
    lon += values[index + 1] ?? 0;
    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return points;
};

/** At most `MAX_POLYLINE_POINTS` points, evenly spread, with the last point kept. */
const thinned = (points: ReadonlyArray<TrackPoint>): ReadonlyArray<TrackPoint> => {
  if (points.length <= MAX_POLYLINE_POINTS) {
    return points;
  }
  const step = (points.length - 1) / (MAX_POLYLINE_POINTS - 1);
  return Arr.getSomes(
    Arr.makeBy(MAX_POLYLINE_POINTS, (index) =>
      Option.fromUndefinedOr(points[Math.round(index * step)]),
    ),
  );
};

/** The name of a route from its file name: without the extension, or `Route`. */
const fileTitle = (filename: string): string => {
  const title = Str.trim(Str.replace(/\.gpx$/iu, "")(filename));
  return title === "" ? "Route" : title;
};

/** The route of a GPX file, ready for `POST /routes`, or the reason that it cannot be one. */
export const routeFromGpx = (text: string, filename: string): GpxImport => {
  const points = gpxPoints(text);
  if (points.length < MIN_POINTS) {
    return { ok: false, reason: "The file has no track." };
  }
  const distanceM = trackDistanceM(points);
  return {
    ok: true,
    route: {
      name: gpxName(text) ?? fileTitle(filename),
      distanceM: Math.round(distanceM),
      elevationGainM: Math.round(elevationGainM(points)),
      shape: routeShape(points, distanceM),
      polyline: encodePolyline(thinned(points)),
    },
  };
};

/** The characters that XML text and attributes must escape, with `&` first. */
const XML_ESCAPES: ReadonlyArray<readonly [string, string]> = [
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&apos;"],
];

/** Text with the XML special characters escaped. */
const xmlText = (text: string): string =>
  Arr.reduce(XML_ESCAPES, text, (current, [character, entity]) =>
    Str.replaceAll(character, entity)(current),
  );

/** The columns of a run that the GPX export reads. */
interface RunTrack {
  readonly startedAt: number;
  readonly name: string;
  readonly elapsedSec: ReadonlyArray<number>;
  readonly lat: ReadonlyArray<number | null>;
  readonly lon: ReadonlyArray<number | null>;
  readonly altitudeM: ReadonlyArray<number | null>;
}

/** A sample value that is a finite number. */
const isFiniteValue = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** A position in the latitude and longitude ranges that is not the null island. */
const onGlobe = (lat: number, lon: number): boolean =>
  Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0);

/** The position of one sample that GPX can hold: finite, in range, and not the null island. */
const gpsPoint = (
  lat: number | null | undefined,
  lon: number | null | undefined,
): { readonly lat: number; readonly lon: number } | null =>
  isFiniteValue(lat) && isFiniteValue(lon) && onGlobe(lat, lon) ? { lat, lon } : null;

/**
 * `true` when the columns hold at least two positions that the GPX export
 * writes, with the check of `gpxFromRun`: finite, in range, and not the null
 * island.
 */
export const hasGpsTrack = (
  lat: ReadonlyArray<number | null>,
  lon: ReadonlyArray<number | null>,
): boolean => {
  let found = 0;
  for (const [index, value] of lat.entries()) {
    if (gpsPoint(value, lon[index]) !== null) {
      found += 1;
      if (found >= MIN_POINTS) {
        return true;
      }
    }
  }
  return false;
};

/** One `trkpt` line of the export: the position, the elevation, and the time. */
const trackPoint = (track: RunTrack, index: number): string | null => {
  const point = gpsPoint(track.lat[index], track.lon[index]);
  if (point === null) {
    return null;
  }
  const ele = track.altitudeM[index];
  const seconds = track.elapsedSec[index];
  const time = seconds === undefined ? null : isoText(track.startedAt + seconds * 1000);
  const eleTag =
    ele === null || ele === undefined || !Number.isFinite(ele)
      ? ""
      : `<ele>${ele.toFixed(1)}</ele>`;
  const timeTag = time === null ? "" : `<time>${time}</time>`;
  return `<trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}">${eleTag}${timeTag}</trkpt>`;
};

/**
 * The GPS track of a run as a GPX 1.1 file with one `trk`: each sample
 * with a position, its elevation and its time. `null` for a run with fewer
 * than two positions, such as an indoor run.
 */
export const gpxFromRun = (track: RunTrack): string | null => {
  const points = Arr.getSomes(
    Arr.map(track.elapsedSec, (_, index) => Option.fromNullOr(trackPoint(track, index))),
  );
  if (points.length < MIN_POINTS) {
    return null;
  }
  const name = xmlText(track.name);
  const time = isoText(track.startedAt);
  return Arr.join(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Leveret" xmlns="http://www.topografix.com/GPX/1/1">',
      `<metadata><name>${name}</name>${time === null ? "" : `<time>${time}</time>`}</metadata>`,
      `<trk><name>${name}</name><type>running</type><trkseg>`,
      ...points,
      "</trkseg></trk>",
      "</gpx>",
      "",
    ],
    "\n",
  );
};

/** The file name of the GPX export of a run: the start day and a slug of its name. */
export const gpxFilename = (name: string, startedAt: number): string => {
  const iso = isoText(startedAt);
  const day = iso === null ? "run" : Str.slice(0, 10)(iso);
  const slug = Str.replace(
    /^-+|-+$/gu,
    "",
  )(Str.replace(/[^a-z0-9]+/gu, "-")(Str.toLowerCase(name)));
  return `${day}${slug === "" ? "" : `-${slug}`}.gpx`;
};

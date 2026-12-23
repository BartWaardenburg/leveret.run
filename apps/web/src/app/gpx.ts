/**
 * The GPX import of the route library: the track points of a GPX file, the
 * distance, the elevation gain, the elevation profile and the shape of the
 * route, and the encoded polyline that the API stores. A GPX file holds no
 * waytype or surface data, so an imported route has no breakdown.
 */
import type { CreateRouteRequest } from "@leveret/contract/Routes";
import type { ElevationProfile } from "@leveret/contract/Routing";
import { GPX_CUT_OFF, isCutOffGpx } from "@leveret/ingest/GpxText";
import {
  elevationGainM,
  elevationSamples,
  encodePolyline,
  pathDistanceM,
  resampleProfile,
  routeShape,
} from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command } from "effect/ui";
import { HtmlFiles } from "effect/ui/html";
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

/**
 * The elevation profile of the file at the 30 m step, from every point
 * with an `ele`, or `null` when fewer than two points have one.
 */
const fileProfile = (points: ReadonlyArray<TrackPoint>): ElevationProfile | null => {
  const samples = elevationSamples(points);
  if (samples.length < MIN_POINTS) {
    return null;
  }
  const columns = resampleProfile(samples);
  return { source: "file", distanceM: columns.distanceM, elevationM: columns.elevationM };
};

/**
 * The route of a GPX file, ready for `POST /routes`, or the reason that it
 * cannot be one. A file with elevations gives a `file` profile. A file
 * without them gives no profile, so the caller asks `POST /routes/elevation`.
 */
export const routeFromGpx = (text: string, filename: string): GpxImport => {
  if (isCutOffGpx(text)) {
    return { ok: false, reason: GPX_CUT_OFF };
  }
  const points = gpxPoints(text);
  if (points.length < MIN_POINTS) {
    return {
      ok: false,
      reason: "The file has no route. Choose a .gpx file with a track or a route.",
    };
  }
  const distanceM = pathDistanceM(points);
  const elevation = fileProfile(points);
  return {
    ok: true,
    route: {
      name: gpxName(text) ?? fileTitle(filename),
      distanceM: Math.round(distanceM),
      elevationGainM:
        elevation === null
          ? null
          : Math.round(elevationGainM(Arr.map(points, (point) => point.ele))),
      shape: routeShape(points, distanceM),
      polyline: encodePolyline(thinned(points)),
      ...(elevation === null ? {} : { elevation }),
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
  /** The seconds that a trim cut off the start. `elapsedSec` counts from there, and `startedAt` does not move. */
  readonly cutStartSec?: number | undefined;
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

/** The clock time of a sample in epoch milliseconds. */
const clockAt = ({ startedAt, cutStartSec = 0 }: RunTrack, elapsedSec: number): number =>
  startedAt + (cutStartSec + elapsedSec) * 1000;

/** One `trkpt` line of the export: the position, the elevation, and the time. */
const trackPoint = (track: RunTrack, index: number): string | null => {
  const point = gpsPoint(track.lat[index], track.lon[index]);
  if (point === null) {
    return null;
  }
  const ele = track.altitudeM[index];
  const seconds = track.elapsedSec[index];
  const time = seconds === undefined ? null : isoText(clockAt(track, seconds));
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
  const time = isoText(clockAt(track, 0));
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

/** A name in lower case letters and digits, with a hyphen between the words. */
const slugOf = (name: string): string =>
  Str.replace(/^-+|-+$/gu, "")(Str.replace(/[^a-z0-9]+/gu, "-")(Str.toLowerCase(name)));

/** The file name of the GPX export of a run: the start day and a slug of its name. */
export const gpxFilename = (name: string, startedAt: number): string => {
  const iso = isoText(startedAt);
  const day = iso === null ? "run" : Str.slice(0, 10)(iso);
  const slug = slugOf(name);
  return `${day}${slug === "" ? "" : `-${slug}`}.gpx`;
};

/** The file name of the GPX export of a route: a slug of its name, or `route.gpx`. */
export const routeGpxFilename = (name: string): string => {
  const slug = slugOf(name);
  return `${slug === "" ? "route" : slug}.gpx`;
};

/** The route that the GPX export of a route reads. */
interface RouteTrack {
  readonly name: string;
  /** Every point of the line, with the elevation in metres or `null`. */
  readonly points: ReadonlyArray<TrackPoint>;
  /** The control waypoints that the runner placed. */
  readonly controlPoints: ReadonlyArray<{ readonly lat: number; readonly lon: number }>;
}

/** The position attributes of one point, with seven decimals. */
const positionAttributes = (point: { readonly lat: number; readonly lon: number }): string =>
  `lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}"`;

/**
 * A route as a GPX 1.1 file: one `rte` with the control waypoints, and one
 * `trk` with every point of the line and its elevation. The GPX 1.1 schema
 * puts `rte` before `trk`. The import reads the track first, so a round
 * trip keeps the line.
 */
export const gpxFromRoute = (route: RouteTrack): string => {
  const name = xmlText(route.name);
  const trackPoints = Arr.map(route.points, (point) => {
    const ele =
      point.ele === null || !Number.isFinite(point.ele) ? "" : `<ele>${point.ele.toFixed(1)}</ele>`;
    return `<trkpt ${positionAttributes(point)}>${ele}</trkpt>`;
  });
  const routePoints = Arr.map(
    route.controlPoints,
    (point, index) => `<rtept ${positionAttributes(point)}><name>${index + 1}</name></rtept>`,
  );
  return Arr.join(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="Leveret" xmlns="http://www.topografix.com/GPX/1/1">',
      `<metadata><name>${name}</name></metadata>`,
      `<rte><name>${name}</name>`,
      ...routePoints,
      "</rte>",
      `<trk><name>${name}</name><type>running</type><trkseg>`,
      ...trackPoints,
      "</trkseg></trk>",
      "</gpx>",
      "",
    ],
    "\n",
  );
};

/** Asks the browser to save a GPX file. */
export const DownloadGpx = Command.make(
  "leveret/DownloadGpx",
  { args: { filename: Schema.String, text: Schema.String } },
  ({ filename, text }) =>
    HtmlFiles.download(new File([text], filename, { type: "application/gpx+xml" })),
);

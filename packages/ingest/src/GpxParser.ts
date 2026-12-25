/**
 * GPX track parser producing the same run summary and 1 Hz sample columns
 * as the FIT parser. It reads track points with position, elevation, and
 * time, and the Garmin track point extensions for heart rate, cadence,
 * power, and air temperature.
 */
import { haversineM } from "@leveret/models/Route";
import { summarizeRunColumns } from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { RunSampleColumns } from "./ColumnCodec.ts";
import { MAX_FIT_DURATION_SEC, type ParsedRun, TOO_LONG } from "./FitParser.ts";
import { GPX_CUT_OFF, isCutOffGpx } from "./GpxText.ts";

/** The GPX file is incomplete, has no timed track points or has a track that is too long. */
export class GpxParseError extends Schema.TaggedError<GpxParseError>()(
  "@leveret/ingest/GpxParseError",
  {
    message: Schema.String,
  },
) {}

interface TrackPoint {
  readonly atMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly elevationM: number | null;
  readonly heartRateBpm: number | null;
  readonly cadenceSpm: number | null;
  readonly powerW: number | null;
  readonly temperatureC: number | null;
}

/** The open tag of a track point that has a body. A tag that ends with `/>` has none. */
const TRACK_POINT_OPEN = /<trkpt\b([^<>]*)(?<!\/)>/u;
const TRACK_POINT_CLOSE = /<\/trkpt>/gu;
const EARTH_RADIUS_M = 6_371_008.8;

const toFinite = (text: string | undefined): number | null => {
  if (text === undefined) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

const LAT_ATTR = /\blat\s*=\s*["']([^"']+)["']/u;
const LON_ATTR = /\blon\s*=\s*["']([^"']+)["']/u;
const TIME_ELEMENT = /<time>\s*([^<\s]+)\s*<\/time>/u;
const TYPE_ELEMENT = /<type>([^<]*)<\/type>/u;

const ELE_PATTERNS: ReadonlyArray<RegExp> = [/<(?:[\w-]+:)?ele>\s*([^<\s]+)\s*<\//u];
const HR_PATTERNS: ReadonlyArray<RegExp> = [
  /<(?:[\w-]+:)?hr>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?HeartRateBpm>\s*([^<\s]+)\s*<\//u,
];
const CAD_PATTERNS: ReadonlyArray<RegExp> = [
  /<(?:[\w-]+:)?cad>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?RunCadence>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?cadence>\s*([^<\s]+)\s*<\//u,
];
const POWER_PATTERNS: ReadonlyArray<RegExp> = [
  /<(?:[\w-]+:)?power>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?PowerInWatts>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?Watts>\s*([^<\s]+)\s*<\//u,
];
const TEMP_PATTERNS: ReadonlyArray<RegExp> = [
  /<(?:[\w-]+:)?atemp>\s*([^<\s]+)\s*<\//u,
  /<(?:[\w-]+:)?temp>\s*([^<\s]+)\s*<\//u,
];

const attribute = (attributes: string, pattern: RegExp): number | null =>
  toFinite(pattern.exec(attributes)?.[1]);

/** The number in the first element matching one of `patterns`, with or without a namespace prefix. */
const element = (body: string, patterns: ReadonlyArray<RegExp>): number | null => {
  for (const pattern of patterns) {
    const value = toFinite(pattern.exec(body)?.[1]);
    if (value !== null) {
      return value;
    }
  }
  return null;
};

const timeOf = (body: string): number | null => {
  const text = TIME_ELEMENT.exec(body)?.[1];
  if (text === undefined) {
    return null;
  }
  return Option.match(DateTime.make(text), {
    onNone: () => null,
    onSome: (date) => DateTime.toEpochMillis(date),
  });
};

/** Garmin writes running cadence per leg. Leveret stores steps per minute for both legs. */
const stepsPerMinute = (cadence: number | null): number | null =>
  cadence !== null && cadence > 0 && cadence < 120 ? cadence * 2 : cadence;

/**
 * Reads the text from one close tag to the next, so the time grows with the
 * length of the text. A pattern that also looks for the close tag reads the
 * rest of the text again for each open tag without one.
 */
const readTrackPoints = (xml: string): ReadonlyArray<TrackPoint> => {
  const points: Array<TrackPoint> = [];
  let from = 0;
  for (const close of Str.matchAll(TRACK_POINT_CLOSE)(xml)) {
    const to = close.index ?? from;
    const text = Str.slice(from, to)(xml);
    from = to + close[0].length;
    const open = TRACK_POINT_OPEN.exec(text);
    if (open === null) {
      continue;
    }
    const attributes = open[1] ?? "";
    const body = Str.slice(open.index + open[0].length)(text);
    const lat = attribute(attributes, LAT_ATTR);
    const lon = attribute(attributes, LON_ATTR);
    const atMs = timeOf(body);
    if (lat !== null && lon !== null && atMs !== null) {
      points.push({
        atMs,
        lat,
        lon,
        elevationM: element(body, ELE_PATTERNS),
        heartRateBpm: element(body, HR_PATTERNS),
        cadenceSpm: stepsPerMinute(element(body, CAD_PATTERNS)),
        powerW: element(body, POWER_PATTERNS),
        temperatureC: element(body, TEMP_PATTERNS),
      });
    }
  }
  return Arr.sort(points, (a: TrackPoint, b: TrackPoint) =>
    a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : 0,
  );
};

/** The text of the first `<type>` element in `xml`, trimmed, or `null`. */
const firstType = (xml: string): string | null => {
  const text = Str.trim(TYPE_ELEMENT.exec(xml)?.[1] ?? "");
  return text === "" ? null : text;
};

/** The text from the end of the first `open` tag to the next `close`, or `null` without both. */
const textBetween = (xml: string, open: RegExp, close: RegExp): string | null => {
  const start = open.exec(xml);
  if (start === null) {
    return null;
  }
  const rest = Str.slice(start.index + start[0].length)(xml);
  return Option.match(Str.search(close)(rest), {
    onNone: () => null,
    onSome: (end) => Str.slice(0, end)(rest),
  });
};

/**
 * The activity type that a GPX file declares, or `null` when it declares
 * none. GPX 1.1 puts the type in `<trk><type>`, before the first track
 * segment. Some tools write it in `<metadata>` instead.
 */
export const gpxActivityType = (xml: string): string | null => {
  const track = textBetween(xml, /<trk\b[^<>]*>/u, /<trkseg\b|<\/trk>/u);
  const metadata = textBetween(xml, /<metadata\b[^<>]*>/u, /<\/metadata>/u);
  return (
    (track === null ? null : firstType(track)) ?? (metadata === null ? null : firstType(metadata))
  );
};

/**
 * `true` when a GPX activity type is a run. Garmin and Strava write words
 * such as `running`, `trail_running`, or `Run`. Older Strava exports write
 * the number `9`, the Strava code of a run.
 */
export const isGpxRunType = (activityType: string): boolean => {
  const normalized = Str.toLowerCase(Str.replace(/[\s_-]+/gu, "")(activityType));
  return normalized === "9" || Str.includes("run")(normalized);
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

const nulls = (length: number): Array<number | null> => Arr.makeBy(length, () => null);

const buildColumns = (points: ReadonlyArray<TrackPoint>, startMs: number): RunSampleColumns => {
  const last = points[points.length - 1];
  const length = last === undefined ? 1 : Math.round((last.atMs - startMs) / 1000) + 1;
  const powerW = nulls(length);
  const heartRateBpm = nulls(length);
  const speedMps = nulls(length);
  const cadenceSpm = nulls(length);
  const altitudeM = nulls(length);
  const distanceM = nulls(length);
  const lat = nulls(length);
  const lon = nulls(length);
  const temperatureC = nulls(length);
  let cumulativeM = 0;
  let previous: TrackPoint | null = null;
  for (const point of points) {
    const sec = Math.round((point.atMs - startMs) / 1000);
    if (previous !== null) {
      const stepM = haversineM(previous, point, EARTH_RADIUS_M);
      const stepSec = (point.atMs - previous.atMs) / 1000;
      cumulativeM += stepM;
      speedMps[sec] = stepSec > 0 ? Math.round((stepM / stepSec) * 1000) / 1000 : null;
    }
    powerW[sec] = point.powerW;
    heartRateBpm[sec] = point.heartRateBpm;
    cadenceSpm[sec] = point.cadenceSpm;
    altitudeM[sec] = point.elevationM;
    distanceM[sec] = round1(cumulativeM);
    lat[sec] = point.lat;
    lon[sec] = point.lon;
    temperatureC[sec] = point.temperatureC;
    previous = point;
  }
  return {
    elapsedSec: Arr.makeBy(length, (index) => index),
    powerW,
    heartRateBpm,
    speedMps,
    cadenceSpm,
    altitudeM,
    distanceM,
    lat,
    lon,
    ...(Arr.some(temperatureC, (value) => value !== null) ? { temperatureC } : {}),
  };
};

/**
 * Parses the text of a GPX file into a run summary and 1 Hz sample columns.
 * The source identifier is `gpx:<start epoch ms>` unless `sourceId` is given.
 */
export const parseGpxText = (
  xml: string,
  sourceId?: string,
): Effect.Effect<ParsedRun, GpxParseError> =>
  Effect.gen(function* () {
    if (isCutOffGpx(xml)) {
      return yield* new GpxParseError({ message: GPX_CUT_OFF });
    }
    const points = readTrackPoints(xml);
    const first = points[0];
    const last = points[points.length - 1];
    if (first === undefined || last === undefined || points.length < 2) {
      return yield* new GpxParseError({
        message: "The GPX file has no track with times. Export the recorded run.",
      });
    }
    const durationSec = Math.round((last.atMs - first.atMs) / 1000);
    if (durationSec <= 0) {
      return yield* new GpxParseError({
        message: "All points of the GPX track have the same time. Export the recorded run.",
      });
    }
    if (durationSec > MAX_FIT_DURATION_SEC) {
      return yield* new GpxParseError({ message: TOO_LONG });
    }
    const columns = buildColumns(points, first.atMs);
    const summary = summarizeRunColumns(columns, { durationSec });
    return {
      sourceId: sourceId ?? `gpx:${first.atMs}`,
      startedAtMs: first.atMs,
      durationSec,
      distanceM: summary.distanceM,
      averagePowerW: summary.averagePowerW,
      maxPowerW: summary.maxPowerW,
      averageHeartRateBpm: summary.averageHeartRateBpm,
      maxHeartRateBpm: summary.maxHeartRateBpm,
      averageSpeedMps: summary.averageSpeedMps,
      averageCadenceSpm: summary.averageCadenceSpm,
      elevationGainM: summary.elevationGainM,
      powerSource: "unknown",
      columns,
      signature64: summary.signature64,
      bestPowers: summary.bestPowers,
    };
  });

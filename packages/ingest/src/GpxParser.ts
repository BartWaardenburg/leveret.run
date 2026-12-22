/**
 * GPX track parser producing the same run summary and 1 Hz sample columns
 * as the FIT parser. It reads track points with position, elevation, and
 * time, and the Garmin track point extensions for heart rate, cadence,
 * power, and air temperature.
 */
import { summarizeRunColumns } from "@leveret/models/Trim";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { RunSampleColumns } from "./ColumnCodec.ts";
import { MAX_FIT_DURATION_SEC, type ParsedRun } from "./FitParser.ts";

/** The GPX file has no timed track points or a track that is too long. */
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

const TRACK_POINT = /<trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/trkpt>)/gu;
const EARTH_RADIUS_M = 6_371_008.8;

const toFinite = (text: string | undefined): number | null => {
  if (text === undefined) {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

const attribute = (attributes: string, name: string): number | null =>
  toFinite(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "u").exec(attributes)?.[1]);

/** The number in the first element with one of `names`, with or without a namespace prefix. */
const element = (body: string, names: ReadonlyArray<string>): number | null => {
  for (const name of names) {
    const value = toFinite(
      new RegExp(`<(?:[\\w-]+:)?${name}>\\s*([^<\\s]+)\\s*</`, "u").exec(body)?.[1],
    );
    if (value !== null) {
      return value;
    }
  }
  return null;
};

const timeOf = (body: string): number | null => {
  const text = /<time>\s*([^<\s]+)\s*<\/time>/u.exec(body)?.[1];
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

const readTrackPoints = (xml: string): ReadonlyArray<TrackPoint> => {
  const points: Array<TrackPoint> = [];
  for (const match of Str.matchAll(TRACK_POINT)(xml)) {
    const attributes = match[1] ?? "";
    const body = match[2] ?? "";
    const lat = attribute(attributes, "lat");
    const lon = attribute(attributes, "lon");
    const atMs = timeOf(body);
    if (lat !== null && lon !== null && atMs !== null) {
      points.push({
        atMs,
        lat,
        lon,
        elevationM: element(body, ["ele"]),
        heartRateBpm: element(body, ["hr", "HeartRateBpm"]),
        cadenceSpm: stepsPerMinute(element(body, ["cad", "RunCadence", "cadence"])),
        powerW: element(body, ["power", "PowerInWatts", "Watts"]),
        temperatureC: element(body, ["atemp", "temp"]),
      });
    }
  }
  return Arr.sort(points, (a: TrackPoint, b: TrackPoint) =>
    a.atMs < b.atMs ? -1 : a.atMs > b.atMs ? 1 : 0,
  );
};

/** The text of the first `<type>` element in `xml`, trimmed, or `null`. */
const firstType = (xml: string): string | null => {
  const text = /<type>\s*([^<]*?)\s*<\/type>/u.exec(xml)?.[1];
  return text === undefined || text === "" ? null : text;
};

/**
 * The activity type that a GPX file declares, or `null` when it declares
 * none. GPX 1.1 puts the type in `<trk><type>`, before the first track
 * segment. Some tools write it in `<metadata>` instead.
 */
export const gpxActivityType = (xml: string): string | null => {
  const track = /<trk\b[^>]*>([\s\S]*?)(?:<trkseg\b|<\/trk>)/u.exec(xml)?.[1];
  const metadata = /<metadata\b[^>]*>([\s\S]*?)<\/metadata>/u.exec(xml)?.[1];
  return (
    (track === undefined ? null : firstType(track)) ??
    (metadata === undefined ? null : firstType(metadata))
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

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** The great-circle distance between two positions in metres. */
const haversineM = (a: TrackPoint, b: TrackPoint): number => {
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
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
      const stepM = haversineM(previous, point);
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
    const points = readTrackPoints(xml);
    const first = points[0];
    const last = points[points.length - 1];
    if (first === undefined || last === undefined || points.length < 2) {
      return yield* new GpxParseError({ message: "The GPX file has no timed track points." });
    }
    const durationSec = Math.round((last.atMs - first.atMs) / 1000);
    if (durationSec <= 0) {
      return yield* new GpxParseError({ message: "The GPX track has no duration." });
    }
    if (durationSec > MAX_FIT_DURATION_SEC) {
      return yield* new GpxParseError({ message: "The GPX track is longer than 50,000 seconds." });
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
      columns,
      signature64: summary.signature64,
      bestPowers: summary.bestPowers,
    };
  });

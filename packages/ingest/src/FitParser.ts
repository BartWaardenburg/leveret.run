/**
 * FIT binary parser producing Leveret's internal run summary, 1 Hz sample
 * columns, 64-point list signature, and mean-maximal best powers
 * (ADR 0003 and ADR 0008).
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import FitParser, { type ParsedFit } from "fit-file-parser";
import type { RunSampleColumns } from "./ColumnCodec.ts";

/** Standard durations (seconds) stored in `run_best_powers` for CP modeling. */
export const BEST_POWER_DURATIONS_SEC: ReadonlyArray<number> = [
  5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600,
];

export const SIGNATURE_POINTS = 64;

export class FitParseError extends Schema.TaggedError<FitParseError>()(
  "@leveret/ingest/FitParseError",
  {
    message: Schema.String,
  },
) {}

export interface BestPowerPoint {
  readonly durationSec: number;
  readonly watts: number;
}

export interface ParsedRun {
  readonly sourceId: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly averagePowerW: number | null;
  readonly maxPowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly maxHeartRateBpm: number | null;
  readonly averageSpeedMps: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly columns: RunSampleColumns;
  readonly signature64: ReadonlyArray<number>;
  readonly bestPowers: ReadonlyArray<BestPowerPoint>;
}

type FitRecord = NonNullable<ParsedFit["records"]>[number];

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const toEpochMs = (value: unknown): number | null => {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.getTime();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const readDeveloperNumber = (record: object, keys: ReadonlyArray<string>): number | null => {
  for (const key of keys) {
    const direct = toFiniteNumber(Reflect.get(record, key));
    if (direct !== null) {
      return direct;
    }
  }
  return null;
};

const normalizeCadence = (raw: number | null): number | null =>
  raw === null ? null : raw <= 120 ? raw * 2 : raw;

const round1 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 10) / 10;

const round3 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 1000) / 1000;

const roundInt = (value: number | null): number | null =>
  value === null ? null : Math.round(value);

const meanOf = (values: ReadonlyArray<number | null>): number | null => {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (value !== null) {
      sum += value;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

const maxOf = (values: ReadonlyArray<number | null>): number | null => {
  let best: number | null = null;
  for (const value of values) {
    if (value !== null && (best === null || value > best)) {
      best = value;
    }
  }
  return best;
};

const computeElevationGain = (altitudes: ReadonlyArray<number | null>): number | null => {
  let previous: number | null = null;
  let gain = 0;
  let seen = 0;
  for (const alt of altitudes) {
    if (alt === null) {
      continue;
    }
    seen += 1;
    if (previous !== null && alt > previous) {
      gain += alt - previous;
    }
    previous = alt;
  }
  return seen > 1 ? Math.round(gain * 10) / 10 : null;
};

const pickSignatureSource = (columns: RunSampleColumns): ReadonlyArray<number | null> => {
  if (Arr.some(columns.powerW, (v) => v !== null)) {
    return columns.powerW;
  }
  if (Arr.some(columns.speedMps, (v) => v !== null)) {
    return columns.speedMps;
  }
  return columns.heartRateBpm;
};

const bucketMean = (source: ReadonlyArray<number | null>, start: number, end: number): number => {
  let sum = 0;
  let count = 0;
  const limit = Math.min(end, source.length);
  for (let j = start; j < limit; j += 1) {
    const value = source[j] ?? null;
    if (value !== null) {
      sum += value;
      count += 1;
    }
  }
  return count > 0 ? Math.round((sum / count) * 10) / 10 : 0;
};

/**
 * Downsamples a series into `SIGNATURE_POINTS` (64) values for list cards
 * (ADR 0003). Prefers power, falling back to speed or heart rate.
 */
export const computeSignature64 = (columns: RunSampleColumns): ReadonlyArray<number> => {
  const source = pickSignatureSource(columns);
  const total = source.length;
  if (total === 0) {
    return Array.from({ length: SIGNATURE_POINTS }, () => 0);
  }
  return Array.from({ length: SIGNATURE_POINTS }, (_, i) => {
    const start = Math.floor((i * total) / SIGNATURE_POINTS);
    const end = Math.max(start + 1, Math.floor(((i + 1) * total) / SIGNATURE_POINTS));
    return bucketMean(source, start, end);
  });
};

const bestWindowPower = (
  prefix: Float64Array,
  validPrefix: Int32Array,
  n: number,
  durationSec: number,
): number => {
  let best = 0;
  for (let end = durationSec; end <= n; end += 1) {
    const start = end - durationSec;
    if ((validPrefix[end] ?? 0) - (validPrefix[start] ?? 0) === 0) {
      continue;
    }
    const mean = ((prefix[end] ?? 0) - (prefix[start] ?? 0)) / durationSec;
    if (mean > best) {
      best = mean;
    }
  }
  return Math.round(best * 10) / 10;
};

const buildPowerPrefixes = (
  powerW: ReadonlyArray<number | null>,
): { readonly prefix: Float64Array; readonly validPrefix: Int32Array } => {
  const n = powerW.length;
  const prefix = new Float64Array(n + 1);
  const validPrefix = new Int32Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const value = powerW[i] ?? null;
    prefix[i + 1] = (prefix[i] ?? 0) + (value ?? 0);
    validPrefix[i + 1] = (validPrefix[i] ?? 0) + (value !== null ? 1 : 0);
  }
  return { prefix, validPrefix };
};

/**
 * Computes mean-maximal power for each standard duration over 1 Hz power
 * samples using prefix sums.
 */
export const computeBestPowers = (
  powerW: ReadonlyArray<number | null>,
): ReadonlyArray<BestPowerPoint> => {
  const n = powerW.length;
  if (n === 0) {
    return [];
  }
  const { prefix, validPrefix } = buildPowerPrefixes(powerW);
  const results: Array<BestPowerPoint> = [];
  for (const durationSec of BEST_POWER_DURATIONS_SEC) {
    if (durationSec <= n) {
      const watts = bestWindowPower(prefix, validPrefix, n, durationSec);
      if (watts > 0) {
        results.push({ durationSec, watts });
      }
    }
  }
  return results;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const extractSourceId = (parsed: ParsedFit, startedAtMs: number, durationSec: number): string => {
  const fileId = parsed.file_ids?.[0];
  const createdMs = fileId !== undefined ? toEpochMs(fileId.time_created) : null;
  const serial =
    fileId !== undefined && fileId.serial_number !== undefined ? String(fileId.serial_number) : "";
  if (createdMs !== null) {
    return serial !== "" ? `fit:${createdMs}:${serial}` : `fit:${createdMs}`;
  }
  return `fit:${startedAtMs}:${Math.round(durationSec)}`;
};

const elapsedForRecord = (record: FitRecord, startedAtMs: number, index: number): number => {
  const explicit = readDeveloperNumber(record, ["elapsed_time"]);
  if (explicit !== null) {
    return Math.round(explicit);
  }
  const recTs = toEpochMs(record.timestamp);
  return recTs !== null ? Math.max(0, Math.round((recTs - startedAtMs) / 1000)) : index;
};

const optionalIfPresent = (
  values: ReadonlyArray<number | null>,
): ReadonlyArray<number | null> | undefined =>
  Arr.some(values, (v) => v !== null) ? values : undefined;

const firstFinite = (...values: ReadonlyArray<unknown>): number | null => {
  for (const value of values) {
    const num = toFiniteNumber(value);
    if (num !== null) {
      return num;
    }
  }
  return null;
};

const extractColumns = (
  records: ReadonlyArray<FitRecord>,
  startedAtMs: number,
): RunSampleColumns => {
  const elapsedSec: Array<number> = [];
  const powerW: Array<number | null> = [];
  const heartRateBpm: Array<number | null> = [];
  const speedMps: Array<number | null> = [];
  const cadenceSpm: Array<number | null> = [];
  const altitudeM: Array<number | null> = [];
  const distanceM: Array<number | null> = [];
  const lat: Array<number | null> = [];
  const lon: Array<number | null> = [];
  const formPowerW: Array<number | null> = [];
  const legSpringStiffness: Array<number | null> = [];
  const airPowerW: Array<number | null> = [];
  const temperatureC: Array<number | null> = [];

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record === undefined) {
      continue;
    }
    elapsedSec.push(elapsedForRecord(record, startedAtMs, i));
    powerW.push(firstFinite(record.power, readDeveloperNumber(record, ["Power", "power"])));
    heartRateBpm.push(toFiniteNumber(record.heart_rate));
    speedMps.push(firstFinite(record.enhanced_speed, record.speed));
    cadenceSpm.push(normalizeCadence(toFiniteNumber(record.cadence)));
    altitudeM.push(firstFinite(record.enhanced_altitude, record.altitude));
    distanceM.push(toFiniteNumber(record.distance));
    lat.push(toFiniteNumber(record.position_lat));
    lon.push(toFiniteNumber(record.position_long));
    formPowerW.push(readDeveloperNumber(record, ["Form Power", "form_power", "formPower"]));
    legSpringStiffness.push(
      readDeveloperNumber(record, [
        "Leg Spring Stiffness",
        "leg_spring_stiffness",
        "legSpringStiffness",
      ]),
    );
    airPowerW.push(readDeveloperNumber(record, ["Air Power", "air_power", "airPower"]));
    temperatureC.push(
      firstFinite(record.temperature, readDeveloperNumber(record, ["Temperature", "temperature"])),
    );
  }

  return {
    elapsedSec,
    powerW,
    heartRateBpm,
    speedMps,
    cadenceSpm,
    altitudeM,
    distanceM,
    lat,
    lon,
    formPowerW: optionalIfPresent(formPowerW),
    legSpringStiffness: optionalIfPresent(legSpringStiffness),
    airPowerW: optionalIfPresent(airPowerW),
    temperatureC: optionalIfPresent(temperatureC),
  };
};

type FitSession = NonNullable<ParsedFit["sessions"]>[number];

const fromSession = <T>(
  session: FitSession | undefined,
  read: (s: FitSession) => T,
): T | undefined => (session === undefined ? undefined : read(session));

const summarizeParsedFit = (
  parsed: ParsedFit,
  columns: RunSampleColumns,
  startedAtMs: number,
): ParsedRun => {
  const session = parsed.sessions?.[0];
  const lastElapsed = columns.elapsedSec[columns.elapsedSec.length - 1] ?? 0;
  const durationSec =
    firstFinite(
      fromSession(session, (s) => s.total_timer_time),
      fromSession(session, (s) => s.total_elapsed_time),
    ) ?? Math.max(1, lastElapsed);
  const totalDistanceM =
    firstFinite(
      fromSession(session, (s) => s.total_distance),
      maxOf(columns.distanceM),
    ) ?? 0;
  const avgCadence = firstFinite(
    normalizeCadence(toFiniteNumber(fromSession(session, (s) => s.avg_cadence))),
    meanOf(columns.cadenceSpm),
  );

  return {
    sourceId: extractSourceId(parsed, startedAtMs, durationSec),
    startedAtMs,
    durationSec: Math.round(durationSec),
    distanceM: Math.round(totalDistanceM * 10) / 10,
    averagePowerW: round1(
      firstFinite(
        fromSession(session, (s) => s.avg_power),
        meanOf(columns.powerW),
      ),
    ),
    maxPowerW: round1(
      firstFinite(
        fromSession(session, (s) => s.max_power),
        maxOf(columns.powerW),
      ),
    ),
    averageHeartRateBpm: roundInt(
      firstFinite(
        fromSession(session, (s) => s.avg_heart_rate),
        meanOf(columns.heartRateBpm),
      ),
    ),
    maxHeartRateBpm: roundInt(
      firstFinite(
        fromSession(session, (s) => s.max_heart_rate),
        maxOf(columns.heartRateBpm),
      ),
    ),
    averageSpeedMps: round3(
      firstFinite(
        fromSession(session, (s) => s.enhanced_avg_speed),
        fromSession(session, (s) => s.avg_speed),
        meanOf(columns.speedMps),
      ),
    ),
    averageCadenceSpm: roundInt(avgCadence),
    elevationGainM: round1(
      firstFinite(
        fromSession(session, (s) => s.total_ascent),
        computeElevationGain(columns.altitudeM),
      ),
    ),
    columns,
    signature64: computeSignature64(columns),
    bestPowers: computeBestPowers(columns.powerW),
  };
};

/** Parses raw FIT bytes into a typed Leveret run summary and 1 Hz sample columns. */
export const parseFitBuffer = (bytes: Uint8Array): Effect.Effect<ParsedRun, FitParseError> =>
  Effect.gen(function* () {
    if (bytes.byteLength < 14) {
      return yield* new FitParseError({
        message: "FIT buffer is shorter than the 14-byte header.",
      });
    }
    const parser = new FitParser({
      force: true,
      speedUnit: "m/s",
      lengthUnit: "m",
      temperatureUnit: "celsius",
      elapsedRecordField: true,
      mode: "list",
    });

    const parsed = yield* Effect.tryPromise({
      try: () => parser.parseAsync(toArrayBuffer(bytes)),
      catch: (error) => new FitParseError({ message: String(error) }),
    });

    const records = parsed.records ?? [];
    if (records.length === 0) {
      return yield* new FitParseError({ message: "FIT file contains no record samples." });
    }

    const session = parsed.sessions?.[0];
    const startedAtMs =
      (session !== undefined ? toEpochMs(session.start_time) : null) ??
      toEpochMs(records[0]?.timestamp);
    if (startedAtMs === null) {
      return yield* new FitParseError({ message: "FIT file has no valid start timestamp." });
    }

    const columns = extractColumns(records, startedAtMs);
    return summarizeParsedFit(parsed, columns, startedAtMs);
  });

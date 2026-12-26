/**
 * FIT binary parser producing Leveret's internal run summary, 1 Hz sample
 * columns, 64-point pace/HR signature, and mean-maximal power curve
 * (ADR 0003, ADR 0008, ADR 0010).
 */
import { computePowerCurve } from "@leveret/models/PowerCurve";
import { computeRunSignature, SIGNATURE_POINT_COUNT } from "@leveret/models/Signature";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import FitParser, { type ParsedFit } from "fit-file-parser";
import type { RunSampleColumns } from "./ColumnCodec.ts";
import { type FilePowerSource, fitPowerSource } from "./FitPowerSource.ts";

/** Fixed number of bars in a run signature (64). */
export const SIGNATURE_POINTS: number = SIGNATURE_POINT_COUNT;

/** Maximum accepted duration / 1 Hz grid length for a single FIT import (~13.9 hours). */
export const MAX_FIT_DURATION_SEC = 50_000;

/** The marker that each FIT file has at byte 8 of its header. */
const FIT_MARKER = ".FIT";

/** `true` when the bytes start with a FIT header. */
const hasFitHeader = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 14 && new TextDecoder().decode(bytes.subarray(8, 12)) === FIT_MARKER;

/** The run is longer than the sample columns can hold. */
export const TOO_LONG =
  "The run is longer than 13 hours and 53 minutes. Split it into shorter runs.";

/**
 * The file does not hold a run that Leveret can read. The import page shows
 * the message, so it says what is wrong and what the runner can do.
 */
export class FitParseError extends Schema.TaggedError<FitParseError>()(
  "@leveret/ingest/FitParseError",
  {
    message: Schema.String,
    nonRunSport: Schema.optionalKey(Schema.String),
  },
) {}

export interface BestPowerPoint {
  readonly durationSec: number;
  readonly watts: number;
}

export interface RunSignature64 {
  readonly paceSecPerKm: ReadonlyArray<number | null>;
  readonly heartRateBpm: ReadonlyArray<number | null>;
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
  readonly powerSource: FilePowerSource;
  readonly columns: RunSampleColumns;
  readonly signature64: RunSignature64;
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
    return Math.max(0, Math.round(explicit));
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

const nullFilled = (length: number): Array<number | null> =>
  Array.from({ length }, (): number | null => null);

const assignIfNonNull = (
  target: Array<number | null>,
  index: number,
  value: number | null,
): void => {
  if (value !== null) {
    target[index] = value;
  }
};

/**
 * Resamples FIT records onto an integer 1 Hz `elapsedSec` grid (`0..maxSec`)
 * with `null` values for missing seconds and pauses.
 */
const extractColumns1Hz = (
  records: ReadonlyArray<FitRecord>,
  startedAtMs: number,
): Effect.Effect<RunSampleColumns, FitParseError> =>
  Effect.gen(function* () {
    if (records.length > MAX_FIT_DURATION_SEC) {
      return yield* new FitParseError({ message: TOO_LONG });
    }

    const indexed: Array<{ readonly sec: number; readonly record: FitRecord }> = [];
    let maxSec = 0;
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      if (record === undefined) {
        continue;
      }
      const sec = elapsedForRecord(record, startedAtMs, i);
      if (sec > maxSec) {
        maxSec = sec;
      }
      indexed.push({ sec, record });
    }

    const gridLen = maxSec + 1;
    if (gridLen > MAX_FIT_DURATION_SEC) {
      return yield* new FitParseError({ message: TOO_LONG });
    }

    const elapsedSec = Array.from({ length: gridLen }, (_, s) => s);
    const powerW = nullFilled(gridLen);
    const heartRateBpm = nullFilled(gridLen);
    const speedMps = nullFilled(gridLen);
    const cadenceSpm = nullFilled(gridLen);
    const altitudeM = nullFilled(gridLen);
    const distanceM = nullFilled(gridLen);
    const lat = nullFilled(gridLen);
    const lon = nullFilled(gridLen);
    const formPowerW = nullFilled(gridLen);
    const legSpringStiffness = nullFilled(gridLen);
    const airPowerW = nullFilled(gridLen);
    const temperatureC = nullFilled(gridLen);

    for (const { sec, record } of indexed) {
      assignIfNonNull(
        powerW,
        sec,
        firstFinite(record.power, readDeveloperNumber(record, ["Power", "power"])),
      );
      assignIfNonNull(heartRateBpm, sec, toFiniteNumber(record.heart_rate));
      assignIfNonNull(speedMps, sec, firstFinite(record.enhanced_speed, record.speed));
      assignIfNonNull(cadenceSpm, sec, normalizeCadence(toFiniteNumber(record.cadence)));
      assignIfNonNull(altitudeM, sec, firstFinite(record.enhanced_altitude, record.altitude));
      assignIfNonNull(distanceM, sec, toFiniteNumber(record.distance));
      assignIfNonNull(lat, sec, toFiniteNumber(record.position_lat));
      assignIfNonNull(lon, sec, toFiniteNumber(record.position_long));
      assignIfNonNull(
        formPowerW,
        sec,
        readDeveloperNumber(record, ["Form Power", "form_power", "formPower"]),
      );
      assignIfNonNull(
        legSpringStiffness,
        sec,
        readDeveloperNumber(record, [
          "Leg Spring Stiffness",
          "leg_spring_stiffness",
          "legSpringStiffness",
        ]),
      );
      assignIfNonNull(
        airPowerW,
        sec,
        readDeveloperNumber(record, ["Air Power", "air_power", "airPower"]),
      );
      assignIfNonNull(
        temperatureC,
        sec,
        firstFinite(
          record.temperature,
          readDeveloperNumber(record, ["Temperature", "temperature"]),
        ),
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
  });

type FitSession = NonNullable<ParsedFit["sessions"]>[number];

const fromSession = <T>(
  session: FitSession | undefined,
  read: (s: FitSession) => T,
): T | undefined => (session === undefined ? undefined : read(session));

const speedToPaceSecPerKm = (speedMps: number | null): number | null =>
  speedMps !== null && Number.isFinite(speedMps) && speedMps > 0 ? 1000 / speedMps : null;

const buildSignature64 = (columns: RunSampleColumns): RunSignature64 => {
  const paceSecondsPerKm = Arr.map(columns.speedMps, speedToPaceSecPerKm);
  const signature = computeRunSignature({
    paceSecondsPerKm,
    heartRateBpm: columns.heartRateBpm,
  });
  return {
    paceSecPerKm: Arr.map(signature.points, (point) => point.paceSecondsPerKm),
    heartRateBpm: Arr.map(signature.points, (point) => point.heartRateBpm),
  };
};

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
  const powerCurve = computePowerCurve(columns.powerW);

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
    powerSource: fitPowerSource(parsed),
    columns,
    signature64: buildSignature64(columns),
    bestPowers: Arr.map(powerCurve.points, (point) => ({
      durationSec: point.durationSeconds,
      watts: point.watts,
    })),
  };
};

/** The parser combines all records. A single ride in a mixed activity would affect the power curve. */
const nonRunSportOf = (parsed: ParsedFit): string | null => {
  for (const messages of [parsed.sessions, parsed.laps, parsed.sports]) {
    for (const { sport } of messages ?? []) {
      if (sport !== undefined && sport !== "generic" && sport !== "running") {
        return Str.replaceAll("_", " ")(String(sport));
      }
    }
  }
  return null;
};

/** Parses raw FIT bytes into a typed Leveret run summary and 1 Hz sample columns. */
export const parseFitBuffer = (bytes: Uint8Array): Effect.Effect<ParsedRun, FitParseError> =>
  Effect.gen(function* () {
    if (!hasFitHeader(bytes)) {
      return yield* new FitParseError({ message: "This is not a FIT file. Choose a .fit file." });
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
      catch: () =>
        new FitParseError({
          message: "The FIT file is damaged or incomplete. Export it again.",
        }),
    });

    const nonRunSport = nonRunSportOf(parsed);
    if (nonRunSport !== null) {
      return yield* new FitParseError({
        nonRunSport,
        message: `This FIT file contains ${nonRunSport}. Choose a run.`,
      });
    }

    const records = parsed.records ?? [];
    if (records.length === 0) {
      return yield* new FitParseError({
        message: "The FIT file has no run data. Choose the file of a recorded run.",
      });
    }

    const session = parsed.sessions?.[0];
    const startedAtMs =
      (session !== undefined ? toEpochMs(session.start_time) : null) ??
      toEpochMs(records[0]?.timestamp);
    if (startedAtMs === null) {
      return yield* new FitParseError({
        message: "The FIT file has no start time. Export it again.",
      });
    }

    const columns = yield* extractColumns1Hz(records, startedAtMs);
    return summarizeParsedFit(parsed, columns, startedAtMs);
  });

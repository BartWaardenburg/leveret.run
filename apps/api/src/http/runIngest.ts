/** Run ingest, weather enrichment, and Strava activity import helpers. */
import { InternalError } from "@leveret/contract/Errors";
import { RECORDING_TOO_LONG_TEXT } from "@leveret/contract/Recording";
import type { StravaActivityUpload, StravaImportResult } from "@leveret/contract/Runs";
import {
  type DecodeRefusal,
  encodeSampleColumns,
  type RunSampleColumns,
  sha256Hex,
} from "@leveret/ingest/ColumnCodec";
import { isDuplicateRun } from "@leveret/ingest/Duplicate";
import type { ParsedRun } from "@leveret/ingest/FitParser";
import type { decodeRecording, summarizeWatchRecording } from "@leveret/ingest/RecordingCodec";
import { parseStravaActivityFile, StravaNotRunError } from "@leveret/ingest/StravaActivity";
import { isStravaRunType } from "@leveret/ingest/StravaArchive";
import { extractRunBestEfforts } from "@leveret/models/bestEfforts";
import { computeSteadyEfficiency } from "@leveret/models/efficiency";
import { stretchTrack, trackBox } from "@leveret/models/Stretch";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { decodeBase64Bytes, sha256HexString } from "../auth/crypto.ts";
import { orInternal } from "../errors/internalError.ts";
import { refusedStart } from "../time/localDate.ts";
import {
  DeletedRunIdError,
  type RecordRunInput,
  type RecordRunResult,
} from "../userStore/schema.ts";
import type { ApiBackend } from "./backend.ts";
import { uploadRun } from "./runUpload.ts";

export const buildWatchRecordInput = (
  runId: string,
  decoded: ReturnType<typeof decodeRecording> extends Effect.Effect<infer A, infer _E, infer _R>
    ? A
    : never,
  summarized: ReturnType<typeof summarizeWatchRecording>,
  sampleObjectKey: string,
  sampleSha256: string,
  originalObjectKey: string,
  originalSha256: string,
): RecordRunInput => {
  const watchRunDate = DateTime.formatIsoDateUtc(DateTime.makeUnsafe(summarized.startedAtMs));
  const bestEfforts = extractRunBestEfforts({
    runId,
    date: watchRunDate,
    elapsedSec: summarized.columns.elapsedSec,
    distanceM: summarized.columns.distanceM,
    powerW: summarized.columns.powerW,
    heartRateBpm: summarized.columns.heartRateBpm,
  });
  const steady = computeSteadyEfficiency(
    summarized.columns.powerW,
    summarized.columns.heartRateBpm,
  );
  return {
    id: runId,
    sourceId: summarized.sourceId,
    filename: summarized.filename,
    startedAt: summarized.startedAtMs,
    durationSec: summarized.durationSec,
    distanceM: summarized.distanceM,
    averagePowerW: summarized.averagePowerW,
    maxPowerW: summarized.maxPowerW,
    averageHeartRateBpm: summarized.averageHeartRateBpm,
    maxHeartRateBpm: summarized.maxHeartRateBpm,
    averageSpeedMps: summarized.averageSpeedMps,
    averageCadenceSpm: summarized.averageCadenceSpm,
    elevationGainM: summarized.elevationGainM,
    strydCpWatts: null,
    powerSource: decoded.header.powerSource,
    signature64: summarized.signature64,
    bestPowers: summarized.bestPowers,
    bestEfforts,
    decouplingPct: steady?.decouplingPct ?? null,
    efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
    stepResults: summarized.stepResults,
    ...(decoded.header.family === undefined ? {} : { family: decoded.header.family }),
    powerW: summarized.columns.powerW,
    sampleObjectKey,
    sampleSha256,
    originalObjectKey,
    originalSha256,
    timeZone: decoded.header.timeZone ?? null,
    preparedRunId: decoded.header.preparedRunId,
    box: trackBox(stretchTrack(summarized.columns)),
  };
};

/** The time that a WeatherKit lookup may take before the ingest goes on without weather. */
const WEATHER_TIMEOUT = "4 seconds";

/** The first sample with a position, or `null` for a run without GPS. */
const firstPosition = (
  columns: RunSampleColumns,
): { readonly lat: number; readonly lon: number; readonly elapsedSec: number } | null => {
  for (let index = 0; index < columns.lat.length; index += 1) {
    const lat = columns.lat[index];
    const lon = columns.lon[index];
    if (lat !== null && lat !== undefined && lon !== null && lon !== undefined) {
      return { lat, lon, elapsedSec: columns.elapsedSec[index] ?? 0 };
    }
  }
  return null;
};

/**
 * Adds the WeatherKit conditions at the start to a new run. A missing
 * position, no WeatherKit values, a timeout, or a WeatherKit failure leaves
 * the run without weather and never fails the ingest.
 */
export const enrichRunWeather = (
  backend: ApiBackend,
  userId: string,
  runId: string,
  columns: RunSampleColumns,
  startedAtMs: number,
): Effect.Effect<void> => {
  const position = firstPosition(columns);
  if (position === null) {
    return Effect.void;
  }
  return backend.weather
    .lookup({
      lat: position.lat,
      lon: position.lon,
      atMs: startedAtMs + position.elapsedSec * 1000,
    })
    .pipe(
      Effect.flatMap((weather) =>
        weather === null
          ? Effect.void
          : Effect.asVoid(backend.setRunWeather(userId, runId, weather)),
      ),
      Effect.timeout(WEATHER_TIMEOUT),
      Effect.catchCause((cause) => Effect.logWarning("Run weather enrichment failed", cause)),
    );
};

/** The number of times that an import asks for another identifier after a delete of its run. */
const DELETED_RUN_ID_RETRIES = 2;

/** The original file of an imported run: its bytes and its file ending, for example `fit.gz`. */
interface ImportedOriginal {
  readonly bytes: Uint8Array;
  readonly extension: string;
}

/**
 * Stores a parsed run: the original file and the column samples in R2, and
 * the summary in the user store, which applies the ADR 0008 duplicate rule.
 * A new run gets its weather. A delete can close the identifier before the
 * store write: the import then takes the next one with a new upload.
 */
export const ingestParsedRun = (
  backend: ApiBackend,
  userId: string,
  parsed: ParsedRun,
  original: ImportedOriginal,
  options: {
    readonly filename: string;
    readonly title?: string;
    readonly strydCpWatts: number | null;
    readonly timeZone: string | null;
  },
): Effect.Effect<RecordRunResult, InternalError> =>
  Effect.gen(function* () {
    const originalSha256 = yield* sha256Hex(original.bytes).pipe(orInternal("run.import"));
    const encoded = yield* encodeSampleColumns(parsed.columns).pipe(orInternal("run.import"));
    const sourceHash = yield* sha256HexString(parsed.sourceId).pipe(orInternal("run.import"));
    const steady = computeSteadyEfficiency(parsed.columns.powerW, parsed.columns.heartRateBpm);

    const summary = {
      sourceId: parsed.sourceId,
      filename: options.filename,
      startedAt: parsed.startedAtMs,
      durationSec: parsed.durationSec,
      distanceM: parsed.distanceM,
      averagePowerW: parsed.averagePowerW,
      maxPowerW: parsed.maxPowerW,
      averageHeartRateBpm: parsed.averageHeartRateBpm,
      maxHeartRateBpm: parsed.maxHeartRateBpm,
      averageSpeedMps: parsed.averageSpeedMps,
      averageCadenceSpm: parsed.averageCadenceSpm,
      elevationGainM: parsed.elevationGainM,
      strydCpWatts: options.strydCpWatts,
      powerSource: parsed.powerSource,
      signature64: parsed.signature64,
      bestPowers: parsed.bestPowers,
      decouplingPct: steady?.decouplingPct ?? null,
      efficiencyWPerBpm: steady?.efficiencyWPerBpm ?? null,
      ...(options.title === undefined ? {} : { title: options.title }),
      powerW: parsed.columns.powerW,
      sampleSha256: encoded.sha256,
      originalSha256,
      timeZone: options.timeZone,
      box: trackBox(stretchTrack(parsed.columns)),
    };

    const attempt = Effect.gen(function* () {
      const runId = yield* backend.getImportRunId(userId, `run_${Str.slice(0, 16)(sourceHash)}`);
      const bestEfforts = extractRunBestEfforts({
        runId,
        date: DateTime.formatIsoDateUtc(DateTime.makeUnsafe(parsed.startedAtMs)),
        elapsedSec: parsed.columns.elapsedSec,
        distanceM: parsed.columns.distanceM,
        powerW: parsed.columns.powerW,
        heartRateBpm: parsed.columns.heartRateBpm,
      });
      return yield* uploadRun(
        backend,
        userId,
        runId,
        { original: { ...original, sha256: originalSha256 }, samples: encoded },
        (keys) => backend.recordRun(userId, { ...summary, ...keys, id: runId, bestEfforts }),
        ({ deduplicated }) => !deduplicated,
      );
    });
    const stored = yield* attempt.pipe(
      Effect.retry({ times: DELETED_RUN_ID_RETRIES, while: Schema.is(DeletedRunIdError) }),
      Effect.mapError((error) =>
        Schema.is(DeletedRunIdError)(error)
          ? new InternalError({ message: "The run changed during this request. Try again." })
          : error,
      ),
    );
    if (!stored.deduplicated) {
      yield* enrichRunWeather(backend, userId, stored.runId, parsed.columns, parsed.startedAtMs);
    }
    return stored;
  });

/** The last segment of a path. */
const baseName = (path: string): string => {
  const segments = Str.split("/")(path);
  return segments[segments.length - 1] ?? path;
};

/** The file ending of an archive path after its base name, for example `fit.gz`. */
const fileExtension = (path: string): string => {
  const name = Str.toLowerCase(baseName(path));
  return Option.match(Str.indexOf(".")(name), {
    onNone: () => "bin",
    onSome: (dot) => Str.slice(dot + 1)(name),
  });
};

/** A run that the import compares new activities with: stored runs and runs of this batch. */
export interface KnownRun {
  readonly id: string;
  readonly sourceId: string;
  readonly startedAtMs: number;
  readonly durationSec: number;
}

const stravaResult = (
  activity: StravaActivityUpload,
  status: StravaImportResult["status"],
  runId: string | null,
  reason: string | null,
): StravaImportResult => ({ path: activity.path, status, runId, reason });

/** Why the API does not import an activity file: it is not a run, or it does not read. */
interface StravaReadProblem {
  readonly status: "skipped" | "failed";
  readonly reason: string;
}

/** The bytes and the parsed run of an activity file, or the reason that the API does not import it. */
const readStravaActivity = (
  activity: StravaActivityUpload,
): Effect.Effect<{ readonly bytes: Uint8Array; readonly parsed: ParsedRun }, StravaReadProblem> =>
  decodeBase64Bytes(activity.dataBase64).pipe(
    Effect.mapError((): StravaReadProblem => ({
      status: "failed",
      reason: "The file data is not base64.",
    })),
    Effect.flatMap((bytes) =>
      parseStravaActivityFile(activity.path, bytes, activity.activityId ?? null).pipe(
        Effect.map((parsed) => ({ bytes, parsed })),
        Effect.mapError((error): StravaReadProblem => ({
          status: Schema.is(StravaNotRunError)(error) ? "skipped" : "failed",
          reason: error.message,
        })),
        Effect.tap(({ parsed }) => {
          const reason = refusedStart(parsed.startedAtMs);
          return reason === null
            ? Effect.void
            : Effect.fail<StravaReadProblem>({ status: "failed", reason });
        }),
      ),
    ),
  );

/** The ingest options of an activity: its file name, zone and title. */
const stravaIngestOptions = (activity: StravaActivityUpload) => {
  const title = Str.trim(activity.name ?? "");
  return {
    filename: baseName(activity.path),
    strydCpWatts: null,
    timeZone: activity.timeZone ?? null,
    ...(title === "" ? {} : { title }),
  };
};

/**
 * Imports one activity of a Strava export. An activity that is not a run is
 * skipped if the CSV row, FIT file or GPX track names another sport. A run that
 * matches a known run under the ADR 0008 rule is a duplicate and writes
 * nothing. A storage failure fails only this activity, so the results of
 * the other activities stay correct. `known` grows with each imported run.
 */
export const importStravaActivity = (
  backend: ApiBackend,
  userId: string,
  activity: StravaActivityUpload,
  known: Array<KnownRun>,
): Effect.Effect<StravaImportResult> =>
  Effect.gen(function* () {
    if (activity.activityType !== undefined && !isStravaRunType(activity.activityType)) {
      return stravaResult(activity, "skipped", null, `${activity.activityType} is not a run.`);
    }
    const read = yield* Effect.result(readStravaActivity(activity));
    if (read._tag === "Failure") {
      return stravaResult(activity, read.failure.status, null, read.failure.reason);
    }
    const { bytes, parsed } = read.success;
    const window = {
      sourceId: parsed.sourceId,
      startedAtMs: parsed.startedAtMs,
      durationSec: parsed.durationSec,
    };
    const duplicate = Arr.findFirst(known, (candidate) => isDuplicateRun(candidate, window));
    if (duplicate._tag === "Some") {
      return stravaResult(activity, "duplicate", duplicate.value.id, null);
    }
    const stored = yield* Effect.result(
      ingestParsedRun(
        backend,
        userId,
        parsed,
        { bytes, extension: fileExtension(activity.path) },
        stravaIngestOptions(activity),
      ),
    );
    if (stored._tag === "Failure") {
      yield* Effect.logWarning("Strava activity import failed", {
        path: activity.path,
      });
      return stravaResult(activity, "failed", null, "Not stored");
    }
    known.push({ id: stored.success.runId, ...window });
    return stravaResult(
      activity,
      stored.success.deduplicated ? "duplicate" : "imported",
      stored.success.runId,
      null,
    );
  });

type RecordingRefusal = DecodeRefusal | "damage";

/**
 * The answers to a recording that does not decode. The watch shows the text in
 * at most three short lines and stops the upload, so the text tells when the
 * run itself is good.
 */
export const RECORDING_REFUSAL_TEXTS: Readonly<Record<RecordingRefusal, string>> = {
  damage: "The recording is damaged or incomplete.",
  version: "The run is safe on your watch. Update the app to upload it.",
  size: RECORDING_TOO_LONG_TEXT,
};

/**
 * Versioned watch recording binary codec and run summary builder (ADR 0006).
 *
 * Container layout (`LVRR`, version 1):
 * - Magic: 4 bytes ASCII "LVRR" (0x4c, 0x56, 0x52, 0x52)
 * - Version: 1 byte uint8 (1)
 * - Compression: 1 byte uint8 (0 = raw LVRC columns, 1 = deflate-compressed LVRC columns)
 * - Header length: 4 bytes uint32 LE
 * - Header: UTF-8 JSON matching `RecordingHeader`
 * - Body: LVRC binary column payload (raw or deflate-compressed)
 */
import {
  RECORDING_FORMAT_VERSION,
  RecordingHeader,
  type RecordingStepEvent,
} from "@leveret/contract/Recording";
import type { RunStepResult } from "@leveret/contract/Runs";
import { computePowerCurve } from "@leveret/models/PowerCurve";
import { computeRunSignature } from "@leveret/models/Signature";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  DecodeRefusal,
  decodeSampleColumnsRaw,
  encodeSampleColumnsRaw,
  type RunSampleColumns,
  sha256Hex,
} from "./ColumnCodec.ts";
import { watchSourceId } from "./Duplicate.ts";
import type { BestPowerPoint, RunSignature64 } from "./FitParser.ts";

const RECORDING_MAGIC = [0x4c, 0x56, 0x52, 0x52] as const; // "LVRR"
const CONTAINER_HEADER_BYTES = 10;
const COMPRESSION_NONE = 0;
const COMPRESSION_DEFLATE = 1;

export class RecordingCodecError extends Schema.TaggedError<RecordingCodecError>()(
  "@leveret/ingest/RecordingCodecError",
  {
    operation: Schema.String,
    message: Schema.String,
    refusal: Schema.optionalKey(DecodeRefusal),
  },
) {}

export interface WatchRecording {
  readonly header: RecordingHeader;
  readonly samples: RunSampleColumns;
}

export interface EncodedRecording {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly version: number;
}

export interface SummarizedWatchRecording {
  readonly runId: string;
  readonly sourceId: string;
  readonly filename: string;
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
  readonly signature64: RunSignature64;
  readonly bestPowers: ReadonlyArray<BestPowerPoint>;
  readonly stepResults: ReadonlyArray<RunStepResult>;
}

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const deflateCompress = (raw: Uint8Array): Effect.Effect<Uint8Array, RecordingCodecError> =>
  Effect.tryPromise({
    try: () => {
      const stream = new Blob([toArrayBuffer(raw)])
        .stream()
        .pipeThrough(new CompressionStream("deflate"));
      return new Response(stream).arrayBuffer();
    },
    catch: (error) =>
      new RecordingCodecError({ operation: "deflateCompress", message: String(error) }),
  }).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

/** Maximum allowed decompressed LVRC body size in bytes (16 MiB). */
export const MAX_DECOMPRESSED_RECORDING_BYTES = 16 * 1024 * 1024;

/**
 * The most step events that a recording can hold. A workout has at most 200
 * steps, and the other events are laps that the runner makes with a button.
 * Each event can read all samples, so the number limits the work. Matches
 * `RecordingCodec.maxStepEvents` in `swift/LeveretCore`.
 */
export const MAX_STEP_EVENTS = 2000;

const readStreamWithLimit = (
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Effect.Effect<Uint8Array, RecordingCodecError> =>
  Effect.gen(function* () {
    const reader = stream.getReader();
    const chunks: Array<Uint8Array> = [];
    let total = 0;
    for (;;) {
      const next = yield* Effect.tryPromise({
        try: () => reader.read(),
        catch: (error) =>
          new RecordingCodecError({ operation: "deflateDecompress", message: String(error) }),
      });
      if (next.done) {
        break;
      }
      if (next.value !== undefined) {
        total += next.value.byteLength;
        if (total > maxBytes) {
          yield* Effect.tryPromise({
            try: () => reader.cancel(),
            catch: () =>
              new RecordingCodecError({
                operation: "deflateDecompress",
                message: `Decompressed recording body exceeds ${String(maxBytes)} byte limit.`,
              }),
          });
          return yield* new RecordingCodecError({
            operation: "deflateDecompress",
            message: `Decompressed recording body exceeds ${String(maxBytes)} byte limit.`,
            refusal: "size",
          });
        }
        chunks.push(next.value);
      }
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  });

const deflateDecompress = (
  compressed: Uint8Array,
): Effect.Effect<Uint8Array, RecordingCodecError> => {
  const stream = new Blob([toArrayBuffer(compressed)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return readStreamWithLimit(stream, MAX_DECOMPRESSED_RECORDING_BYTES);
};

const readUint32Le = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)) >>>
  0;

const RecordingHeaderJson = Schema.fromJsonString(RecordingHeader);

const JsonText = Schema.fromJsonString(Schema.Unknown);

/** Encodes a `WatchRecording` into the version 1 `LVRR` binary container with SHA-256. */
export const encodeRecording = (
  recording: WatchRecording,
  options?: { readonly compress?: boolean },
): Effect.Effect<EncodedRecording, RecordingCodecError> =>
  Effect.gen(function* () {
    const headerJson = yield* Schema.encodeUnknownEffect(RecordingHeaderJson)(
      recording.header,
    ).pipe(
      Effect.mapError(
        (error) =>
          new RecordingCodecError({
            operation: "encodeRecording.header",
            message: String(error),
          }),
      ),
    );
    const headerBytes = new TextEncoder().encode(headerJson);
    const rawBody = yield* encodeSampleColumnsRaw(recording.samples).pipe(
      Effect.mapError(
        (error) =>
          new RecordingCodecError({
            operation: "encodeRecording.samples",
            message: error.message,
          }),
      ),
    );
    const useDeflate = options?.compress === true;
    const bodyBytes = useDeflate ? yield* deflateCompress(rawBody) : rawBody;

    const headerLen = headerBytes.byteLength;
    const totalLength = CONTAINER_HEADER_BYTES + headerLen + bodyBytes.byteLength;
    const out = new Uint8Array(totalLength);
    out[0] = RECORDING_MAGIC[0];
    out[1] = RECORDING_MAGIC[1];
    out[2] = RECORDING_MAGIC[2];
    out[3] = RECORDING_MAGIC[3];
    out[4] = RECORDING_FORMAT_VERSION;
    out[5] = useDeflate ? COMPRESSION_DEFLATE : COMPRESSION_NONE;
    out[6] = headerLen & 0xff;
    out[7] = (headerLen >>> 8) & 0xff;
    out[8] = (headerLen >>> 16) & 0xff;
    out[9] = (headerLen >>> 24) & 0xff;
    out.set(headerBytes, CONTAINER_HEADER_BYTES);
    out.set(bodyBytes, CONTAINER_HEADER_BYTES + headerLen);

    const sha256 = yield* sha256Hex(out).pipe(
      Effect.mapError(
        (error) =>
          new RecordingCodecError({
            operation: "encodeRecording.sha256",
            message: error.message,
          }),
      ),
    );
    return {
      bytes: out,
      sha256,
      version: RECORDING_FORMAT_VERSION,
    };
  });

interface ParsedContainerHeader {
  readonly compression: number;
  readonly bodyOffset: number;
}

const hasRecordingMagic = (bytes: Uint8Array): boolean =>
  Arr.every(RECORDING_MAGIC, (expected, index) => bytes[index] === expected);

const parseContainerHeader = (
  bytes: Uint8Array,
): Effect.Effect<ParsedContainerHeader, RecordingCodecError> => {
  if (bytes.byteLength < CONTAINER_HEADER_BYTES) {
    return Effect.fail(
      new RecordingCodecError({
        operation: "decodeRecording",
        message: "Recording buffer shorter than container header.",
      }),
    );
  }
  if (!hasRecordingMagic(bytes)) {
    return Effect.fail(
      new RecordingCodecError({
        operation: "decodeRecording",
        message: "Invalid recording magic header.",
      }),
    );
  }
  const version = bytes[4];
  if (version !== RECORDING_FORMAT_VERSION) {
    return Effect.fail(
      new RecordingCodecError({
        operation: "decodeRecording",
        message: `Unsupported recording version ${String(version)}.`,
        refusal: "version",
      }),
    );
  }
  const compression = bytes[5];
  if (compression !== COMPRESSION_NONE && compression !== COMPRESSION_DEFLATE) {
    return Effect.fail(
      new RecordingCodecError({
        operation: "decodeRecording",
        message: `Unsupported recording compression codec ${String(compression)}.`,
      }),
    );
  }
  const bodyOffset = CONTAINER_HEADER_BYTES + readUint32Le(bytes, 6);
  if (bodyOffset > bytes.byteLength) {
    return Effect.fail(
      new RecordingCodecError({
        operation: "decodeRecording",
        message: "Recording header length exceeds buffer size.",
      }),
    );
  }
  return Effect.succeed({ compression, bodyOffset });
};

/** Decodes a version 1 `LVRR` binary container into its `RecordingHeader` and `RunSampleColumns`. */
export const decodeRecording = (
  bytes: Uint8Array,
): Effect.Effect<WatchRecording, RecordingCodecError> =>
  Effect.gen(function* () {
    const { compression, bodyOffset } = yield* parseContainerHeader(bytes);

    const headerText = yield* Effect.try({
      try: () =>
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(CONTAINER_HEADER_BYTES, bodyOffset),
        ),
      catch: (error) =>
        new RecordingCodecError({
          operation: "decodeRecording.headerUtf8",
          message: String(error),
        }),
    });
    const headerJson = yield* Schema.decodeEffect(JsonText)(headerText).pipe(
      Effect.mapError(
        (error) =>
          new RecordingCodecError({
            operation: "decodeRecording.header",
            message: String(error),
          }),
      ),
    );
    // Whole JSON with other fields comes from an app with another format, and not from damage.
    const header = yield* Schema.decodeUnknownEffect(RecordingHeader)(headerJson).pipe(
      Effect.mapError(
        (error) =>
          new RecordingCodecError({
            operation: "decodeRecording.header",
            message: String(error),
            refusal: "version",
          }),
      ),
    );

    if (header.stepEvents.length > MAX_STEP_EVENTS) {
      return yield* new RecordingCodecError({
        operation: "decodeRecording.header",
        message: `The recording has more than ${String(MAX_STEP_EVENTS)} step events.`,
      });
    }

    const rawBodySlice = bytes.subarray(bodyOffset);
    const rawColumns =
      compression === COMPRESSION_DEFLATE ? yield* deflateDecompress(rawBodySlice) : rawBodySlice;

    const samples = yield* decodeSampleColumnsRaw(rawColumns).pipe(
      Effect.mapError(
        ({ message, refusal }) =>
          new RecordingCodecError({
            operation: "decodeRecording.samples",
            message,
            ...(refusal === undefined ? {} : { refusal }),
          }),
      ),
    );

    return { header, samples };
  });

const round1 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 10) / 10;

const round3 = (value: number | null): number | null =>
  value === null ? null : Math.round(value * 1000) / 1000;

const roundInt = (value: number | null): number | null =>
  value === null ? null : Math.round(value);

const meanSlice = (
  values: ReadonlyArray<number | null>,
  start: number,
  end: number,
): number | null => {
  const from = Math.max(0, start);
  const to = Math.min(values.length, end);
  let sum = 0;
  let count = 0;
  for (let i = from; i < to; i += 1) {
    const v = values[i] ?? null;
    if (v !== null && Number.isFinite(v)) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

const maxOf = (values: ReadonlyArray<number | null>): number | null => {
  let best: number | null = null;
  for (const v of values) {
    if (v !== null && Number.isFinite(v) && (best === null || v > best)) {
      best = v;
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

const distanceDelta = (
  distances: ReadonlyArray<number | null>,
  start: number,
  end: number,
): number => {
  const from = Math.max(0, start);
  const to = Math.min(distances.length, end);
  let first: number | null = null;
  let last: number | null = null;
  for (let i = from; i < to; i += 1) {
    const d = distances[i] ?? null;
    if (d !== null && Number.isFinite(d)) {
      if (first === null) {
        first = d;
      }
      last = d;
    }
  }
  if (first === null || last === null || last < first) {
    return 0;
  }
  return Math.round((last - first) * 10) / 10;
};

interface TargetSeries {
  readonly min: number;
  readonly max: number;
  readonly readAt: (index: number) => number | null;
}

const resolveTargetSeries = (
  target: RecordingStepEvent["target"],
  samples: RunSampleColumns,
): TargetSeries | null => {
  switch (target.type) {
    case "none":
      return null;
    case "power":
      return {
        min: target.minWatts,
        max: target.maxWatts,
        readAt: (i) => samples.powerW[i] ?? null,
      };
    case "heartRate":
      return {
        min: target.minBeatsPerMinute,
        max: target.maxBeatsPerMinute,
        readAt: (i) => samples.heartRateBpm[i] ?? null,
      };
    case "pace":
      return {
        min: target.minSecondsPerKilometer,
        max: target.maxSecondsPerKilometer,
        readAt: (i) => speedToPaceSecPerKm(samples.speedMps[i] ?? null),
      };
  }
};

const computeInTargetPct = (
  event: RecordingStepEvent,
  samples: RunSampleColumns,
  from: number,
  to: number,
): number | null => {
  const series = resolveTargetSeries(event.target, samples);
  if (series === null) {
    return null;
  }
  let inTarget = 0;
  let valid = 0;
  for (let i = from; i < to; i += 1) {
    const value = series.readAt(i);
    if (value !== null) {
      valid += 1;
      if (value >= series.min && value <= series.max) {
        inTarget += 1;
      }
    }
  }
  return valid > 0 ? Math.round((inTarget / valid) * 1000) / 10 : null;
};

/** The index of the first row whose `elapsedSec` is at or after `second`, or the row count. */
const firstRowAtOrAfter = (elapsedSec: ReadonlyArray<number>, second: number): number => {
  return Option.getOrElse(
    Arr.findFirstIndex(elapsedSec, (value) => value >= second),
    () => elapsedSec.length,
  );
};

/**
 * Computes the planned-vs-actual result of each step. A step holds the rows
 * whose `elapsedSec` is in `[startedAtSec, endedAtSec)`, so a gap in the
 * timestamps does not move a row into the wrong step. The averages use those
 * rows. The distance runs from the first row of the step to the first row at
 * or after `endedAtSec`, which is the first row of the next step. The last
 * step has no such row and ends at its own last row. `WatchRunRecorder` in
 * `swift/LeveretCore` uses the same rule.
 */
const computeStepResults = (
  events: ReadonlyArray<RecordingStepEvent>,
  samples: RunSampleColumns,
): ReadonlyArray<RunStepResult> => {
  const sampleCount = samples.elapsedSec.length;
  return Arr.map(events, (event): RunStepResult => {
    const from = firstRowAtOrAfter(samples.elapsedSec, event.startedAtSec);
    const to = Math.max(from, firstRowAtOrAfter(samples.elapsedSec, event.endedAtSec));
    const distanceEnd = to < sampleCount ? to + 1 : to;
    const actualDurationSec = Math.max(0, event.endedAtSec - event.startedAtSec);
    return {
      stepIndex: event.stepIndex,
      name: event.name,
      kind: event.kind,
      ...(event.isLap === true ? { isLap: true } : {}),
      startedAtSec: event.startedAtSec,
      endedAtSec: event.endedAtSec,
      actualDurationSec,
      actualDistanceM: distanceDelta(samples.distanceM, from, distanceEnd),
      averagePowerW: round1(meanSlice(samples.powerW, from, to)),
      averageHeartRateBpm: roundInt(meanSlice(samples.heartRateBpm, from, to)),
      averageSpeedMps: round3(meanSlice(samples.speedMps, from, to)),
      plannedDurationSec: event.plannedDurationSec ?? null,
      plannedDistanceM: event.plannedDistanceM ?? null,
      plannedMinPowerW: event.target.type === "power" ? event.target.minWatts : null,
      plannedMaxPowerW: event.target.type === "power" ? event.target.maxWatts : null,
      inTargetPct: computeInTargetPct(event, samples, from, to),
    };
  });
};

/** Computes run summary metrics, power curve, signature, and planned-vs-actual step results. */
export const summarizeWatchRecording = (recording: WatchRecording): SummarizedWatchRecording => {
  const { header, samples } = recording;
  const sampleCount = samples.elapsedSec.length;
  const lastElapsed = samples.elapsedSec[sampleCount - 1];
  // The last row covers its own second. `RunTotals` in `swift/LeveretCore` counts the same time.
  const durationSec = lastElapsed === undefined ? 0 : lastElapsed + 1;
  const totalDistanceM = maxOf(samples.distanceM) ?? 0;
  const powerCurve = computePowerCurve(samples.powerW);

  return {
    runId: header.runId,
    sourceId: watchSourceId(header.runId),
    filename: `${header.runId}.lvrr`,
    startedAtMs: header.startedAt,
    durationSec,
    distanceM: Math.round(totalDistanceM * 10) / 10,
    averagePowerW: round1(meanSlice(samples.powerW, 0, sampleCount)),
    maxPowerW: round1(maxOf(samples.powerW)),
    averageHeartRateBpm: roundInt(meanSlice(samples.heartRateBpm, 0, sampleCount)),
    maxHeartRateBpm: roundInt(maxOf(samples.heartRateBpm)),
    averageSpeedMps: round3(meanSlice(samples.speedMps, 0, sampleCount)),
    averageCadenceSpm: roundInt(meanSlice(samples.cadenceSpm, 0, sampleCount)),
    elevationGainM: round1(computeElevationGain(samples.altitudeM)),
    columns: samples,
    signature64: buildSignature64(samples),
    bestPowers: Arr.map(powerCurve.points, (point) => ({
      durationSec: point.durationSeconds,
      watts: point.watts,
    })),
    stepResults: computeStepResults(header.stepEvents, samples),
  };
};

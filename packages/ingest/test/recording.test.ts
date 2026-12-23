import * as NodeServices from "@effect/platform-node/NodeServices";
import { RecordingHeader } from "@leveret/contract/Recording";
import { StepKind } from "@leveret/contract/PreparedRun";
import { RunSampleColumnsSchema } from "@leveret/contract/Runs";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { MAX_SAMPLE_COUNT } from "../src/ColumnCodec.ts";
import {
  decodeRecording,
  encodeRecording,
  MAX_STEP_EVENTS,
  summarizeWatchRecording,
} from "../src/RecordingCodec.ts";

const WatchRecordingVector = Schema.Struct({
  header: RecordingHeader,
  samples: RunSampleColumnsSchema,
  encodedBase64: Schema.NonEmptyString,
  sha256: Schema.String,
});

const readVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "..", "contract", "vectors", "watch-recording.json"),
  );
  return yield* Schema.decodeEffect(Schema.fromJsonString(WatchRecordingVector))(text);
});

const RecorderStep = Schema.Struct({
  stepIndex: Schema.Int,
  startedAtSec: Schema.Int,
  endedAtSec: Schema.Int,
  actualAvgPowerW: Schema.NullOr(Schema.Finite),
  actualAvgHrBpm: Schema.NullOr(Schema.Finite),
  actualDistanceM: Schema.Finite,
});

const RecorderVector = Schema.Struct({
  runId: Schema.String,
  cases: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      preparedRunId: Schema.NullOr(Schema.String),
      expected: Schema.Array(RecorderStep),
      encodedBase64: Schema.NonEmptyString,
    }),
  ),
});

/** The vector that `WatchRecorderVectorTests.swift` writes with the Swift recorder and encoder. */
const readRecorderVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "..", "contract", "vectors", "watch-recorder-steps.json"),
  );
  return yield* Schema.decodeEffect(Schema.fromJsonString(RecorderVector))(text);
});

const InTargetVector = Schema.Struct({
  cases: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      expected: Schema.Struct({
        durationSec: Schema.Int,
        steps: Schema.Array(
          Schema.Struct({
            kind: StepKind,
            actualDurationSec: Schema.Int,
            inTargetPct: Schema.NullOr(Schema.Finite),
          }),
        ),
      }),
      encodedBase64: Schema.NonEmptyString,
    }),
  ),
});

/** The vector that `RunInTargetVectorTests.swift` records with the Swift recorder. */
const readInTargetVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "..", "contract", "vectors", "run-in-target.json"),
  );
  return yield* Schema.decodeEffect(Schema.fromJsonString(InTargetVector))(text);
});

const base64ToBytes = (encoded: string): Uint8Array => {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = Option.getOrElse(Str.charCodeAt(i)(binary), () => 0);
  }
  return out;
};

describe("versioned watch recording codec (ADR 0006)", () => {
  it.effect("decodes the shared contract vector identically and matches its SHA-256", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      const bytes = base64ToBytes(vector.encodedBase64);

      const decoded = yield* decodeRecording(bytes);
      expect(decoded.header).toEqual(vector.header);
      expect(decoded.samples).toEqual(vector.samples);

      const reencoded = yield* encodeRecording(decoded);
      expect(reencoded.sha256).toBe(vector.sha256);

      const compressed = yield* encodeRecording(decoded, { compress: true });
      const decodedCompressed = yield* decodeRecording(compressed.bytes);
      expect(decodedCompressed.header).toEqual(vector.header);
      expect(decodedCompressed.samples).toEqual(vector.samples);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("summarizes power curve, signature, and planned-vs-actual step results", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      const decoded = yield* decodeRecording(base64ToBytes(vector.encodedBase64));
      const summary = summarizeWatchRecording(decoded);

      expect(summary.runId).toBe(vector.header.runId);
      expect(summary.durationSec).toBe(10);
      expect(summary.distanceM).toBeCloseTo(31.9, 1);
      expect(summary.signature64.paceSecPerKm).toHaveLength(64);
      expect(summary.signature64.heartRateBpm).toHaveLength(64);
      expect(summary.bestPowers.length).toBeGreaterThan(0);

      expect(summary.stepResults).toMatchObject([
        {
          name: "Warm-up",
          actualDurationSec: 4,
          plannedDurationSec: 4,
          plannedMinPowerW: 190,
          plannedMaxPowerW: 220,
          inTargetPct: 100,
        },
        {
          name: "Rep 1",
          averagePowerW: 312.5,
          inTargetPct: 100,
        },
        {
          name: "Cool-down",
          inTargetPct: null,
        },
      ]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("decodes Swift recorder bytes and gives the same step numbers as the watch", () =>
    Effect.gen(function* () {
      const vector = yield* readRecorderVector;
      expect(vector.cases).toHaveLength(3);
      for (const testCase of vector.cases) {
        const decoded = yield* decodeRecording(base64ToBytes(testCase.encodedBase64));
        expect(decoded.header.runId).toBe(vector.runId);
        expect(decoded.header.preparedRunId).toBe(testCase.preparedRunId);
        const steps = Arr.map(summarizeWatchRecording(decoded).stepResults, (step) => ({
          stepIndex: step.stepIndex,
          startedAtSec: step.startedAtSec,
          endedAtSec: step.endedAtSec,
          actualAvgPowerW: step.averagePowerW,
          actualAvgHrBpm: step.averageHeartRateBpm,
          actualDistanceM: step.actualDistanceM,
        }));
        expect(steps, testCase.name).toStrictEqual(testCase.expected);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("gives the time and the share in target that the watch shows", () =>
    Effect.gen(function* () {
      const vector = yield* readInTargetVector;
      expect(vector.cases.length).toBeGreaterThan(0);
      for (const testCase of vector.cases) {
        const decoded = yield* decodeRecording(base64ToBytes(testCase.encodedBase64));
        const summary = summarizeWatchRecording(decoded);
        expect(summary.durationSec, testCase.name).toBe(testCase.expected.durationSec);
        expect(
          Arr.map(summary.stepResults, ({ kind, actualDurationSec, inTargetPct }) => ({
            kind,
            actualDurationSec,
            inTargetPct,
          })),
          testCase.name,
        ).toStrictEqual(testCase.expected.steps);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects invalid magic, unsupported version, and truncated buffers", () =>
    Effect.gen(function* () {
      const badMagic = yield* Effect.result(
        decodeRecording(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 0])),
      );
      expect(badMagic).toMatchObject({ _tag: "Failure" });
      expect(badMagic).not.toHaveProperty("failure.refusal");

      const badVersion = yield* Effect.result(
        decodeRecording(new Uint8Array([0x4c, 0x56, 0x52, 0x52, 2, 0, 0, 0, 0, 0])),
      );
      expect(badVersion).toMatchObject({ _tag: "Failure", failure: { refusal: "version" } });

      const truncated = yield* Effect.result(decodeRecording(new Uint8Array([0x4c, 0x56])));
      expect(truncated._tag).toBe("Failure");
    }),
  );

  it.effect(
    "rejects huge sampleCount, invalid UTF-8 header, and deflate bombs as typed failures",
    () =>
      Effect.gen(function* () {
        // 1. Invalid UTF-8 in header -> typed Failure, never a defect
        const badUtf8 = new Uint8Array([0x4c, 0x56, 0x52, 0x52, 1, 0, 2, 0, 0, 0, 0xff, 0xfe]);
        const utf8Result = yield* Effect.result(decodeRecording(badUtf8));
        expect(utf8Result._tag).toBe("Failure");

        // 2. Tiny LVRR with sampleCount = 10_000_000 and columnCount = 0
        const headerBytes = new TextEncoder().encode(
          '{"version":1,"runId":"run-dos","preparedRunId":null,"powerSource":"pod","device":"Watch","startedAt":1797408000000,"sampleRateHz":1,"columns":["elapsedSec"],"stepEvents":[]}',
        );
        const lvrcHeader = new Uint8Array([
          0x4c, 0x56, 0x52, 0x43, 1, 1, 0x80, 0x96, 0x98, 0x00, 0,
        ]);
        const oomPacket = new Uint8Array(10 + headerBytes.byteLength + lvrcHeader.byteLength);
        oomPacket.set([0x4c, 0x56, 0x52, 0x52, 1, 0], 0);
        new DataView(oomPacket.buffer).setUint32(6, headerBytes.byteLength, true);
        oomPacket.set(headerBytes, 10);
        oomPacket.set(lvrcHeader, 10 + headerBytes.byteLength);
        const oomResult = yield* Effect.result(decodeRecording(oomPacket));
        expect(oomResult).toMatchObject({ _tag: "Failure", failure: { refusal: "size" } });

        // 3. Deflate decompression bomb (> 16 MiB of zeros)
        const zeros = new Uint8Array(18 * 1024 * 1024);
        const compressedStream = new Blob([zeros])
          .stream()
          .pipeThrough(new CompressionStream("deflate"));
        const compressed = new Uint8Array(
          yield* Effect.promise(() => new Response(compressedStream).arrayBuffer()),
        );
        const bombPacket = new Uint8Array(10 + headerBytes.byteLength + compressed.byteLength);
        bombPacket.set([0x4c, 0x56, 0x52, 0x52, 1, 1], 0);
        new DataView(bombPacket.buffer).setUint32(6, headerBytes.byteLength, true);
        bombPacket.set(headerBytes, 10);
        bombPacket.set(compressed, 10 + headerBytes.byteLength);
        const bombResult = yield* Effect.result(decodeRecording(bombPacket));
        expect(bombResult).toMatchObject({ _tag: "Failure", failure: { refusal: "size" } });
      }),
  );

  it.effect("refuses more step events than a run can have", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      const withEvents = (count: number) =>
        encodeRecording({
          header: {
            ...vector.header,
            stepEvents: Arr.makeBy(count, (stepIndex) => ({
              stepIndex,
              name: `Lap ${stepIndex + 1}`,
              kind: "work" as const,
              isLap: true,
              startedAtSec: 0,
              endedAtSec: MAX_SAMPLE_COUNT,
              target: { type: "none" as const },
            })),
          },
          samples: vector.samples,
        });
      const most = yield* withEvents(MAX_STEP_EVENTS);
      const { header } = yield* decodeRecording(most.bytes);
      expect(header.stepEvents).toHaveLength(MAX_STEP_EVENTS);
      const over = yield* withEvents(MAX_STEP_EVENTS + 1);
      const refused = yield* Effect.result(decodeRecording(over.bytes));
      expect(refused).toMatchObject({
        _tag: "Failure",
        failure: { message: "The recording has more than 2000 step events." },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

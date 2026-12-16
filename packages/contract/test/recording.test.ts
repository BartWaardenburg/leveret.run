import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  RecordingHeader,
  UploadRecordingReceipt,
  UploadRecordingRequest,
} from "../src/Recording.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeHeader = Schema.decodeUnknownEffect(RecordingHeader);
const encodeHeader = Schema.encodeUnknownEffect(RecordingHeader);
const decodeHeaderExit = Schema.decodeUnknownExit(RecordingHeader);
const decodeUploadReqExit = Schema.decodeUnknownExit(UploadRecordingRequest);
const decodeUploadReceiptExit = Schema.decodeUnknownExit(UploadRecordingReceipt);

const VectorEnvelope = Schema.Struct({
  header: Schema.Unknown,
  samples: Schema.Unknown,
  encodedBase64: Schema.NonEmptyString,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
});

const readVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "vectors", "watch-recording.json"),
  );
  const raw = yield* decodeJson(text);
  return yield* Schema.decodeUnknownEffect(VectorEnvelope)(raw);
});

describe("the watch recording vector", () => {
  it.effect("decodes the shared recording header and round-trips cleanly", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      const decoded = yield* decodeHeader(vector.header);
      expect(decoded.version).toBe(1);
      expect(decoded.powerSource).toBe("pod");
      expect(decoded.stepEvents).toHaveLength(3);
      expect(yield* encodeHeader(decoded)).toEqual(vector.header);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("watch recording contract schemas", () => {
  const validHash = Str.repeat(64)("a");

  it("rejects unknown recording header versions and invalid power sources", () => {
    const base = {
      version: 1,
      runId: "run-1",
      preparedRunId: null,
      powerSource: "pod",
      device: "Apple Watch",
      startedAt: 1797408000000,
      sampleRateHz: 1,
      columns: ["elapsedSec", "powerW"],
      stepEvents: [],
    };
    expect(decodeHeaderExit(base)._tag).toBe("Success");
    expect(decodeHeaderExit({ ...base, version: 2 })._tag).toBe("Failure");
    expect(decodeHeaderExit({ ...base, powerSource: "footpod" })._tag).toBe("Failure");
  });

  it("validates SHA-256 hex format on upload request and receipt", () => {
    expect(decodeUploadReqExit({ sha256: validHash, recordingBase64: "TFZSUg==" })._tag).toBe(
      "Success",
    );
    expect(decodeUploadReqExit({ sha256: "not-a-hash", recordingBase64: "TFZSUg==" })._tag).toBe(
      "Failure",
    );
    expect(
      decodeUploadReceiptExit({
        version: 1,
        runId: "run-1",
        sha256: validHash,
        deduplicated: false,
      })._tag,
    ).toBe("Success");
  });
});

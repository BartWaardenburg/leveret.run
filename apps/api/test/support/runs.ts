/** Synthetic runs for store and route tests. */
import type {
  PowerSource,
  RecordingHeader,
  UploadRecordingRequest,
} from "@leveret/contract/Recording";
import { encodeRecording } from "@leveret/ingest/RecordingCodec";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { RecordRunInput } from "../../src/userStore/schema.ts";

/** A 30 minute run at 270 W whose power curve gives a critical power of 270 W. */
export const runInput = (
  id: string,
  startedAt: string,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput => ({
  id,
  sourceId: `test:${id}`,
  filename: `${id}.fit`,
  startedAt: Date.parse(startedAt),
  durationSec: 1800,
  distanceM: 6000,
  averagePowerW: 270,
  maxPowerW: 320,
  averageHeartRateBpm: 152,
  maxHeartRateBpm: 171,
  averageSpeedMps: 3.33,
  averageCadenceSpm: 176,
  elevationGainM: 10,
  strydCpWatts: null,
  signature64: { paceSecPerKm: [300], heartRateBpm: [152] },
  bestPowers: [
    { durationSec: 120, watts: 270 + 15_000 / 120 },
    { durationSec: 300, watts: 270 + 15_000 / 300 },
    { durationSec: 600, watts: 270 + 15_000 / 600 },
    { durationSec: 900, watts: 270 + 15_000 / 900 },
  ],
  bestEfforts: [
    {
      distanceM: 1000,
      runId: id,
      elapsedSeconds: 280,
      date: "2000-01-01",
      avgPower: 270,
      avgHr: 152,
    },
  ],
  powerW: Array.from({ length: 1800 }, () => 270),
  sampleObjectKey: `user-1/runs/${id}/samples.bin`,
  sampleSha256: `samples-${id}`,
  originalObjectKey: `user-1/runs/${id}/original.fit`,
  originalSha256: `original-${id}`,
  ...overrides,
});

/** The upload of a watch recording of 60 seconds at `powerW`. */
export const recordingUpload = (
  runId: string,
  preparedRunId: string,
  startedAt: number,
  powerW = 250,
  stepEvents: RecordingHeader["stepEvents"] = [],
  powerSource: PowerSource = "pod",
): Effect.Effect<UploadRecordingRequest> =>
  Effect.gen(function* () {
    const seconds = Arr.range(0, 59);
    const constant = (value: number): ReadonlyArray<number> => Arr.map(seconds, () => value);
    const encoded = yield* Effect.orDie(
      encodeRecording({
        header: {
          version: 1,
          runId,
          preparedRunId,
          powerSource,
          device: "Watch",
          startedAt,
          sampleRateHz: 1,
          columns: ["elapsedSec", "powerW", "heartRateBpm", "speedMps", "distanceM"],
          stepEvents,
        },
        samples: {
          elapsedSec: seconds,
          powerW: constant(powerW),
          heartRateBpm: constant(150),
          speedMps: constant(3),
          cadenceSpm: constant(176),
          altitudeM: constant(10),
          distanceM: Arr.map(seconds, (second) => second * 3),
          lat: constant(52.3),
          lon: constant(4.9),
        },
      }),
    );
    return {
      sha256: encoded.sha256,
      recordingBase64: Buffer.from(encoded.bytes).toString("base64"),
    };
  });

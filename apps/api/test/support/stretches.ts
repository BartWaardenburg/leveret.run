/** Made runs with GPS in a store and an object store, and the search for their attempts. */
import type { UploadRecordingRequest } from "@leveret/contract/Recording";
import { encodeSampleColumns, type RunSampleColumns } from "@leveret/ingest/ColumnCodec";
import { encodeRecording } from "@leveret/ingest/RecordingCodec";
import { cumulativeDistancesM } from "@leveret/models/Route";
import { stretchTrack, trackBox } from "@leveret/models/Stretch";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  circle,
  type MadeRun,
  type MadeTrack,
  madeTrack,
  pathLengthM,
} from "../../../../packages/models/test/support/madeTracks.ts";
import type { RecordRunInput, UserStoreSql } from "../../src/userStore/schema.ts";
import { recordRun } from "../../src/userStore/store.ts";
import { matchNextRuns } from "../../src/userStore/stretchMatching.ts";
import { nextSearchMs } from "../../src/userStore/stretchQueue.ts";
import { runInput } from "./runs.ts";

/** A loop of 1 km. The run starts and ends 100 m past the same place. */
const LOOP_M = 1000;
const RADIUS_M = LOOP_M / (2 * Math.PI);
export const LOOP = circle(RADIUS_M, 1.2);
export const LOOP_REVERSED = Arr.reverse(LOOP);
/** A loop far from the other one. */
export const FAR_LOOP = circle(RADIUS_M, 1.2, [50_000, 0]);

/** The length of the made polygon, which is a little shorter than its circle. */
export const LAP_M = pathLengthM(circle(RADIUS_M));

/** A made run with the altitude of each distance. Without it, the samples have no altitude. */
interface StoredMadeRun extends MadeRun {
  readonly altitudeAt?: (distanceM: number) => number;
}

const columnsOf = (track: MadeTrack, altitudeAt: StoredMadeRun["altitudeAt"]): RunSampleColumns => {
  const { elapsedSec, heartRateBpm, lat, lon, powerW } = track;
  const empty = Arr.map(elapsedSec, () => null);
  const points = Arr.zipWith(lat, lon, (y, x) => ({ lat: y ?? 0, lon: x ?? 0 }));
  const distanceM = cumulativeDistancesM(points);
  return {
    elapsedSec,
    powerW,
    heartRateBpm,
    lat,
    lon,
    speedMps: empty,
    cadenceSpm: empty,
    altitudeM: altitudeAt === undefined ? empty : Arr.map(distanceM, (along) => altitudeAt(along)),
    distanceM,
  };
};

interface StoredTrack {
  readonly track: MadeTrack;
  readonly input: RecordRunInput;
}

/** Writes the samples of a made run to the object store, and gives the input of its record. */
export const prepareRun = (
  objects: Map<string, Uint8Array>,
  id: string,
  startedAt: string,
  made: StoredMadeRun,
  overrides: Partial<RecordRunInput> = {},
): Effect.Effect<StoredTrack> =>
  Effect.gen(function* () {
    const track = madeTrack(made);
    const columns = columnsOf(track, made.altitudeAt);
    const input = runInput(id, startedAt, {
      durationSec: Math.floor(track.elapsedSec.at(-1) ?? 0),
      box: trackBox(stretchTrack(columns)),
      ...overrides,
    });
    const { bytes } = yield* Effect.orDie(encodeSampleColumns(columns));
    objects.set(input.sampleObjectKey, bytes);
    return { track, input };
  });

export const addRun = (
  sql: UserStoreSql,
  objects: Map<string, Uint8Array>,
  id: string,
  startedAt: string,
  made: StoredMadeRun,
  overrides: Partial<RecordRunInput> = {},
): Effect.Effect<MadeTrack> =>
  Effect.gen(function* () {
    const { input, track } = yield* prepareRun(objects, id, startedAt, made, overrides);
    yield* Effect.orDie(recordRun(sql, input));
    return track;
  });

/** Runs the search as the alarm does, until no run waits for a first try. */
export const searchAll = (
  sql: UserStoreSql,
  objects: ReadonlyMap<string, Uint8Array>,
  onRead: (key: string) => Effect.Effect<unknown> = () => Effect.void,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    let batches = 0;
    while ((yield* nextSearchMs(sql)) === 0) {
      batches += 1;
      yield* matchNextRuns(sql, (key) =>
        Effect.as(
          Effect.suspend(() => onRead(key)),
          objects.get(key) ?? null,
        ),
      );
    }
    return batches;
  }).pipe(Effect.orDie);

/** The upload of a watch recording with the samples of a made run. */
export const trackUpload = (
  runId: string,
  startedAt: number,
  track: MadeTrack,
): Effect.Effect<UploadRecordingRequest> =>
  Effect.gen(function* () {
    const encoded = yield* Effect.orDie(
      encodeRecording({
        header: {
          version: 1,
          runId,
          preparedRunId: null,
          powerSource: "pod",
          device: "Watch",
          startedAt,
          sampleRateHz: 1,
          columns: ["elapsedSec", "powerW", "heartRateBpm", "distanceM", "lat", "lon"],
          stepEvents: [],
        },
        samples: columnsOf(track, undefined),
      }),
    );
    return {
      sha256: encoded.sha256,
      recordingBase64: Buffer.from(encoded.bytes).toString("base64"),
    };
  });

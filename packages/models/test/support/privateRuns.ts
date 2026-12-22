/**
 * The runs of a private export as the input of the back-test.
 *
 * The folder holds `stryd-runs.json`, `stryd-streams.json` and
 * `stryd-workouts.json`. The repository documents only these names, so the
 * form is the one that this file states, with the field names of the
 * contract. An error names the file and the place, and never a value.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { extractRunBestEfforts } from "../../src/bestEfforts.ts";
import { computePowerCurve } from "../../src/PowerCurve.ts";
import type { HistoryRun } from "../../src/PredictionHistory.ts";

const NullableNumber = Schema.NullOr(Schema.Finite);

/** `stryd-runs.json`: one entry for each run. */
const PrivateRuns = Schema.Array(
  Schema.Struct({
    id: Schema.NonEmptyString,
    localDate: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
    startedAt: Schema.Finite,
    durationSec: Schema.Finite,
    distanceM: Schema.Finite,
    averagePowerW: NullableNumber,
    averageSpeedMps: NullableNumber,
    strydCpWatts: Schema.optionalKey(NullableNumber),
  }),
);

/** `stryd-streams.json`: the 1 Hz samples by run identifier. */
const PrivateStreams = Schema.Record(
  Schema.String,
  Schema.Struct({
    elapsedSec: Schema.Array(Schema.Finite),
    powerW: Schema.Array(NullableNumber),
    distanceM: Schema.Array(NullableNumber),
  }),
);

/** `stryd-workouts.json`: the runs that were a race. */
const PrivateWorkouts = Schema.Array(
  Schema.Struct({ runId: Schema.NonEmptyString, isRace: Schema.optionalKey(Schema.Boolean) }),
);

/** A file that is absent or has another form. */
export class PrivateRunsError extends Schema.TaggedError<PrivateRunsError>()(
  "@leveret/models/test/PrivateRunsError",
  { file: Schema.String, problem: Schema.String },
) {}

/** The place after "at" in a decode error, for example `["0"]["distanceM"]`. */
const PLACE = /(?<=\bat )(?:\["[^"]+"\]|\[\d+\])+/gu;

/** The places of a decode error without the values. */
const placesOf = (error: unknown): string =>
  Arr.join(
    Arr.dedupe(Arr.map(Arr.fromIterable(Str.matchAll(PLACE)(String(error))), (match) => match[0])),
    ", ",
  );

const readJson = <S extends Schema.Top>(folder: string, file: string, schema: S) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const text = yield* fs
      .readFileString(path.join(folder, file))
      .pipe(Effect.mapError(() => new PrivateRunsError({ file, problem: "cannot read the file" })));
    const json = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
      Effect.mapError(() => new PrivateRunsError({ file, problem: "the file is not JSON" })),
    );
    return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
      Effect.mapError(
        (error) =>
          new PrivateRunsError({
            file,
            problem: `another form at ${placesOf(error) || "the top"}`,
          }),
      ),
    );
  });

/** Reads the three files of `folder` as runs, with the marked races. */
export const readPrivateRuns = Effect.fnUntraced(function* (folder: string) {
  const { runs, streams, workouts } = yield* Effect.all({
    runs: readJson(folder, "stryd-runs.json", PrivateRuns),
    streams: readJson(folder, "stryd-streams.json", PrivateStreams),
    workouts: readJson(folder, "stryd-workouts.json", PrivateWorkouts),
  });
  const raceIds = new Set(
    Arr.map(
      Arr.filter(workouts, (workout) => workout.isRace === true),
      (workout) => workout.runId,
    ),
  );
  return Arr.map(runs, (run): HistoryRun => {
    const stream = streams[run.id];
    return {
      id: run.id,
      date: run.localDate,
      startedAtMs: run.startedAt,
      durationSec: run.durationSec,
      distanceM: run.distanceM,
      averagePowerW: run.averagePowerW,
      averageSpeedMps: run.averageSpeedMps,
      isRace: raceIds.has(run.id),
      powerCurve: stream === undefined ? [] : computePowerCurve(stream.powerW).points,
      efforts:
        stream === undefined
          ? []
          : Arr.map(
              extractRunBestEfforts({
                runId: run.id,
                date: run.localDate,
                elapsedSec: stream.elapsedSec,
                distanceM: stream.distanceM,
                powerW: stream.powerW,
                heartRateBpm: [],
              }),
              (effort) => ({ distanceM: effort.distanceM, seconds: effort.elapsedSeconds }),
            ),
    };
  });
});

/**
 * The runs of a private Stryd export as the input of the back-test.
 *
 * The folder holds `stryd-runs.json` and `stryd-streams.json`. A run has no
 * identifier: `started_at` is its key in both files. A run with `type` equal
 * to `"race"` is a race. An error names the file and the place, and never a
 * value.
 *
 * The streams have one sample for each 9 seconds or so, and up to 30 seconds
 * between two samples. The reader puts them on a grid of 1 second with
 * straight lines, so the best efforts of less than a few minutes are less
 * exact than those of a 1 Hz file.
 */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { extractRunBestEfforts } from "../../src/bestEfforts.ts";
import { computePowerCurve } from "../../src/PowerCurve.ts";
import type { HistoryRun } from "../../src/PredictionHistory.ts";

const NullableNumber = Schema.NullOr(Schema.Finite);

const NullableText = Schema.NullOr(Schema.String);

/** `stryd-runs.json`: one entry for each run. The file has more fields. */
const PrivateRun = Schema.Struct({
  type: NullableText,
  started_at: NullableText,
  time_zone: NullableText,
  distance_m: NullableNumber,
  moving_s: NullableNumber,
  avg_power_w: NullableNumber,
  critical_power_w_at_time: NullableNumber,
});

const PrivateStream = Schema.Struct({
  time_s: Schema.Array(NullableNumber),
  distance_m: Schema.Array(NullableNumber),
  power_w: Schema.Array(NullableNumber),
});

type PrivateStream = typeof PrivateStream.Type;

/** `stryd-streams.json`: the samples of each run by `started_at`. */
const PrivateStreams = Schema.Record(Schema.String, PrivateStream);

/** The longest time between two samples that a straight line fills, in seconds. */
const MAX_SAMPLE_STEP_SECONDS = 30;

/** A file that is absent or has another form. */
export class PrivateRunsError extends Schema.TaggedError<PrivateRunsError>()(
  "@leveret/models/test/PrivateRunsError",
  { file: Schema.String, problem: Schema.String },
) {}

/** The place after "at" in a decode error, for example `["0"]["distanceM"]`. */
const PLACE = /(?<=\bat )(?:\["[^"]+"\]|\[\d+\])+/gu;

/** A key that is not a field name. The key of a stream is the start of a run, so it is a value. */
const VALUE_KEY = /\["[^"]*[^a-z_"][^"]*"\]/gu;

/** The places of a decode error without the values. */
const placesOf = (error: unknown): string =>
  Arr.join(
    Arr.dedupe(
      Arr.map(Arr.fromIterable(Str.matchAll(PLACE)(String(error))), (match) =>
        Str.replace(VALUE_KEY, '["..."]')(match[0]),
      ),
    ),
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

/** A value at a time in seconds. */
type Sample = readonly [time: number, value: number];

/** The samples with a time and a value, in the order of their times. */
const usableSamples = (
  times: ReadonlyArray<number | null>,
  values: ReadonlyArray<number | null>,
): ReadonlyArray<Sample> => {
  const samples: Array<Sample> = [];
  for (const [index, time] of times.entries()) {
    const value = values[index] ?? null;
    if (time !== null && value !== null && time > (samples.at(-1)?.[0] ?? -Infinity)) {
      samples.push([time, value]);
    }
  }
  return samples;
};

/** The value at `second` on the line between two samples, or `null` in a gap. */
const valueBetween = ([from, low]: Sample, [to, high]: Sample, second: number): number | null => {
  if (second === from || second === to) {
    return second === from ? low : high;
  }
  return to - from > MAX_SAMPLE_STEP_SECONDS
    ? null
    : low + ((second - from) / (to - from)) * (high - low);
};

/**
 * The values of a channel for each second from 0 to `lastSecond`, on straight
 * lines between its samples. A second in a longer gap has no value.
 */
export const resampleToSeconds = (
  times: ReadonlyArray<number | null>,
  values: ReadonlyArray<number | null>,
  lastSecond: number,
): ReadonlyArray<number | null> => {
  const samples = usableSamples(times, values);
  let index = 0;
  return Arr.makeBy(lastSecond + 1, (second) => {
    while ((samples[index + 1]?.[0] ?? Infinity) <= second) {
      index += 1;
    }
    const from = samples[index];
    if (from === undefined || second < from[0]) {
      return null;
    }
    return valueBetween(from, samples[index + 1] ?? [Infinity, 0], second);
  });
};

const bestsOf = (
  stream: PrivateStream | undefined,
  run: { readonly id: string; readonly date: string },
): Pick<HistoryRun, "powerCurve" | "efforts"> => {
  const [firstTime = 0] = Arr.filter(stream?.time_s ?? [], (time) => time !== null);
  const times = Arr.map(stream?.time_s ?? [], (time) => (time === null ? null : time - firstTime));
  const lastSecond = Math.floor(Math.max(0, ...Arr.map(times, (time) => time ?? 0)));
  if (stream === undefined || lastSecond === 0) {
    return { powerCurve: [], efforts: [] };
  }
  const powerW = resampleToSeconds(times, stream.power_w, lastSecond);
  const efforts = extractRunBestEfforts({
    runId: run.id,
    date: run.date,
    elapsedSec: Arr.range(0, lastSecond),
    distanceM: resampleToSeconds(times, stream.distance_m, lastSecond),
    powerW,
    heartRateBpm: [],
  });
  return {
    powerCurve: computePowerCurve(powerW).points,
    efforts: Arr.map(efforts, (effort) => ({
      distanceM: effort.distanceM,
      seconds: effort.elapsedSeconds,
    })),
  };
};

/** A run of the export with the critical power that Stryd gave at its time. */
export interface PrivateHistoryRun extends HistoryRun {
  readonly strydCpWatts: number | null;
}

/** The local start of a run, or nothing without a start and a time zone that exist. */
const localStart = (run: typeof PrivateRun.Type): Option.Option<DateTime.Zoned> =>
  run.started_at === null || run.time_zone === null
    ? Option.none()
    : DateTime.makeZoned(run.started_at, { timeZone: run.time_zone });

/** The run for the back-test, or nothing without a start, a distance or a duration. */
const toHistoryRun = (
  run: typeof PrivateRun.Type,
  streams: typeof PrivateStreams.Type,
): Option.Option<PrivateHistoryRun> =>
  Option.flatMap(localStart(run), (start) => {
    const { distance_m: distanceM, moving_s: durationSec, started_at: id } = run;
    if (id === null || distanceM === null || durationSec === null || !(durationSec > 0)) {
      return Option.none();
    }
    const date = DateTime.formatIsoDate(start);
    return Option.some({
      id,
      date,
      startedAtMs: DateTime.toEpochMillis(start),
      durationSec,
      distanceM,
      averagePowerW: run.avg_power_w,
      averageSpeedMps: distanceM / durationSec,
      isRace: run.type === "race",
      strydCpWatts: run.critical_power_w_at_time,
      ...bestsOf(streams[id], { id, date }),
    });
  });

/** Reads the two files of `folder`. A run without the values that the back-test needs is not in `runs`. */
export const readPrivateRuns = Effect.fnUntraced(function* (folder: string) {
  const { entries, streams } = yield* Effect.all({
    entries: readJson(folder, "stryd-runs.json", Schema.Array(PrivateRun)),
    streams: readJson(folder, "stryd-streams.json", PrivateStreams),
  });
  const runs = Arr.getSomes(Arr.map(entries, (entry) => toHistoryRun(entry, streams)));
  return { runs, leftOut: entries.length - runs.length };
});

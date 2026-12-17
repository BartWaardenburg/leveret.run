/**
 * The numbers of a selected time range of a run: the samples in the range,
 * the time, distance, pace, power, heart rate and cadence over them, the
 * elevation gain and the grade, and the Personal Stretch that the range
 * makes. Every value that the samples do not give is `null`.
 */
import type { RunDetailDocument } from "@leveret/contract/Runs";
import type { CreateStretchRequest } from "@leveret/contract/Stretches";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { finite } from "./format.ts";
import { elevationGainM } from "./gpx.ts";
import { isoDate } from "./runStats.ts";

/** A time range of a run, in whole seconds from the start. */
export interface TimeRange {
  readonly startSec: number;
  readonly endSec: number;
}

/** The shortest range that the inspector keeps, in seconds. */
export const MIN_RANGE_SEC = 1;

/**
 * A range inside `[0, totalSec]` with the start before the end, rounded to
 * whole seconds. `null` for a range shorter than `MIN_RANGE_SEC` or a run
 * without time.
 */
export const clampRange = (
  startSec: number,
  endSec: number,
  totalSec: number,
): TimeRange | null => {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || !(totalSec > 0)) {
    return null;
  }
  const low = Math.round(Math.max(0, Math.min(startSec, endSec, totalSec)));
  const high = Math.round(Math.min(totalSec, Math.max(startSec, endSec, 0)));
  return high - low < MIN_RANGE_SEC ? null : { startSec: low, endSec: high };
};

/** The first and the last sample index inside a range, or `null` without a sample in it. */
export const sampleIndexes = (
  elapsedSec: ReadonlyArray<number>,
  range: TimeRange,
): { readonly from: number; readonly to: number } | null => {
  const from = Arr.findFirstIndex(elapsedSec, (second) => second >= range.startSec);
  const to = Arr.findLastIndex(elapsedSec, (second) => second <= range.endSec);
  return Option.match(Option.all([from, to]), {
    onNone: () => null,
    onSome: ([first, last]) => (first <= last ? { from: first, to: last } : null),
  });
};

/** The numbers of a selected range. */
export interface RangeSummary {
  readonly range: TimeRange;
  readonly from: number;
  readonly to: number;
  readonly durationSec: number;
  readonly distanceM: number | null;
  readonly paceSecPerKm: number | null;
  readonly averagePowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly averageCadenceSpm: number | null;
  readonly elevationGainM: number | null;
  readonly avgGradePct: number | null;
}

/** The mean of the finite values from index `from` to `to`, or `null` without one. */
const meanOf = (values: ReadonlyArray<number | null>, from: number, to: number): number | null => {
  let total = 0;
  let count = 0;
  for (let index = from; index <= to; index += 1) {
    const value = finite(values[index]);
    if (value !== null) {
      total += value;
      count += 1;
    }
  }
  return count === 0 ? null : total / count;
};

/** The first finite value from `from` up to `to`, searching in the direction of `step`. */
const edgeValue = (
  values: ReadonlyArray<number | null>,
  start: number,
  stop: number,
  step: 1 | -1,
): number | null => {
  for (let index = start; step === 1 ? index <= stop : index >= stop; index += step) {
    const value = finite(values[index]);
    if (value !== null) {
      return value;
    }
  }
  return null;
};

/** The change of a cumulative column over the samples, or `null` without two values. */
const spanOf = (values: ReadonlyArray<number | null>, from: number, to: number): number | null => {
  const first = edgeValue(values, from, to, 1);
  const last = edgeValue(values, to, from, -1);
  return first === null || last === null ? null : Math.max(0, last - first);
};

/**
 * The numbers of the samples in a range: the time of the range, the
 * distance between its first and last distance samples, the pace over that
 * distance, the mean power, heart rate and cadence, the climb, and the net
 * grade. `null` for a range without a sample.
 */
export const rangeSummary = (detail: RunDetailDocument, range: TimeRange): RangeSummary | null => {
  const columns = detail.columns;
  const indexes = sampleIndexes(columns.elapsedSec, range);
  if (indexes === null) {
    return null;
  }
  const { from, to } = indexes;
  const durationSec = range.endSec - range.startSec;
  const distanceM = spanOf(columns.distanceM, from, to);
  const altitudes = Arr.filter(
    Arr.map(columns.altitudeM.slice(from, to + 1), finite),
    (value): value is number => value !== null,
  );
  const firstAltitude = edgeValue(columns.altitudeM, from, to, 1);
  const lastAltitude = edgeValue(columns.altitudeM, to, from, -1);
  return {
    range,
    from,
    to,
    durationSec,
    distanceM,
    paceSecPerKm: distanceM !== null && distanceM > 0 ? durationSec / (distanceM / 1000) : null,
    averagePowerW: meanOf(columns.powerW, from, to),
    averageHeartRateBpm: meanOf(columns.heartRateBpm, from, to),
    averageCadenceSpm: meanOf(columns.cadenceSpm, from, to),
    elevationGainM:
      altitudes.length < 2
        ? null
        : elevationGainM(Arr.map(altitudes, (ele) => ({ lat: 0, lon: 0, ele }))),
    avgGradePct:
      firstAltitude === null || lastAltitude === null || distanceM === null || distanceM <= 0
        ? null
        : ((lastAltitude - firstAltitude) / distanceM) * 100,
  };
};

/** The text fields of the Save as Stretch sheet. */
interface StretchDraft {
  readonly name: string;
  readonly distanceM: string;
  readonly elevationGainM: string;
}

/** The draft of a new stretch from a range: no name, and the distance and gain of the range. */
export const stretchDraft = (
  summary: Pick<RangeSummary, "distanceM" | "elevationGainM">,
): StretchDraft => ({
  name: "",
  distanceM: summary.distanceM === null ? "" : String(Math.round(summary.distanceM)),
  elevationGainM:
    summary.elevationGainM === null ? "0" : String(Math.round(summary.elevationGainM)),
});

/** A number that the runner typed, or `null` for empty or invalid text. */
const typed = (text: string): number | null => {
  const trimmed = Str.trim(text);
  const value = Number(trimmed);
  return trimmed === "" || !Number.isFinite(value) ? null : value;
};

/** A value rounded to one decimal. */
const tenths = (value: number): number => Math.round(value * 10) / 10;

/**
 * The `POST /stretches` request of a draft, with the range as the first
 * attempt of the run, or the reason that the draft is not complete.
 */
export const stretchFromRange = (
  draft: StretchDraft,
  summary: Pick<
    RangeSummary,
    "durationSec" | "averagePowerW" | "averageHeartRateBpm" | "avgGradePct"
  >,
  run: { readonly id: string; readonly startedAt: number },
):
  | { readonly ok: true; readonly request: CreateStretchRequest }
  | { readonly ok: false; readonly reason: string } => {
  const name = Str.trim(draft.name);
  if (name === "") {
    return { ok: false, reason: "Enter a name." };
  }
  const distanceM = typed(draft.distanceM);
  if (distanceM === null || distanceM <= 0) {
    return { ok: false, reason: "Distance must be a positive number of metres." };
  }
  const gain = typed(draft.elevationGainM) ?? 0;
  if (gain < 0) {
    return { ok: false, reason: "Gain cannot be negative." };
  }
  const date = isoDate(run.startedAt);
  const power = summary.averagePowerW;
  const heartRate = summary.averageHeartRateBpm;
  return {
    ok: true,
    request: {
      name,
      distanceM: Math.round(distanceM),
      elevationGainM: Math.round(gain),
      avgGradePct: summary.avgGradePct === null ? 0 : tenths(summary.avgGradePct),
      ...(date === null || summary.durationSec <= 0
        ? {}
        : {
            attempts: [
              {
                runId: run.id,
                date,
                elapsedSeconds: summary.durationSec,
                averagePowerW: power === null ? null : Math.round(power),
                averageHeartRateBpm: heartRate === null ? null : Math.round(heartRate),
              },
            ],
          }),
    },
  };
};

/**
 * The numbers of a selected time range of a run: the samples in the range,
 * the time, distance, pace, power, heart rate and cadence over them, the
 * elevation gain and the grade, and the Personal Stretch that the range
 * makes. Every value that the samples do not give is `null`.
 */
import type { RunDetailDocument } from "@leveret/contract/Runs";
import type { CreateStretchRequest } from "@leveret/contract/Stretches";
import { elevationGainM } from "@leveret/models/Route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { finite } from "./format.ts";
import { typedNumber } from "./format.ts";
import { isoDate } from "./days.ts";
import { distanceInput, typedMetres } from "./units.ts";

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

/** The mean of the finite values from index `from` to `to`, both included, or `null` without one. */
export const meanOf = (
  values: ReadonlyArray<number | null>,
  from: number,
  to: number,
): number | null => {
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

/**
 * The change of a cumulative column from sample `from` to sample `to`, or
 * `null` when either sample has no value. A value from a later or an earlier
 * sample would cover a shorter span than the time of the range, and the pace
 * and the grade over it would be wrong.
 */
export const spanOf = (
  values: ReadonlyArray<number | null>,
  from: number,
  to: number,
): number | null => {
  const first = finite(values[from]);
  const last = finite(values[to]);
  return first === null || last === null ? null : Math.max(0, last - first);
};

/**
 * The numbers of the samples in a range: the time of the range, the
 * distance between its first and last samples, the pace over that distance,
 * the mean power, heart rate and cadence, the climb, and the net grade. The
 * distance, the pace and the grade are `null` when the first or the last
 * sample has no distance. The grade is also `null` when either sample has no
 * altitude. `null` for a range without a sample.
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
  const firstAltitude = finite(columns.altitudeM[from]);
  const lastAltitude = finite(columns.altitudeM[to]);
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
    elevationGainM: altitudes.length < 2 ? null : elevationGainM(altitudes),
    avgGradePct:
      firstAltitude === null || lastAltitude === null || distanceM === null || distanceM <= 0
        ? null
        : ((lastAltitude - firstAltitude) / distanceM) * 100,
  };
};

/** The text fields of the Save as Stretch sheet, and the unit of the distance. */
interface StretchDraft {
  readonly unit: DistanceUnit;
  readonly name: string;
  readonly distance: string;
  readonly elevationGainM: string;
}

/** The draft of a new stretch from a range: no name, and the distance and gain of the range. */
export const stretchDraft = (
  summary: Pick<RangeSummary, "distanceM" | "elevationGainM">,
  unit: DistanceUnit,
): StretchDraft => ({
  unit,
  name: "",
  distance: distanceInput(summary.distanceM, unit),
  elevationGainM: summary.elevationGainM === null ? "" : String(Math.round(summary.elevationGainM)),
});

/** A value rounded to one decimal. */
const tenths = (value: number): number => Math.round(value * 10) / 10;

/** The reason of a form without the gain of a stretch. The grade needs it. */
export const NO_GAIN = "Enter the gain in m.";

/** The mean grade of a climb in percent, from its gain and its distance. */
export const climbGradePct = (gainM: number, distanceM: number): number =>
  tenths((gainM / distanceM) * 100);

type StretchDraftField = "name" | "distance" | "elevationGainM";

/**
 * The metres of a draft. The input shows a rounded distance, so an unchanged
 * input stores the whole metres of the range and not the shown number.
 */
const draftMetres = (draft: StretchDraft, rangeM: number | null): number | null =>
  rangeM !== null && Str.trim(draft.distance) === distanceInput(rangeM, draft.unit)
    ? Math.round(rangeM)
    : typedMetres(draft.distance, draft.unit);

/**
 * The `POST /stretches` request of a draft, with the range as the first
 * attempt of the run, or the failing field and reason when the draft is invalid.
 * `startedAt` is the start on the wall clock of the run.
 */
export const stretchFromRange = (
  draft: StretchDraft,
  summary: Pick<
    RangeSummary,
    "distanceM" | "durationSec" | "averagePowerW" | "averageHeartRateBpm" | "avgGradePct"
  >,
  run: { readonly id: string; readonly startedAt: number },
):
  | { readonly ok: true; readonly request: CreateStretchRequest }
  | { readonly ok: false; readonly field: StretchDraftField; readonly reason: string } => {
  const name = Str.trim(draft.name);
  if (name === "") {
    return { ok: false, field: "name", reason: "Enter a name." };
  }
  const distanceM = draftMetres(draft, summary.distanceM);
  if (distanceM === null || distanceM <= 0) {
    return {
      ok: false,
      field: "distance",
      reason: `Distance must be a positive number of ${draft.unit}.`,
    };
  }
  const gain = typedNumber(draft.elevationGainM);
  if (gain === null) {
    return { ok: false, field: "elevationGainM", reason: NO_GAIN };
  }
  if (gain < 0) {
    return { ok: false, field: "elevationGainM", reason: "Gain cannot be negative." };
  }
  const date = isoDate(run.startedAt);
  const power = summary.averagePowerW;
  const heartRate = summary.averageHeartRateBpm;
  return {
    ok: true,
    request: {
      name,
      distanceM,
      elevationGainM: Math.round(gain),
      avgGradePct:
        summary.avgGradePct === null ? climbGradePct(gain, distanceM) : tenths(summary.avgGradePct),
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

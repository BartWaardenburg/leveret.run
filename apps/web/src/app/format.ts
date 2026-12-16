/**
 * Pure conversions from the run documents of the contract to the values
 * that the views show. Every function gives `null` for a value that the
 * view must show as missing, so no view prints `NaN`.
 */
import type { RunSignature64 } from "@leveret/contract/Runs";
import { clockLabel } from "@leveret/ui/geometry/timeSeries";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";

/** The text of a missing value in a table cell. */
const MISSING = "-";

/** Below this speed a sample shows no pace: the runner stands or walks slowly. */
const MIN_PACE_SPEED_MPS = 0.5;

/** The shortest bar of a signature that has a value, as a share of the full height. */
const SIGNATURE_FLOOR = 0.2;

const isUsable = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value);

/** A finite value, or `null`. */
export const finite = (value: number | null | undefined): number | null =>
  isUsable(value) ? value : null;

/** Metres as kilometres. */
export const kilometres = (metres: number | null | undefined): number | null =>
  isUsable(metres) ? metres / 1000 : null;

/** A number with a fixed count of decimals, or `-`. */
export const numberText = (value: number | null | undefined, decimals = 0): string =>
  isUsable(value) ? value.toFixed(decimals) : MISSING;

/** A signed whole number, such as `+12` or `-3`, or `-` when missing. */
export const signedText = (value: number | null | undefined): string =>
  isUsable(value) ? `${value > 0 ? "+" : ""}${value.toFixed(0)}` : MISSING;

/** Seconds as `m:ss` or `h:mm:ss`, or `-`. */
export const clockText = (seconds: number | null | undefined): string =>
  isUsable(seconds) && seconds >= 0 ? clockLabel(seconds) : MISSING;

/**
 * The start of a run as `YYYY-MM-DD HH:MM` in UTC. The server and the
 * browser print the same text, so hydration does not see a difference.
 */
export const startText = (epochMs: number): string => {
  if (!Number.isFinite(epochMs)) {
    return MISSING;
  }
  return Option.match(DateTime.make(epochMs), {
    onNone: () => MISSING,
    onSome: (date) => Str.replace("T", " ")(Str.slice(0, 16)(DateTime.formatIso(date))),
  });
};

/** The names of the days of the week, from Sunday, as `DateTime` numbers them. */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The names of the months, from January. */
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The calendar parts of a start in UTC, or `null` for a start that is not a date. */
const utcParts = (epochMs: number): DateTime.DateTime.PartsWithWeekday | null =>
  Number.isFinite(epochMs)
    ? Option.match(DateTime.make(epochMs), {
        onNone: () => null,
        onSome: DateTime.toPartsUtc,
      })
    : null;

/**
 * The day of a run as `Thursday, 15 October 2026` in UTC. The server and
 * the browser print the same text, so hydration does not see a difference.
 */
export const dayText = (epochMs: number): string => {
  const parts = utcParts(epochMs);
  return parts === null
    ? MISSING
    : `${WEEKDAYS[parts.weekDay] ?? ""}, ${parts.day} ${MONTHS[parts.month - 1] ?? ""} ${parts.year}`;
};

/** The day of a run as `15 Oct 2026` in UTC. */
export const shortDayText = (epochMs: number): string => {
  const parts = utcParts(epochMs);
  return parts === null
    ? MISSING
    : `${parts.day} ${Str.slice(0, 3)(MONTHS[parts.month - 1] ?? "")} ${parts.year}`;
};

/** The start time of a run as `07:30` in UTC. */
export const timeText = (epochMs: number): string => {
  const parts = utcParts(epochMs);
  return parts === null
    ? MISSING
    : `${Str.padStart(2, "0")(String(parts.hour))}:${Str.padStart(2, "0")(String(parts.minute))}`;
};

/** The start of a run as an ISO 8601 text for a `datetime` attribute, or `null`. */
export const isoText = (epochMs: number): string | null =>
  Number.isFinite(epochMs)
    ? Option.match(DateTime.make(epochMs), { onNone: () => null, onSome: DateTime.formatIso })
    : null;

/** The pace of one speed sample in seconds per kilometre. */
export const paceSecPerKm = (speedMps: number | null | undefined): number | null =>
  isUsable(speedMps) && speedMps > MIN_PACE_SPEED_MPS ? 1000 / speedMps : null;

/** Maps a value range onto `[SIGNATURE_FLOOR, 1]`, where `best` maps to 1. */
const normalise = (
  values: ReadonlyArray<number | null>,
  best: "low" | "high",
): ReadonlyArray<number | null> => {
  const usable = Arr.filter(values, (value): value is number => isUsable(value) && value > 0);
  if (usable.length === 0) {
    return Arr.map(values, () => null);
  }
  const low = Math.min(...usable);
  const high = Math.max(...usable);
  const spread = high - low;
  return Arr.map(values, (value) => {
    if (!isUsable(value) || value <= 0) {
      return null;
    }
    if (spread === 0) {
      return 1;
    }
    const share = best === "low" ? (high - value) / spread : (value - low) / spread;
    return SIGNATURE_FLOOR + (1 - SIGNATURE_FLOOR) * share;
  });
};

/**
 * The run signature as the `RunSignatureView` draws it: values from 0 to 1,
 * where 1 is the fastest pace or the highest heart rate of the run.
 */
export const signatureBars = (
  signature: RunSignature64,
): {
  readonly pace: ReadonlyArray<number | null>;
  readonly heartRate: ReadonlyArray<number | null>;
} => ({
  pace: normalise(signature.paceSecPerKm, "low"),
  heartRate: normalise(signature.heartRateBpm, "high"),
});

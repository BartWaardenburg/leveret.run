/**
 * Pure conversions from the run documents of the contract to the values
 * that the views show. Every function gives `null` for a value that the
 * view must show as missing, so no view prints `NaN`.
 */
import type { RunSignature64, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import { clockLabel } from "@leveret/ui/geometry/timeSeries";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { type RunStart, runClock } from "./days.ts";

/** A number that the runner typed, with a decimal point or a decimal comma, or `null` for empty or invalid text. */
export const typedNumber = (text: string): number | null => {
  const trimmed = Str.trim(text);
  const value = Number(Str.replace(/^([^.,]*),([^.,]*)$/u, "$1.$2")(trimmed));
  return trimmed === "" || !Number.isFinite(value) ? null : value;
};

/** The text of a missing value in a table cell. */
export const MISSING = "-";

/** Below this speed a sample shows no pace: the runner stands or walks slowly. */
const MIN_PACE_SPEED_MPS = 0.5;

/** The shortest bar of a signature that has a value, as a share of the full height. */
const SIGNATURE_FLOOR = 0.2;

const isUsable = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(value);

/** A finite value, or `null`. */
export const finite = (value: number | null | undefined): number | null =>
  isUsable(value) ? value : null;

/** A number with a fixed count of decimals, or `-`. A value that rounds to zero has no sign. */
export const numberText = (value: number | null | undefined, decimals = 0): string => {
  if (!isUsable(value)) {
    return MISSING;
  }
  const text = value.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text;
};

/**
 * A signed whole number, such as `+12` or `-3`, or `-` when missing. The
 * value is rounded first, so a change between -0.5 and 0.5 reads `0`.
 */
export const signedText = (value: number | null | undefined): string => {
  if (!isUsable(value)) {
    return MISSING;
  }
  const whole = Math.round(value);
  return whole === 0 ? "0" : `${whole > 0 ? "+" : ""}${whole}`;
};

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

/** The day of a run as `Thu 15 Oct` in UTC, for a row of the runs list. */
export const rowDayText = (epochMs: number): string => {
  const parts = utcParts(epochMs);
  return parts === null
    ? MISSING
    : `${Str.slice(0, 3)(WEEKDAYS[parts.weekDay] ?? "")} ${parts.day} ${Str.slice(0, 3)(MONTHS[parts.month - 1] ?? "")}`;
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

/**
 * The pace of a run, a step or a lap in seconds per kilometre: the time over
 * the distance, as the watch counts it. The time of a watch run has no pauses.
 * The mean of the speed samples gives another number, because each sample is
 * an estimate of the sensor, so `speedMps` counts only when the distance or
 * the time is missing. `null` below walking speed. `RunFormat.averagePace` in
 * `swift/LeveretCore` uses the same rule.
 */
export const averagePace = (
  distanceM: number | null,
  seconds: number | null,
  speedMps: number | null,
): number | null => {
  const [metres, time] = [finite(distanceM) ?? 0, finite(seconds) ?? 0];
  return paceSecPerKm(metres > 0 && time > 0 ? metres / time : speedMps);
};

/** The pace of a run. See `averagePace`. */
export const runPace = (
  run: Pick<RunSummary, "distanceM" | "durationSec" | "averageSpeedMps">,
): number | null => averagePace(run.distanceM, run.durationSec, run.averageSpeedMps);

/** The pace of a step or a lap. See `averagePace`. */
export const stepPace = (
  step: Pick<RunStepResult, "actualDistanceM" | "actualDurationSec" | "averageSpeedMps">,
): number | null => averagePace(step.actualDistanceM, step.actualDurationSec, step.averageSpeedMps);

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

/** The family of a run as a title names it, in lower case. */
const FAMILY_TITLES: Readonly<Record<WorkoutFamily, string>> = {
  easy: "easy run",
  reps: "reps",
  long: "long run",
  steady_hard: "steady hard run",
  test: "test run",
};

/** The extension of a run file, which a title never shows. */
const RUN_FILE_EXTENSION = /\.(?:lvrr|fit|tcx|gpx)$/iu;

/**
 * A stem that a device or the API made, not a person: a run id such as
 * `run_0195b6e0`, a hex or UUID id, or only digits and separators such as a
 * Stryd activity number, a date or an ISO timestamp with its zone.
 */
const MACHINE_STEM =
  /^(?:run_[0-9a-f]{6,}|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[\d\s_.:T+-]+Z?)$/iu;

/** The part of the day of an hour on the wall clock of the run. */
const dayPart = (hour: number): string => {
  if (hour >= 5 && hour < 12) {
    return "Morning";
  }
  if (hour >= 12 && hour < 17) {
    return "Afternoon";
  }
  return hour >= 17 && hour < 22 ? "Evening" : "Night";
};

/** `text` with a capital first letter. */
const capitalised = (text: string): string =>
  `${Str.toUpperCase(Str.slice(0, 1)(text))}${Str.slice(1)(text)}`;

/**
 * The stem of a file name that a person chose, as words: underscores and
 * hyphens become spaces, and a stem in lower case gets a capital. `null`
 * for a stem that a device or the API made.
 */
const personStem = (filename: string): string | null => {
  const stem = Str.trim(Str.replace(RUN_FILE_EXTENSION, "")(filename));
  if (/\.lvrr$/iu.test(filename) || stem === "" || MACHINE_STEM.test(stem)) {
    return null;
  }
  const words = Str.trim(Str.replace(/\s+/gu, " ")(Str.replace(/[_-]+/gu, " ")(stem)));
  if (words === "") {
    return null;
  }
  return words === Str.toLowerCase(words) ? capitalised(words) : words;
};

/**
 * The title of a run for a person. A title that the person gave the run
 * wins. Without one, a file name that a person chose stays,
 * without its extension: `tempo.fit` becomes `Tempo`. A file name that the
 * watch or the API made, such as `run_0195b6e0.lvrr`, becomes the part of
 * the day and the family, such as `Morning reps`, or `Morning run` for a run
 * without a family.
 */
export const runTitle = (
  run: Pick<RunSummary, "filename" | "family" | "title"> & RunStart,
): string => {
  const given = run.title === undefined ? "" : Str.trim(run.title);
  if (given !== "") {
    return given;
  }
  const chosen = personStem(run.filename);
  if (chosen !== null) {
    return chosen;
  }
  const family = run.family === undefined ? "run" : FAMILY_TITLES[run.family];
  const parts = utcParts(runClock(run));
  return parts === null ? capitalised(family) : `${dayPart(parts.hour)} ${family}`;
};

/** `true` for a work step of a plan. A lap of a run without a plan has the kind `work`, and it is no rep. */
export const isRep = (step: Pick<RunStepResult, "kind" | "isLap">): boolean =>
  step.kind === "work" && step.isLap !== true;

/** The planned extent of a step as words: `4 min`, `4:30`, `1 km` or `400 m`. */
const extentText = (
  step: Pick<RunStepResult, "plannedDurationSec" | "plannedDistanceM" | "actualDurationSec">,
): string => {
  const distance = finite(step.plannedDistanceM);
  if (step.plannedDurationSec === null && distance !== null && distance > 0) {
    return distance >= 1000
      ? `${Number((distance / 1000).toFixed(2))} km`
      : `${Math.round(distance)} m`;
  }
  const seconds = Math.round(finite(step.plannedDurationSec) ?? step.actualDurationSec);
  return seconds % 60 === 0 ? `${seconds / 60} min` : clockText(seconds);
};

/** The extents of `steps` as one text, or `null` when they differ or there is no step. */
const sharedExtent = (steps: ReadonlyArray<RunStepResult>): string | null => {
  const extents = Arr.dedupe(Arr.map(steps, extentText));
  return extents.length === 1 ? (extents[0] ?? null) : null;
};

/**
 * The structure line of a workout (DESIGN.md), such as `12 min warm-up,
 * 5 x 4 min, 2 min easy, 10 min cool-down`, from its steps. Reps of
 * different extents read as `5 reps`. `null` for a run without steps.
 */
export const structureText = (steps: ReadonlyArray<RunStepResult>): string | null => {
  const ofKind = (kind: RunStepResult["kind"]): ReadonlyArray<RunStepResult> =>
    Arr.filter(steps, (step) => step.kind === kind);
  const work = Arr.filter(steps, isRep);
  const recovery = ofKind("recovery");
  const workExtent = sharedExtent(work);
  const recoveryExtent = sharedExtent(recovery);
  const parts = [
    ...Arr.map(ofKind("warmUp"), (step) => `${extentText(step)} warm-up`),
    ...(work.length === 0
      ? []
      : [
          workExtent === null
            ? `${work.length} reps`
            : work.length === 1
              ? workExtent
              : `${work.length} x ${workExtent}`,
        ]),
    ...(recovery.length === 0 || recoveryExtent === null ? [] : [`${recoveryExtent} easy`]),
    ...Arr.map(ofKind("coolDown"), (step) => `${extentText(step)} cool-down`),
  ];
  return parts.length === 0 ? null : Arr.join(parts, ", ");
};

/** A signed whole number with a true minus sign, such as `+3` or `−26`. */
export const signedWhole = (value: number): string => {
  const whole = Math.round(value);
  if (whole === 0) {
    return "0";
  }
  return whole > 0 ? `+${whole}` : `\u2212${Math.abs(whole)}`;
};

/** A signed number with one decimal and a true minus sign, such as `+1.0` or `−2.7`. */
export const signedTenths = (value: number): string => {
  const text = Math.abs(value).toFixed(1);
  if (text === "0.0") {
    return text;
  }
  return `${value > 0 ? "+" : "\u2212"}${text}`;
};

/** The change between two values as the runner reads them, so it agrees with their whole numbers. */
export const wholeChange = (from: number, to: number): string =>
  signedWhole(Math.round(to) - Math.round(from));

/** The size of a file in decimal units, as `312 KB`, `8.4 MB` or `1.0 GB`. */
export const fileSizeText = (bytes: number): string => {
  const units = [
    { unit: "GB", size: 1e9 },
    { unit: "MB", size: 1e6 },
    { unit: "KB", size: 1e3 },
  ];
  // The rounded number decides the unit, so 999,999 bytes are 1.0 MB and not 1000 KB.
  const { unit, size } = Option.getOrElse(
    Arr.findFirst(units, (each) => bytes >= each.size * 0.9995),
    () => ({ unit: "B", size: 1 }),
  );
  const value = bytes / size;
  return `${numberText(value, size >= 1e6 && value < 9.95 ? 1 : 0)} ${unit}`;
};

/** A signed time, such as `+1:40` or `−0:20`. */
export const signedClock = (seconds: number): string => {
  const whole = Math.round(seconds);
  return whole === 0 ? "0:00" : `${whole > 0 ? "+" : "\u2212"}${clockText(Math.abs(whole))}`;
};

/** The long name and the short label of each standard distance of the records. */
const DISTANCES: Readonly<Record<number, { readonly name: string; readonly label: string }>> = {
  400: { name: "400 m", label: "400 m" },
  1000: { name: "1 km", label: "1K" },
  5000: { name: "5 km", label: "5K" },
  10000: { name: "10 km", label: "10K" },
  15000: { name: "15 km", label: "15K" },
  21097: { name: "Half marathon", label: "Half" },
  42195: { name: "Marathon", label: "Marathon" },
};

/** The long name and the short label of a standard distance. */
export const standardDistance = (
  distanceM: number,
): { readonly name: string; readonly label: string } =>
  DISTANCES[distanceM] ?? {
    name: distanceM < 1000 ? `${distanceM} m` : `${numberText(distanceM / 1000, 1)} km`,
    label: distanceM < 1000 ? `${distanceM} m` : `${numberText(distanceM / 1000, 1)}K`,
  };

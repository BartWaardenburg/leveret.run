/**
 * Calendar days of the runner. A run belongs to the day of its start in the
 * time zone of the runner, on every screen and in the daily load
 * (docs/architecture/decisions/0006-sync-and-offline.md).
 */
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The time zone of a runner whose clients sent none. */
export const DEFAULT_TIME_ZONE = "UTC";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The second day of the year 0. `Date.UTC` takes that year as 1900. */
const FIRST_MOMENT_MS = -62_167_132_800_000;

/**
 * A stored moment that has a calendar day with a year of four digits in each
 * time zone. A row with another number does not decode, because a date
 * function throws for some of these numbers.
 */
export const StoredMoment = Schema.Finite.check(
  Schema.isBetween({
    minimum: FIRST_MOMENT_MS,
    maximum: Date.UTC(9999, 11, 30),
  }),
);

/** The first and the last day that a run can have. A device without a set clock gives an earlier one. */
const FIRST_RECORDING_DAY = "2000-01-01";
const LAST_RECORDING_DAY = "2099-12-31";

/** Why a run cannot have this start, or `null` for a possible one. */
export const refusedStart = (startedAtMs: number): string | null =>
  startedAtMs >= Date.UTC(2000, 0, 1) && startedAtMs < Date.UTC(2100, 0, 1)
    ? null
    : `The start of the run is not between ${FIRST_RECORDING_DAY} and ${LAST_RECORDING_DAY}.`;

/** Tells if a run can have the day. The daily series starts with the first run and has a row for each day. */
export const isRecordingDay = (date: string): boolean =>
  date >= FIRST_RECORDING_DAY && date <= LAST_RECORDING_DAY;

/** Tells if the runtime knows a time zone name, for example `Europe/Amsterdam`. */
export const isTimeZone = (name: string): boolean => Option.isSome(DateTime.zoneMakeNamed(name));

/** The calendar day of a moment in a time zone, `YYYY-MM-DD`. An unknown zone counts as UTC. */
export const localDateOf = (epochMs: number, timeZone: string): string => {
  const moment = DateTime.makeUnsafe(epochMs);
  return Option.match(DateTime.zoneMakeNamed(timeZone), {
    onNone: () => DateTime.formatIsoDateUtc(moment),
    onSome: (zone) => DateTime.formatIsoDate(DateTime.setZone(moment, zone)),
  });
};

/** The UTC midnight of a calendar day, or `null` for a text that names no day. */
const midnightOf = (date: string): number | null =>
  Option.match(DateTime.make(`${date}T00:00:00.000Z`), {
    onNone: () => null,
    onSome: (moment) =>
      DateTime.formatIsoDateUtc(moment) === date ? DateTime.toEpochMillis(moment) : null,
  });

/** Tells if a `YYYY-MM-DD` text names a day of the calendar. `2026-02-30` does not. */
export const isCalendarDate = (date: string): boolean => midnightOf(date) !== null;

/** The day `days` after a calendar day. */
export const addDays = (date: string, days: number): string =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe((midnightOf(date) ?? 0) + days * DAY_MS));

/** The number of days from one calendar day to another. */
export const daysBetween = (from: string, to: string): number =>
  Math.round(((midnightOf(to) ?? 0) - (midnightOf(from) ?? 0)) / DAY_MS);

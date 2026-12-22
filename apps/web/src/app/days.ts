/**
 * The calendar day of a run and of a moment. A run belongs to its `localDate`,
 * the day of its start in the time zone of the run. A run from a server that
 * sends no local date belongs to its UTC day. "Today" is the day in the time
 * zone of the settings.
 */
import type { RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/** Milliseconds in one day. */
const DAY_MS = 86_400_000;

/** The parts of a run that give its day and its start time. */
export type RunStart = Pick<RunSummary, "startedAt" | "localDate" | "timeZone">;

/** The IANA time zone of the browser. A test gives a fixed zone. */
export const DeviceTimeZone = Context.Reference<string>("@leveret/web/DeviceTimeZone", {
  defaultValue: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
});

/** The moment of `epochMs` as if the wall clock of a time zone were UTC. An unknown zone counts as UTC. */
export const wallClock = (epochMs: number, timeZone: string): number =>
  Number.isFinite(epochMs)
    ? Option.match(DateTime.makeZoned(epochMs, { timeZone }), {
        onNone: () => epochMs,
        onSome: (zoned) => epochMs + DateTime.zonedOffset(zoned),
      })
    : epochMs;

/** The day of a moment as `YYYY-MM-DD` in UTC, or `null` when it is not a date. */
export const isoDate = (epochMs: number): string | null =>
  Number.isFinite(epochMs)
    ? Option.match(DateTime.make(epochMs), {
        onNone: () => null,
        onSome: DateTime.formatIsoDateUtc,
      })
    : null;

/** The time zone of the settings, or UTC until they load. */
export const timeZoneOf = (settings: Pick<UserSettings, "timeZone"> | null): string =>
  settings?.timeZone ?? "UTC";

/** The day of a moment as `YYYY-MM-DD` in a time zone, or `null` when it is not a date. */
export const dayIn = (epochMs: number, timeZone: string): string | null =>
  isoDate(wallClock(epochMs, timeZone));

/** The run with the latest start, or `null` without runs. */
export const newestRun = <R extends RunStart>(runs: ReadonlyArray<R>): R | null =>
  Arr.reduce(runs, null, (latest: R | null, run) =>
    latest === null || run.startedAt > latest.startedAt ? run : latest,
  );

/** The day of a run as `YYYY-MM-DD`: its local date, or its UTC day without one. */
export const runDay = (run: RunStart): string | null => run.localDate ?? isoDate(run.startedAt);

/**
 * The start of a run on its own wall clock, for the text functions of
 * `format.ts`, which print UTC. The day of the result is always `runDay`.
 */
export const runClock = (run: RunStart): number => {
  const clock = run.timeZone === undefined ? run.startedAt : wallClock(run.startedAt, run.timeZone);
  const midnight = run.localDate === undefined ? Number.NaN : Date.parse(run.localDate);
  return Number.isFinite(midnight) && Number.isFinite(clock)
    ? midnight + (((clock % DAY_MS) + DAY_MS) % DAY_MS)
    : clock;
};

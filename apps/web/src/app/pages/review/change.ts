/** The names of two compared runs, and the tone of the change between their values. */
import * as Str from "effect/String";
import { rowDayText, timeText } from "../../format.ts";

/** `15 Dec` in UTC, for the heads and the change lines of a comparison. */
export const dayMonthText = (epochMs: number): string => {
  const day = rowDayText(epochMs);
  return day === "-" ? day : Str.slice(4)(day);
};

/** The day of each run, with the start time when both runs have the same day. */
export const runNames = (now: number, before: number): readonly [string, string] =>
  dayMonthText(now) === dayMonthText(before)
    ? [`${dayMonthText(now)} ${timeText(now)}`, `${dayMonthText(before)} ${timeText(before)}`]
    : [dayMonthText(now), dayMonthText(before)];

/** The change between two values as the page shows them: the difference of the whole numbers. */
export const shownChange = (now: number | null, before: number | null): number | null =>
  now === null || before === null ? null : Math.round(now) - Math.round(before);

/** The tone of a change: olive in the good direction, deep heather otherwise. */
export type ChangeTone = "good" | "bad";

/** The tone of a shown change, or `undefined` for equal or missing values. */
export const changeTone = (
  change: number | null,
  higherIsBetter: boolean,
): ChangeTone | undefined =>
  change === null || change === 0 ? undefined : change > 0 === higherIsBetter ? "good" : "bad";

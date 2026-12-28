/** The texts of `YYYY-MM-DD` dates. */
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { rowDayText, shortDayText } from "./format.ts";
import { dateMillis } from "./plan.ts";

/** A `YYYY-MM-DD` date as `14 Feb 2027`. A text that does not parse stays as it is. */
export const dateText = (date: string): string => {
  const millis = dateMillis(date);
  return millis === null ? date : shortDayText(millis);
};

/** A `YYYY-MM-DD` date with its day of the week, such as `Sun 14 Feb 2027`. A text that does not parse stays as it is. */
export const weekdayDateText = (date: string): string => {
  const millis = dateMillis(date);
  return millis === null ? date : `${rowDayText(millis)} ${Str.slice(0, 4)(date)}`;
};

/** The day and the month of a `YYYY-MM-DD` date, such as `14 Feb`. */
export const dayMonthText = (date: string): string =>
  Arr.join(Arr.take(Str.split(" ")(dateText(date)), 2), " ");

/** Two dates as `18 to 24 Jan`, `29 Jan to 4 Feb`, or one date when they are the same day. */
export const rangeText = (from: string, to: string): string => {
  if (from === to) {
    return dayMonthText(from);
  }
  const [fromDay, fromMonth] = Str.split(" ")(dayMonthText(from));
  const end = dayMonthText(to);
  return fromMonth !== undefined && Str.endsWith(` ${fromMonth}`)(end)
    ? `${fromDay ?? ""} to ${end}`
    : `${dayMonthText(from)} to ${end}`;
};

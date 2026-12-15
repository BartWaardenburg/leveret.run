/**
 * Pure ISO calendar date (YYYY-MM-DD) conversions with zero external dependencies.
 */

const ASCII_DIGITS: Readonly<Record<string, number>> = {
  "0": 0,
  "1": 1,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
};

const DAYS_PER_MONTH: ReadonlyArray<number> = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number => {
  if (month === 2 && isLeapYear(year)) {
    return 29;
  }
  return DAYS_PER_MONTH[month] ?? 0;
};

const parseDigits = (input: string, start: number, length: number): number | null => {
  let value = 0;
  for (let i = 0; i < length; i += 1) {
    const ch = input[start + i];
    const digit = ch !== undefined ? ASCII_DIGITS[ch] : undefined;
    if (digit === undefined) {
      return null;
    }
    value = value * 10 + digit;
  }
  return value;
};

const civilToEpochDay = (year: number, month: number, day: number): number => {
  const adjustedYear = month <= 2 ? year - 1 : year;
  const era = Math.floor(adjustedYear / 400);
  const yearOfEra = adjustedYear - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
};

const isValidCalendarDate = (year: number, month: number, day: number): boolean =>
  month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);

const pad = (value: number, width: number): string => {
  let out = String(value);
  while (out.length < width) {
    out = `0${out}`;
  }
  return out;
};

/**
 * Parse a YYYY-MM-DD calendar date into an integer day count since 1970-01-01.
 * Returns null for malformed or non-existent calendar dates.
 */
export const parseIsoDateToEpochDay = (date: string): number | null => {
  if (date.length !== 10 || date[4] !== "-" || date[7] !== "-") {
    return null;
  }
  const year = parseDigits(date, 0, 4);
  const month = parseDigits(date, 5, 2);
  const day = parseDigits(date, 8, 2);
  if (year === null || month === null || day === null || !isValidCalendarDate(year, month, day)) {
    return null;
  }
  return civilToEpochDay(year, month, day);
};

/**
 * Format an integer day count since 1970-01-01 into YYYY-MM-DD (Howard Hinnant civil algorithm).
 */
export const formatEpochDayToIsoDate = (epochDay: number): string => {
  const z = epochDay + 719468;
  const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
};

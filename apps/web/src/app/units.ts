/**
 * The distances and paces of every page in the unit that the runner chose in
 * the settings. The data stays metric: the callers pass metres and seconds
 * per kilometre, and only the text on the screen changes. The names of races
 * and records, and the GPX files, do not use this module.
 */
import type { SettingsDocument } from "@leveret/contract/Settings";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { clockText, numberText } from "./format.ts";
import { typedNumber } from "./forms.ts";

/** The unit of a column of distances, as its head shows it. */
export const UNIT_HEADS: Readonly<Record<DistanceUnit, string>> = { km: "Km", mi: "Mi" };

/** The distance unit of the settings. Kilometres until the settings have loaded. */
export const unitOf = (
  settings: AsyncResult.AsyncResult<SettingsDocument, unknown>,
): DistanceUnit =>
  Option.match(AsyncResult.value(settings), {
    onNone: () => "km",
    onSome: (document) => document.settings.distanceUnit,
  });

/** Metres in the unit, or `null` for a missing distance. */
const distanceIn = (metres: number | null | undefined, unit: DistanceUnit): number | null =>
  metres === null || metres === undefined || !Number.isFinite(metres)
    ? null
    : metres / METRES_PER_UNIT[unit];

/** A distance as a number without its unit, such as `10.42`, or `-`. */
export const distanceNumber = (
  metres: number | null | undefined,
  unit: DistanceUnit,
  decimals = 2,
): string => numberText(distanceIn(metres, unit), decimals);

/** A distance with its unit, such as `10.42 km` or `6.47 mi`. */
export const distanceText = (
  metres: number | null | undefined,
  unit: DistanceUnit,
  decimals = 2,
): string => `${distanceNumber(metres, unit, decimals)} ${unit}`;

/** A distance without a trailing `.0`, such as `5` or `3.1`. */
export const shortDistance = (metres: number, unit: DistanceUnit): string =>
  String(Number(distanceNumber(metres, unit, 1)));

/** A distance as the text of an input in the unit, such as `0.16`, or an empty text without one. */
export const distanceInput = (metres: number | null, unit: DistanceUnit): string =>
  metres === null ? "" : String(Number(distanceNumber(metres, unit)));

/** A typed distance in the unit as whole metres, as the API stores it, or `null` without a number. */
export const typedMetres = (text: string, unit: DistanceUnit): number | null => {
  const value = typedNumber(text);
  return value === null ? null : Math.round(value * METRES_PER_UNIT[unit]);
};

/** A pace in seconds per kilometre as seconds per unit, or `null` for a missing pace. */
export const paceIn = (secPerKm: number | null, unit: DistanceUnit): number | null =>
  secPerKm === null ? null : (secPerKm * METRES_PER_UNIT[unit]) / METRES_PER_UNIT.km;

/** A pace in seconds per kilometre as `m:ss` per unit, or `-`. */
export const paceNumber = (secPerKm: number | null, unit: DistanceUnit): string =>
  clockText(paceIn(secPerKm, unit));

/** The values of the live units sample: an easy pace in s/km, a mild day in °C, and a steady power. */
const UNITS_SAMPLE = { paceSecPerKm: 312, tempC: 18, powerW: 242 };

/**
 * The live units sample of the settings, such as `5:12 /km, 18 °C, 242 W, 88% CP`:
 * one pace, temperature and power in the chosen units. The power shows the
 * chosen display first, and the share of CP only with a CP.
 */
export const unitsSample = (
  units: {
    readonly distanceUnit: DistanceUnit;
    readonly tempUnit: "c" | "f";
    readonly powerDisplay: "watts" | "percent_cp";
  },
  cpWatts: number | null,
): string => {
  const pace = `${paceNumber(UNITS_SAMPLE.paceSecPerKm, units.distanceUnit)} /${units.distanceUnit}`;
  const temperature =
    units.tempUnit === "c"
      ? `${UNITS_SAMPLE.tempC} °C`
      : `${Math.round((UNITS_SAMPLE.tempC * 9) / 5 + 32)} °F`;
  const watts = `${UNITS_SAMPLE.powerW} W`;
  const share =
    cpWatts === null || !(cpWatts > 0)
      ? null
      : `${Math.round((UNITS_SAMPLE.powerW / cpWatts) * 100)}% CP`;
  const power =
    share === null ? [watts] : units.powerDisplay === "watts" ? [watts, share] : [share, watts];
  return Arr.join([pace, temperature, ...power], ", ");
};

/**
 * The distances, paces and powers of every page in the unit that the runner chose in
 * the settings. The data stays metric: the callers pass metres, seconds per
 * kilometre and watts, and only the text on the screen changes. The names of races
 * and records, and the GPX files, do not use this module.
 */
import type { SettingsDocument, UserSettings } from "@leveret/contract/Settings";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { clockText, numberText, typedNumber } from "./format.ts";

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
/** A distance in the unit of the runner, or `null` without one. */
export const distanceIn = (metres: number | null | undefined, unit: DistanceUnit): number | null =>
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

/**
 * How a page shows the powers of one run or one workout: in watts, or in
 * percent of a critical power. Without a critical power it shows watts.
 */
export interface PowerDisplay {
  readonly unit: PowerUnit;
  /** The critical power of the run or of the workout, or `null` without one. */
  readonly cpWatts: number | null;
}

/** Powers in watts, for a reader without a setting. */
export const IN_WATTS: PowerDisplay = { unit: "W", cpWatts: null };

/** The schema of `PowerDisplay`, for the props of a component. */
export const PowerDisplayProps = Schema.Struct({
  unit: Schema.Literals(["W", "% CP"]),
  cpWatts: Schema.NullOr(Schema.Finite),
});

/** Tells if the runner chose powers in percent of the critical power. */
const showsCpShare = (settings: Pick<UserSettings, "powerDisplay"> | null): boolean =>
  settings?.powerDisplay === "percent_cp";

/** The display of the settings with the critical power of a run or a workout. */
export const powerDisplayOf = (
  settings: Pick<UserSettings, "powerDisplay"> | null,
  cpWatts: number | null,
): PowerDisplay => ({
  unit: showsCpShare(settings) && cpWatts !== null && cpWatts > 0 ? "% CP" : "W",
  cpWatts,
});

/** A power in watts as the display counts it, or `null` for a missing power. */
export const powerIn = (
  watts: number | null | undefined,
  { unit, cpWatts }: PowerDisplay,
): number | null => {
  if (watts === null || watts === undefined || !Number.isFinite(watts)) {
    return null;
  }
  return unit === "W" ? watts : cpWatts === null ? null : (watts / cpWatts) * 100;
};

/** A power as a whole number without its unit, or `-`. */
export const powerNumber = (watts: number | null | undefined, display: PowerDisplay): string =>
  numberText(powerIn(watts, display));

/** A number or a range of powers with its unit, such as `285 W` or `98-102% CP`. */
export const withPowerUnit = (text: string, unit: PowerUnit): string =>
  unit === "W" ? `${text} W` : `${text}${unit}`;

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

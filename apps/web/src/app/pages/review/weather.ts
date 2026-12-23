/** The weather of a run in the units of the runner, with the credit that Apple asks. */
import type { RunWeather } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { finite, numberText } from "../../format.ts";

/** The page of Apple that names the sources of the weather. */
const SOURCES_URL = "https://weatherkit.apple.com/legal-attribution.html";

/** The unit of a temperature, as the settings store it. */
export type TempUnit = UserSettings["tempUnit"];

export const TEMP_UNITS: Readonly<Record<TempUnit, string>> = { c: "°C", f: "°F" };

export const WIND_UNITS: Readonly<Record<DistanceUnit, string>> = { km: "km/h", mi: "mph" };

/** A temperature in the unit, or `null` for a missing one. */
export const tempIn = (tempC: number | null | undefined, unit: TempUnit): number | null => {
  const value = finite(tempC);
  return value === null || unit === "c" ? value : (value * 9) / 5 + 32;
};

/** A wind speed in the unit of the distances, or `null` for a missing one. */
export const windIn = (kph: number | null | undefined, unit: DistanceUnit): number | null => {
  const value = finite(kph);
  return value === null ? null : (value * METRES_PER_UNIT.km) / METRES_PER_UNIT[unit];
};

/** A relative humidity in percent, or `null` for a missing one. */
export const humidityPct = (humidity: number | null | undefined): number | null => {
  const value = finite(humidity);
  return value === null ? null : value * 100;
};

/** The weather as one line, such as `11 °C, humidity 82%, wind 14 km/h`. */
export const weatherText = (
  weather: RunWeather,
  tempUnit: TempUnit,
  distanceUnit: DistanceUnit,
): string => {
  const humidity = humidityPct(weather.humidity);
  const wind = windIn(weather.windKph, distanceUnit);
  return Arr.join(
    [
      `${numberText(tempIn(weather.tempC, tempUnit))} ${TEMP_UNITS[tempUnit]}`,
      ...(humidity === null ? [] : [`humidity ${numberText(humidity)}%`]),
      ...(wind === null ? [] : [`wind ${numberText(wind)} ${WIND_UNITS[distanceUnit]}`]),
    ],
    ", ",
  );
};

/** The name of the service, with a link to its sources. */
export const weatherCredit = <M>(
  h: Html.H<M>,
): Html.Element<M, never, Html.Events, HTMLSpanElement, "span"> =>
  h.span
    .class("rr-rv-credit")
    .children(
      "Apple Weather ",
      h.a
        .attrs({ href: SOURCES_URL, target: "_blank", rel: "noreferrer" })
        .children("Data sources"),
    );

/** The weather of the run in the head of the review. */
export const weatherLine = <M>(
  h: Html.H<M>,
  weather: RunWeather,
  tempUnit: TempUnit,
  distanceUnit: DistanceUnit,
): Html.Element<M, never, Html.Events, HTMLParagraphElement, "p"> =>
  h.p.class("rr-rv-weather").children(
    h.svg
      .attrs({
        viewBox: "0 0 16 16",
        width: "13",
        height: "13",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.4",
        "stroke-linecap": "round",
        "aria-hidden": "true",
      })
      .children(h.path.attr("d", "M2 6h8.5a2 2 0 1 0-2-2M2 9.5h11a2 2 0 1 1-2 2M2 13h5")),
    h.b(weatherText(weather, tempUnit, distanceUnit)),
    " ",
    weatherCredit(h),
  );

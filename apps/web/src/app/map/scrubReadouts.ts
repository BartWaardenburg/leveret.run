/** The texts of a scrub point: the values of a run, or the ground of a route. */
import { windowGrades } from "@leveret/ui/geometry/routeLens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { scrubChannel, type ScrubDescriber } from "@leveret/ui/scrub/scrubChannel";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Mount } from "effect/ui";
import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import { clockText, finite, numberText, paceSecPerKm } from "../format.ts";
import {
  distanceText,
  paceNumber,
  type PowerDisplay,
  PowerDisplayProps,
  powerIn,
  withPowerUnit,
} from "../units.ts";

const Column = Schema.Array(Schema.NullOr(Schema.Finite));

/** The samples of a run that its readouts tell. */
export const RunSamples = Schema.Struct({
  elapsedSec: Schema.Array(Schema.Finite),
  distanceM: Column,
  speedMps: Column,
  powerW: Column,
  heartRateBpm: Column,
  altitudeM: Column,
  steps: Schema.Array(
    Schema.Struct({ name: Schema.String, startSec: Schema.Finite, endSec: Schema.Finite }),
  ),
  unit: DistanceUnitSchema,
  display: PowerDisplayProps,
});
export type RunSamples = typeof RunSamples.Type;

const textOf = (value: number | null | undefined, text: (value: number) => string) => {
  const known = finite(value);
  return known === null ? null : text(known);
};

/** A grade with its sign, such as `+2.1%`. */
const gradeText = (grade: number): string => {
  const text = numberText(grade, 1);
  return `${Number(text) > 0 ? "+" : ""}${text}%`;
};

const paceText = (speed: number, unit: DistanceUnit): string | null =>
  textOf(paceSecPerKm(speed), (pace) => `${paceNumber(pace, unit)} /${unit}`);

const powerText = (watts: number | null | undefined, display: PowerDisplay): string | null =>
  textOf(powerIn(watts, display), (power) => withPowerUnit(numberText(power), display.unit));

/** The reader of the texts of a run sample. */
export const runDescriber = (samples: RunSamples): ScrubDescriber => {
  const { display, unit } = samples;
  const grades = windowGrades(samples.distanceM, samples.altitudeM);
  return (index) => {
    const second = samples.elapsedSec[index] ?? 0;
    const speed = finite(samples.speedMps[index]);
    return {
      distance: textOf(samples.distanceM[index], (metres) => distanceText(metres, unit)),
      time: clockText(second),
      pace: speed === null ? null : paceText(speed, unit),
      power: powerText(samples.powerW[index], display),
      heartRate: textOf(samples.heartRateBpm[index], (rate) => `${numberText(rate)} bpm`),
      elevation: textOf(samples.altitudeM[index], (metres) => `${numberText(metres)} m`),
      grade: textOf(grades[index], gradeText),
      step: Option.getOrNull(
        Option.map(
          Arr.findFirst(
            samples.steps,
            ({ endSec, startSec }) => second >= startSec && second < endSec,
          ),
          ({ name }) => name,
        ),
      ),
    };
  };
};

const RouteGround = {
  scrubKey: Schema.String,
  distanceM: Schema.Array(Schema.Finite),
  /** The elevation of each sample, or no value for a profile that is not terrain. */
  elevationM: Schema.Array(Schema.Finite),
  unit: DistanceUnitSchema,
};
type RouteGround = {
  readonly distanceM: ReadonlyArray<number>;
  readonly elevationM: ReadonlyArray<number>;
  readonly unit: DistanceUnit;
};

/** The reader of the texts of a profile sample. */
const routeDescriber = ({ distanceM, elevationM, unit }: RouteGround): ScrubDescriber => {
  const grades = windowGrades(distanceM, elevationM);
  return (index) => ({
    distance: textOf(distanceM[index], (metres) => distanceText(metres, unit)),
    time: null,
    pace: null,
    power: null,
    heartRate: null,
    elevation: textOf(elevationM[index], (metres) => `${numberText(metres)} m`),
    grade: textOf(grades[index], gradeText),
    step: null,
  });
};

/** Gives the scrub channel of a route its texts while the element exists. */
export const RouteReadout = Mount.make(
  "RouteReadout",
  { args: RouteGround },
  (_host: HTMLElement, args, changes) =>
    Effect.suspend(() => {
      const channel = scrubChannel(args.scrubKey);
      let forget = channel.describeWith(routeDescriber(args));
      return Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          const before = forget;
          forget = channel.describeWith(routeDescriber(next));
          before();
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => forget())));
    }).pipe(Effect.as(Component.noop)),
);

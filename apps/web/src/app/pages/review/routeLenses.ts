/** The colour lenses of a run review: the shown lens, its legend, and the colour of each sample. */
import type { RunDetailDocument } from "@leveret/contract/Runs";
import { type RouteLens, routeLensRamps } from "@leveret/tokens/mapTheme";
import {
  lensBands,
  type LensBands,
  type LensZones,
  shownLenses,
  type ValueLens,
} from "@leveret/ui/geometry/routeLens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import { numberText, paceSecPerKm } from "../../format.ts";
import type { LensLegend } from "../../map/lensLegend.ts";
import type { LensColors } from "../../map/mapData.ts";
import { paceNumber, type PowerDisplay, powerNumber } from "../../units.ts";

/** What the map of a run shows for a lens. */
interface LensView {
  readonly lens: RouteLens | null;
  readonly lenses: ReadonlyArray<RouteLens>;
  readonly legend: LensLegend | null;
  /** The colour of each sample, or `undefined` when the tones of the steps colour the route. */
  readonly colors: LensColors | undefined;
}

const RAMPS = routeLensRamps.light;

const TARGET_STEPS = ["Easy", "In target", "Over target", "Under target"];

const TARGET_LEGEND: LensLegend = {
  kind: "names",
  steps: Arr.map(TARGET_STEPS, (name, index) => ({
    name,
    color: RAMPS.target[index] ?? "",
    dashed: name === "Under target",
  })),
};

/** The units of the legend values. */
interface LensUnits {
  readonly distance: DistanceUnit;
  readonly display: PowerDisplay;
}

/** The text of a value between two steps, and the unit of the scale. */
const scaleText = (
  lens: ValueLens,
  { unit }: LensBands,
  { display, distance }: LensUnits,
): { readonly unit: string; readonly text: (value: number) => string } => {
  switch (lens) {
    case "power":
      return unit === "percent"
        ? { unit: "% CP", text: (value) => numberText(value) }
        : { unit: display.unit, text: (value) => powerNumber(value, display) };
    case "pace":
      return { unit: `/${distance}`, text: (value) => paceNumber(paceSecPerKm(value), distance) };
    case "heartRate":
      return { unit: "bpm", text: (value) => numberText(value) };
    case "grade":
      return { unit: "%", text: (value) => numberText(value) };
  }
};

/** The lens that the runner chose when the run has it, else the target of a run with steps, else the pace. */
const shownLens = (
  lenses: ReadonlyArray<RouteLens>,
  chosen: RouteLens | null,
): RouteLens | null => {
  const wanted: ReadonlyArray<RouteLens | null> = [chosen, "target", "pace", lenses[0] ?? null];
  return Arr.filter(wanted, (lens) => lens !== null && Arr.contains(lenses, lens))[0] ?? null;
};

/** The lens view of a run. */
export const lensView = (
  { columns }: RunDetailDocument,
  hasSteps: boolean,
  chosen: RouteLens | null,
  zones: LensZones,
  units: LensUnits,
): LensView => {
  const lenses = shownLenses(columns, hasSteps);
  const lens = shownLens(lenses, chosen);
  if (lens === null || lens === "target") {
    return { lens, lenses, legend: lens === null ? null : TARGET_LEGEND, colors: undefined };
  }
  const bands = lensBands(lens, columns, zones);
  const scale = scaleText(lens, bands, units);
  return {
    lens,
    lenses,
    legend: {
      kind: "scale",
      colors: RAMPS[lens],
      values: Arr.map(bands.breaks, scale.text),
      unit: scale.unit,
    },
    colors: Arr.map(bands.steps, (step) => (step === null ? null : (RAMPS[lens][step] ?? null))),
  };
};

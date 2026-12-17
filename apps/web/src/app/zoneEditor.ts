/**
 * The custom power zones of the zones editor: the four boundaries between
 * the five zones in percent of CP, their check, and the zone table that
 * they give for a CP.
 */
import * as Arr from "effect/Array";
import * as Str from "effect/String";

/** The unit that the runner types a boundary in. */
export type BoundaryUnit = "pct" | "watts";

/** The names of the five zones, from easy to above CP. */
const ZONE_NAMES: ReadonlyArray<string> = ["Easy", "Aerobic", "Tempo", "Threshold", "Above CP"];

/** The default boundaries between the zones, in percent of CP: Z1/Z2 to Z4/Z5. */
export const DEFAULT_BOUNDARIES: ReadonlyArray<number> = [75, 85, 93, 100];

/** The narrowest zone, in percent of CP. */
const MIN_ZONE_WIDTH_PCT = 5;

/** The highest boundary, in percent of CP. */
const MAX_BOUNDARY_PCT = 200;

/** A boundary in percent of CP from the text that the runner typed, or `null`. */
export const boundaryPct = (text: string, unit: BoundaryUnit, cpWatts: number): number | null => {
  const trimmed = Str.trim(text);
  const value = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(value)) {
    return null;
  }
  if (unit === "pct") {
    return value;
  }
  return cpWatts > 0 ? (value / cpWatts) * 100 : null;
};

/** A boundary in percent of CP as the text of a field in `unit`. */
export const boundaryText = (pct: number, unit: BoundaryUnit, cpWatts: number): string =>
  unit === "pct" ? String(Math.round(pct * 10) / 10) : String(Math.round((pct / 100) * cpWatts));

/** The name of the boundary between zone `index` and the zone above it, such as `Z1 to Z2`. */
const boundaryLabel = (index: number): string => `Z${index + 1} to Z${index + 2}`;

/** Formats a boundary percentage cleanly for a validation message. */
const pctLabel = (value: number): string => `${Math.round(value * 10) / 10}% CP`;

/** Checks a boundary against the lower boundary (or 0% CP for the first). */
const lowerProblem = (
  value: number,
  index: number,
  boundaries: ReadonlyArray<number | null>,
): string | null => {
  if (index === 0) {
    if (value <= 0) {
      return "Must be above 0% CP.";
    }
    return value < MIN_ZONE_WIDTH_PCT
      ? `Zone must be at least ${MIN_ZONE_WIDTH_PCT}% CP wide.`
      : null;
  }
  const below = boundaries[index - 1];
  if (below === null || below === undefined) {
    return null;
  }
  if (value <= below) {
    return `Must be above ${boundaryLabel(index - 1)} (${pctLabel(below)}).`;
  }
  return value - below < MIN_ZONE_WIDTH_PCT
    ? `Zone must be at least ${MIN_ZONE_WIDTH_PCT}% CP wide.`
    : null;
};

/** Checks a boundary against the upper boundary when one exists. */
const upperProblem = (
  value: number,
  index: number,
  boundaries: ReadonlyArray<number | null>,
): string | null => {
  const above = boundaries[index + 1];
  if (above === null || above === undefined) {
    return null;
  }
  if (value >= above) {
    return `Must be below ${boundaryLabel(index + 1)} (${pctLabel(above)}).`;
  }
  return above - value < MIN_ZONE_WIDTH_PCT
    ? `Zone must be at least ${MIN_ZONE_WIDTH_PCT}% CP wide.`
    : null;
};

/**
 * The problem of each boundary, or `null` when it is valid: a number, at
 * most 200% CP, and separated by at least `MIN_ZONE_WIDTH_PCT` from its
 * neighboring boundaries so the zones ascend without overlap.
 */
export const boundaryProblems = (
  boundaries: ReadonlyArray<number | null>,
): ReadonlyArray<string | null> =>
  Arr.map(boundaries, (value, index) => {
    if (value === null) {
      return "Enter a number.";
    }
    if (value > MAX_BOUNDARY_PCT) {
      return `At most ${MAX_BOUNDARY_PCT}% CP.`;
    }
    return lowerProblem(value, index, boundaries) ?? upperProblem(value, index, boundaries);
  });

/** One zone of a custom table: the id, the name, and the range in percent of CP and watts. */
export interface CustomZone {
  readonly id: string;
  readonly name: string;
  readonly minPct: number;
  readonly maxPct: number | null;
  readonly minWatts: number;
  readonly maxWatts: number | null;
}

/** The five zones of four valid boundaries at a CP. */
export const customZones = (
  boundaries: ReadonlyArray<number>,
  cpWatts: number,
): ReadonlyArray<CustomZone> => {
  const edges = [0, ...boundaries];
  return Arr.map(ZONE_NAMES, (name, index) => {
    const minPct = edges[index] ?? 0;
    const maxPct = edges[index + 1] ?? null;
    return {
      id: `Z${index + 1}`,
      name,
      minPct,
      maxPct,
      minWatts: Math.round((minPct / 100) * cpWatts),
      maxWatts: maxPct === null ? null : Math.round((maxPct / 100) * cpWatts),
    };
  });
};

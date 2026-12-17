/**
 * Five-zone running power model anchored to Critical Power (CP) and
 * 1 Hz time-in-zone aggregation.
 */

/** Model version tag stored alongside power zone calculations. */
export const POWER_ZONES_MODEL_VERSION = "power-zones-v1";

/** Upper bound in watts for plausible running power samples; excludes sensor spikes. */
const MAX_PLAUSIBLE_POWER_WATTS = 3000;

/** Identifier for one of the five CP-anchored power zones. */
export type PowerZoneId = "Z1" | "Z2" | "Z3" | "Z4" | "Z5";

/** Zone definition expressed as both % of CP and absolute watt boundaries. */
export interface PowerZoneBoundary {
  readonly id: PowerZoneId;
  readonly name: string;
  readonly minPctCp: number;
  readonly maxPctCp: number | null;
  readonly minWatts: number;
  readonly maxWatts: number | null;
}

/** Seconds and share of valid run time spent inside one power zone. */
export interface TimeInZoneEntry {
  readonly id: PowerZoneId;
  readonly seconds: number;
  readonly pct: number;
}

/** Time-in-zone summary for one 1 Hz power stream anchored to CP. */
export interface TimeInZonesResult {
  readonly cpWatts: number;
  readonly totalValidSeconds: number;
  readonly zones: ReadonlyArray<TimeInZoneEntry>;
  readonly modelVersion: string;
}

interface ZoneSpec {
  readonly id: PowerZoneId;
  readonly name: string;
  readonly minPctCp: number;
  readonly maxPctCp: number | null;
}

const ZONE_SPECS: ReadonlyArray<ZoneSpec> = [
  { id: "Z1", name: "Easy", minPctCp: 0, maxPctCp: 75 },
  { id: "Z2", name: "Aerobic", minPctCp: 75, maxPctCp: 85 },
  { id: "Z3", name: "Tempo", minPctCp: 85, maxPctCp: 93 },
  { id: "Z4", name: "Threshold", minPctCp: 93, maxPctCp: 100 },
  { id: "Z5", name: "Above CP", minPctCp: 100, maxPctCp: null },
];

const isValidZonePower = (sample: number | null | undefined): sample is number =>
  sample !== null &&
  sample !== undefined &&
  Number.isFinite(sample) &&
  sample > 0 &&
  sample <= MAX_PLAUSIBLE_POWER_WATTS;

/**
 * Compute the 5 power zones from Critical Power in watts:
 * Z1 <75%, Z2 75-85%, Z3 85-93%, Z4 93-100%, Z5 >100%.
 */
export const computePowerZones = (cpWatts: number): ReadonlyArray<PowerZoneBoundary> => {
  if (!Number.isFinite(cpWatts) || cpWatts <= 0) {
    return [];
  }

  const zones: Array<PowerZoneBoundary> = [];
  for (let i = 0; i < ZONE_SPECS.length; i += 1) {
    const spec = ZONE_SPECS[i];
    if (spec === undefined) {
      continue;
    }
    zones.push({
      id: spec.id,
      name: spec.name,
      minPctCp: spec.minPctCp,
      maxPctCp: spec.maxPctCp,
      minWatts: (spec.minPctCp / 100) * cpWatts,
      maxWatts: spec.maxPctCp === null ? null : (spec.maxPctCp / 100) * cpWatts,
    });
  }

  return zones;
};

/**
 * Classify a single positive power sample into Z1..Z5 relative to `cpWatts`.
 * Returns `null` for non-positive, non-finite, or spike power samples.
 */
export const classifyPowerZone = (watts: number, cpWatts: number): PowerZoneId | null => {
  if (!isValidZonePower(watts) || !Number.isFinite(cpWatts) || cpWatts <= 0) {
    return null;
  }
  const pct = (watts / cpWatts) * 100;
  if (pct < 75) {
    return "Z1";
  }
  if (pct < 85) {
    return "Z2";
  }
  if (pct < 93) {
    return "Z3";
  }
  if (pct <= 100) {
    return "Z4";
  }
  return "Z5";
};

/**
 * Count seconds spent in each of Z1..Z5 from a 1 Hz power stream.
 * Null, NaN, zero, negative, and spike (> 3000 W) samples are excluded.
 */
export const computeTimeInZones = (
  powerWatts: ReadonlyArray<number | null>,
  cpWatts: number,
): TimeInZonesResult | null => {
  if (!Number.isFinite(cpWatts) || cpWatts <= 0) {
    return null;
  }

  const counts: Record<PowerZoneId, number> = {
    Z1: 0,
    Z2: 0,
    Z3: 0,
    Z4: 0,
    Z5: 0,
  };
  let totalValidSeconds = 0;

  for (let i = 0; i < powerWatts.length; i += 1) {
    const sample = powerWatts[i];
    if (!isValidZonePower(sample)) {
      continue;
    }
    const zone = classifyPowerZone(sample, cpWatts);
    if (zone !== null) {
      counts[zone] += 1;
      totalValidSeconds += 1;
    }
  }

  const zones: Array<TimeInZoneEntry> = [];
  for (let i = 0; i < ZONE_SPECS.length; i += 1) {
    const spec = ZONE_SPECS[i];
    if (spec === undefined) {
      continue;
    }
    const seconds = counts[spec.id];
    zones.push({
      id: spec.id,
      seconds,
      pct: totalValidSeconds > 0 ? (seconds / totalValidSeconds) * 100 : 0,
    });
  }

  return {
    cpWatts,
    totalValidSeconds,
    zones,
    modelVersion: POWER_ZONES_MODEL_VERSION,
  };
};

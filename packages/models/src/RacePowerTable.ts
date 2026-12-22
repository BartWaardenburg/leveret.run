/**
 * The race power table of Stryd: the power that a runner holds for a race
 * distance, in percent of the power for a 10 km race.
 *
 * Source: "Race Power Calculator", section "Estimated Power Target based on
 * 10k race power", article of 2026-01-15, read on 2026-12-22,
 * https://help.stryd.com/en/articles/6879547-race-power-calculator
 *
 * The article gives no percent of critical power and no race duration.
 */

/** One row of the published table. */
interface RacePowerRow {
  readonly distanceM: number;
  /** The race power in percent of the power for 10 km. */
  readonly tenKmPowerPct: number;
}

/** The rows of the published table, by distance. */
export const RACE_POWER_TABLE: ReadonlyArray<RacePowerRow> = [
  { distanceM: 800, tenKmPowerPct: 128.5 },
  { distanceM: 1600, tenKmPowerPct: 116 },
  { distanceM: 3000, tenKmPowerPct: 109.4 },
  { distanceM: 4000, tenKmPowerPct: 106.1 },
  { distanceM: 5000, tenKmPowerPct: 103.8 },
  { distanceM: 10_000, tenKmPowerPct: 100 },
  { distanceM: 21_100, tenKmPowerPct: 94.6 },
  { distanceM: 42_200, tenKmPowerPct: 89.9 },
];

/**
 * The race power for a distance as a share of the 10 km race power, on
 * straight lines between the rows. Outside the table, the share of the first
 * or the last row.
 */
export const tenKmPowerShare = (distanceM: number): number => {
  let low = RACE_POWER_TABLE[0];
  for (const high of RACE_POWER_TABLE) {
    if (low === undefined || distanceM <= high.distanceM) {
      const from = low ?? high;
      const span = high.distanceM - from.distanceM;
      const part = span > 0 ? Math.max(0, distanceM - from.distanceM) / span : 0;
      return (from.tenKmPowerPct + part * (high.tenKmPowerPct - from.tenKmPowerPct)) / 100;
    }
    low = high;
  }
  return (low?.tenKmPowerPct ?? 100) / 100;
};

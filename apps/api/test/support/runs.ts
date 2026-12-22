/** Synthetic runs for store and route tests. */
import type { RecordRunInput } from "../../src/userStore/schema.ts";

/** A 30 minute run at 270 W whose power curve gives a critical power of 270 W. */
export const runInput = (
  id: string,
  startedAt: string,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput => ({
  id,
  sourceId: `test:${id}`,
  filename: `${id}.fit`,
  startedAt: Date.parse(startedAt),
  durationSec: 1800,
  distanceM: 6000,
  averagePowerW: 270,
  maxPowerW: 320,
  averageHeartRateBpm: 152,
  maxHeartRateBpm: 171,
  averageSpeedMps: 3.33,
  averageCadenceSpm: 176,
  elevationGainM: 10,
  strydCpWatts: null,
  signature64: { paceSecPerKm: [300], heartRateBpm: [152] },
  bestPowers: [
    { durationSec: 120, watts: 270 + 15_000 / 120 },
    { durationSec: 300, watts: 270 + 15_000 / 300 },
    { durationSec: 600, watts: 270 + 15_000 / 600 },
    { durationSec: 900, watts: 270 + 15_000 / 900 },
  ],
  bestEfforts: [
    {
      distanceM: 1000,
      runId: id,
      elapsedSeconds: 280,
      date: "2000-01-01",
      avgPower: 270,
      avgHr: 152,
    },
  ],
  powerW: Array.from({ length: 1800 }, () => 270),
  sampleObjectKey: `user-1/runs/${id}/samples.bin`,
  sampleSha256: `samples-${id}`,
  originalObjectKey: `user-1/runs/${id}/original.fit`,
  originalSha256: `original-${id}`,
  ...overrides,
});

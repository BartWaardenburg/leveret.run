import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  classifyPowerZone,
  computePowerZones,
  computeTimeInZones,
  POWER_ZONES_MODEL_VERSION,
} from "../src/zones.ts";

describe("power zones and time-in-zone", () => {
  it("computes the five CP-anchored power zone boundaries", () => {
    const zones = computePowerZones(300);
    expect(Arr.map(zones, (z) => [z.id, z.minWatts, z.maxWatts])).toEqual([
      ["Z1", 0, 225],
      ["Z2", 225, 255],
      ["Z3", 255, 279],
      ["Z4", 279, 300],
      ["Z5", 300, null],
    ]);
  });

  it("classifies exact boundary values deterministically", () => {
    const cp = 200;
    expect(classifyPowerZone(149.9, cp)).toBe("Z1");
    expect(classifyPowerZone(150, cp)).toBe("Z2");
    expect(classifyPowerZone(170, cp)).toBe("Z3");
    expect(classifyPowerZone(186, cp)).toBe("Z4");
    expect(classifyPowerZone(200, cp)).toBe("Z4");
    expect(classifyPowerZone(200.1, cp)).toBe("Z5");
    expect(classifyPowerZone(0, cp)).toBeNull();
    expect(classifyPowerZone(-5, cp)).toBeNull();
    expect(classifyPowerZone(Number.NaN, cp)).toBeNull();
  });

  it("counts time in each zone while filtering nulls, zeros, NaNs, and spikes", () => {
    const stream: ReadonlyArray<number | null> = [
      null,
      0,
      Number.NaN,
      -20,
      4000,
      200, // Z1 (< 225)
      225, // Z2 (225-255)
      250, // Z2
      260, // Z3 (255-279)
      290, // Z4 (279-300)
      300, // Z4 (100% CP)
      330, // Z5 (> 300)
      350, // Z5
    ];

    const result = computeTimeInZones(stream, 300);
    expect(result).not.toBeNull();
    expect(result?.modelVersion).toBe(POWER_ZONES_MODEL_VERSION);
    expect(result?.totalValidSeconds).toBe(8);
    expect(Arr.map(result?.zones ?? [], (z) => z.seconds)).toEqual([1, 2, 1, 2, 2]);
    expect(Arr.map(result?.zones ?? [], (z) => z.pct)).toEqual([12.5, 25, 12.5, 25, 25]);
  });

  it("returns empty zones or null for invalid CP values", () => {
    expect(computePowerZones(0)).toEqual([]);
    expect(computePowerZones(-100)).toEqual([]);
    expect(computePowerZones(Number.NaN)).toEqual([]);
    expect(computeTimeInZones([250, 260], 0)).toBeNull();
    expect(computeTimeInZones([250, 260], Number.NaN)).toBeNull();
  });
});

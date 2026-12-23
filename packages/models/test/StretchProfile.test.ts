import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { stretchProfile, stretchTerrain } from "../src/StretchProfile.ts";

/** A run of 1 sample per second at 5 m/s with the altitude of `altitudeAt` at each distance. */
const run = (seconds: number, altitudeAt: (distanceM: number) => number | null) => {
  const elapsedSec = Arr.makeBy(seconds + 1, (index) => index);
  const distanceM = Arr.map(elapsedSec, (second) => second * 5);
  return { elapsedSec, distanceM, altitudeM: Arr.map(distanceM, altitudeAt) };
};

describe("stretchProfile", () => {
  it("gives the heights of the range from its own start", () => {
    const profile = stretchProfile(
      run(400, (distanceM) => distanceM / 20),
      { startSec: 100, endSec: 300 },
    );
    expect(profile?.distanceM[0]).toBe(0);
    expect(profile?.distanceM.at(-1)).toBe(1000);
    expect(profile?.elevationM[0]).toBe(25);
    expect(profile?.elevationM.at(-1)).toBe(75);
    expect(profile?.elevationM).toHaveLength(profile?.distanceM.length ?? 0);
  });

  it("keeps the noise of a barometer out of the grade of a flat part", () => {
    const profile = stretchProfile(
      run(400, (distanceM) => (distanceM % 10 === 0 ? 3 : 3.4)),
      { startSec: 0, endSec: 400 },
    );
    const heights = profile?.elevationM ?? [];
    const inside = heights.slice(1, -1);
    expect(inside.length).toBeGreaterThan(50);
    expect(Math.max(...inside) - Math.min(...inside)).toBeLessThanOrEqual(0.1);
  });

  it("holds at most 101 samples for a long stretch", () => {
    const profile = stretchProfile(
      run(4000, () => 12),
      { startSec: 0, endSec: 4000 },
    );
    expect(profile?.distanceM).toHaveLength(101);
    expect(new Set(profile?.elevationM)).toEqual(new Set([12]));
  });

  it.each([
    ["no altitude", run(200, () => null)],
    ["one altitude", run(200, (distanceM) => (distanceM === 500 ? 4 : null))],
    [
      "a long gap in the middle",
      run(200, (distanceM) => (distanceM > 300 && distanceM < 600 ? null : 4)),
    ],
    ["no altitude at its end", run(200, (distanceM) => (distanceM > 700 ? null : 4))],
    ["no way", { elapsedSec: [0, 1, 2], distanceM: [0, 0, 0], altitudeM: [1, 2, 3] }],
    ["no altitude in its first 100 m", run(200, (distanceM) => (distanceM < 100 ? null : 4))],
    ["no altitude in its last 100 m", run(200, (distanceM) => (distanceM > 900 ? null : 4))],
    ["no distance", { elapsedSec: [0, 1], distanceM: [null, null], altitudeM: [1, 2] }],
    ["no sample", { elapsedSec: [], distanceM: [], altitudeM: [] }],
  ])("is unknown for a range with %s", (_, columns) => {
    expect(stretchProfile(columns, { startSec: 0, endSec: 200 })).toBeNull();
  });

  it("bridges a short gap", () => {
    const profile = stretchProfile(
      run(200, (distanceM) => (distanceM > 300 && distanceM < 340 ? null : distanceM / 10)),
      { startSec: 0, endSec: 200 },
    );
    expect(profile?.elevationM.at(-1)).toBe(100);
  });

  it("keeps the grade of a constant climb through a gap", () => {
    const profile = stretchProfile(
      run(200, (distanceM) => (distanceM > 400 && distanceM < 500 ? null : distanceM / 20)),
      { startSec: 0, endSec: 200 },
    );
    const { distanceM = [], elevationM = [] } = profile ?? {};
    const grades = Arr.map(Arr.range(1, distanceM.length - 1), (index) => {
      const rise = (elevationM[index] ?? 0) - (elevationM[index - 1] ?? 0);
      return (rise / ((distanceM[index] ?? 0) - (distanceM[index - 1] ?? 0))) * 100;
    });
    expect(grades).toHaveLength(50);
    for (const grade of grades) {
      expect(grade).toBeCloseTo(5, 6);
    }
  });

  it("keeps each height at its own distance when the first altitude is late", () => {
    const profile = stretchProfile(
      run(200, (distanceM) => (distanceM < 15 ? null : distanceM / 5)),
      { startSec: 0, endSec: 200 },
    );
    expect(profile?.distanceM[0]).toBe(15);
    expect(profile?.elevationM[0]).toBe(3);
    expect(profile?.distanceM.at(-1)).toBe(1000);
    expect(profile?.elevationM.at(-1)).toBe(200);
  });
});

describe("stretchTerrain", () => {
  it.each([
    ["climb", { avgGradePct: 1, elevationGainM: 10, distanceM: 1000 }],
    ["climb", { avgGradePct: 4, elevationGainM: 48, distanceM: 1200 }],
    ["descent", { avgGradePct: -1, elevationGainM: 0, distanceM: 1000 }],
    ["flat", { avgGradePct: 0.9, elevationGainM: 9, distanceM: 1000 }],
    ["flat", { avgGradePct: -0.9, elevationGainM: 0, distanceM: 1000 }],
    ["rolling", { avgGradePct: 0, elevationGainM: 10, distanceM: 1000 }],
    [null, { avgGradePct: 0, elevationGainM: 12, distanceM: 0 }],
    [null, { avgGradePct: 4, elevationGainM: 12, distanceM: 0 }],
  ] as const)("is %s for %o", (terrain, stretch) => {
    expect(stretchTerrain(stretch)).toBe(terrain);
  });
});

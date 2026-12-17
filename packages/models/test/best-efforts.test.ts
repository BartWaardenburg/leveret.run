import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  BEST_EFFORTS_ALL_TIME_LIMIT,
  BEST_EFFORTS_MODEL_VERSION,
  BEST_EFFORTS_PER_YEAR_LIMIT,
  computeBestEfforts,
  extractRunBestEfforts,
  rankBestEfforts,
  STANDARD_EFFORT_DISTANCES_M,
} from "../src/bestEfforts.ts";

const makeConstantSpeedRun = (
  runId: string,
  date: string,
  durationSec: number,
  speedMps: number,
  powerW = 280,
  hrBpm = 160,
) => {
  const elapsedSec: Array<number> = [];
  const distanceM: Array<number> = [];
  const power: Array<number> = [];
  const hr: Array<number> = [];
  for (let t = 0; t <= durationSec; t += 1) {
    elapsedSec.push(t);
    distanceM.push(t * speedMps);
    power.push(powerW);
    hr.push(hrBpm);
  }
  return { runId, date, elapsedSec, distanceM, powerW: power, heartRateBpm: hr };
};

describe("best efforts model", () => {
  it("extracts fastest 1k segment inside a variable-pace run with power and HR averages", () => {
    const elapsedSec: Array<number> = [];
    const distanceM: Array<number> = [];
    const powerW: Array<number | null> = [];
    const heartRateBpm: Array<number | null> = [];

    let dist = 0;
    for (let t = 0; t <= 600; t += 1) {
      elapsedSec.push(t);
      distanceM.push(dist);
      // Fast 1k surge between t=200 and t=400 at 5.0 m/s (200s for 1000m).
      if (t >= 200 && t < 400) {
        dist += 5.0;
        powerW.push(340);
        heartRateBpm.push(175);
      } else {
        dist += 3.0;
        powerW.push(220);
        heartRateBpm.push(140);
      }
    }

    const efforts = extractRunBestEfforts({
      runId: "run-surge",
      date: "2026-05-10",
      elapsedSec,
      distanceM,
      powerW,
      heartRateBpm,
    });

    expect(efforts).toHaveLength(1);
    expect(efforts[0]?.distanceM).toBe(1000);
    expect(efforts[0]?.elapsedSeconds).toBeCloseTo(200, 4);
    expect(efforts[0]?.avgPower).toBeCloseTo(340, 0);
    expect(efforts[0]?.avgHr).toBeCloseTo(175, 0);
  });

  it("extracts all five standard distances on a half-marathon run", () => {
    // 5.0 m/s for 4300s = 21,500m (> 21,097m).
    const run = makeConstantSpeedRun("hm-1", "2026-04-12", 4300, 5.0, 290, 168);
    const efforts = extractRunBestEfforts(run);

    expect(Arr.map(efforts, (e) => e.distanceM)).toEqual(STANDARD_EFFORT_DISTANCES_M);
    expect(efforts[0]?.elapsedSeconds).toBeCloseTo(200, 4);
    expect(efforts[1]?.elapsedSeconds).toBeCloseTo(1000, 4);
    expect(efforts[2]?.elapsedSeconds).toBeCloseTo(2000, 4);
    expect(efforts[3]?.elapsedSeconds).toBeCloseTo(3000, 4);
    expect(efforts[4]?.elapsedSeconds).toBeCloseTo(21097 / 5.0, 4);
  });

  it("returns all-time top 3 and per-year top 5 sorted fastest first", () => {
    const runs = [
      makeConstantSpeedRun("r-2025-1", "2025-01-10", 400, 4.0),
      makeConstantSpeedRun("r-2025-2", "2025-02-10", 400, 4.2),
      makeConstantSpeedRun("r-2025-3", "2025-03-10", 400, 4.4),
      makeConstantSpeedRun("r-2025-4", "2025-04-10", 400, 4.6),
      makeConstantSpeedRun("r-2025-5", "2025-05-10", 400, 4.8),
      makeConstantSpeedRun("r-2025-6", "2025-06-10", 400, 5.0),
      makeConstantSpeedRun("r-2026-1", "2026-01-10", 400, 5.2),
      makeConstantSpeedRun("r-2026-2", "2026-02-10", 400, 4.9),
    ];

    const report = computeBestEfforts(runs);
    expect(report.modelVersion).toBe(BEST_EFFORTS_MODEL_VERSION);

    const oneKm = Option.getOrUndefined(
      Arr.findFirst(report.distances, (d) => d.distanceM === 1000),
    );
    expect(oneKm).toBeDefined();
    expect(oneKm?.allTime).toHaveLength(BEST_EFFORTS_ALL_TIME_LIMIT);
    expect(Arr.map(oneKm?.allTime ?? [], (e) => e.runId)).toEqual([
      "r-2026-1",
      "r-2025-6",
      "r-2026-2",
    ]);

    expect(oneKm?.byYear["2025"]).toHaveLength(BEST_EFFORTS_PER_YEAR_LIMIT);
    expect(Arr.map(oneKm?.byYear["2025"] ?? [], (e) => e.runId)).toEqual([
      "r-2025-6",
      "r-2025-5",
      "r-2025-4",
      "r-2025-3",
      "r-2025-2",
    ]);
    expect(Arr.map(oneKm?.byYear["2026"] ?? [], (e) => e.runId)).toEqual(["r-2026-1", "r-2026-2"]);
  });

  it("handles short runs, sensor gaps, NaN, zero HR, and invalid entries safely", () => {
    const shortRun = makeConstantSpeedRun("short", "2026-06-01", 100, 3.0);
    expect(extractRunBestEfforts(shortRun)).toEqual([]);

    const gappy = extractRunBestEfforts({
      runId: "gappy",
      date: "2026-06-02",
      elapsedSec: [0, 100, 150, 200, 250],
      distanceM: [0, null, Number.NaN, 500, 1000],
      powerW: [Number.NaN, 250, null, 300, -10],
      heartRateBpm: [0, null, 150, 160, Number.NaN],
    });
    expect(gappy).toHaveLength(1);
    expect(gappy[0]?.elapsedSeconds).toBeCloseTo(250, 4);
    expect(gappy[0]?.avgPower).toBeCloseTo(300, 4);
    expect(gappy[0]?.avgHr).toBeCloseTo(160, 4);

    const ranked = rankBestEfforts([
      {
        distanceM: 1000,
        runId: "",
        elapsedSeconds: 200,
        date: "2026-01-01",
        avgPower: null,
        avgHr: null,
      },
      {
        distanceM: 1000,
        runId: "bad-time",
        elapsedSeconds: Number.NaN,
        date: "2026-01-01",
        avgPower: null,
        avgHr: null,
      },
      {
        distanceM: 1000,
        runId: "bad-date",
        elapsedSeconds: 200,
        date: "not-a-date",
        avgPower: null,
        avgHr: null,
      },
    ]);
    expect(ranked.distances[0]?.allTime).toEqual([]);
  });
});

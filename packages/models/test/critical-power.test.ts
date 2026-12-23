import { describe, expect, it } from "@effect/vitest";
import {
  CRITICAL_POWER_MAX_STANDARD_ERROR_PCT,
  CRITICAL_POWER_MODEL_VERSION,
  fitCriticalPower,
  fitCriticalPowerFromWindow,
  type DatedPowerCurve,
} from "../src/CriticalPower.ts";
import { computePowerCurve, type PowerCurvePoint } from "../src/PowerCurve.ts";

const makeSyntheticEfforts = (
  cpWatts: number,
  wPrimeJoules: number,
  durationsSeconds: ReadonlyArray<number>,
): ReadonlyArray<PowerCurvePoint> => {
  const points: Array<PowerCurvePoint> = [];
  for (let i = 0; i < durationsSeconds.length; i += 1) {
    const durationSeconds = durationsSeconds[i];
    if (durationSeconds !== undefined) {
      points.push({
        durationSeconds,
        watts: cpWatts + wPrimeJoules / durationSeconds,
      });
    }
  }
  return points;
};

describe("critical power model", () => {
  it("recovers known CP and W' within 0.1% on synthetic curves", () => {
    const trueCp = 300;
    const trueWPrime = 18000;
    const efforts = makeSyntheticEfforts(trueCp, trueWPrime, [120, 180, 300, 480, 600, 900]);

    const result = fitCriticalPower(efforts);
    expect(result.status).toBe("fitted");
    if (result.status !== "fitted") {
      return;
    }

    expect(result.modelVersion).toBe(CRITICAL_POWER_MODEL_VERSION);
    expect(Math.abs(result.cpWatts - trueCp) / trueCp).toBeLessThan(0.001);
    expect(Math.abs(result.wPrimeJoules - trueWPrime) / trueWPrime).toBeLessThan(0.001);
    expect(result.standardErrorPct).toBeLessThan(0.001);
    expect(result.effortCount).toBe(6);
  });

  it("refuses a fit when fewer than 3 efforts exist in [120, 900] seconds", () => {
    const sparse: ReadonlyArray<PowerCurvePoint> = [
      { durationSeconds: 60, watts: 520 },
      { durationSeconds: 180, watts: 400 },
      { durationSeconds: 600, watts: 330 },
      { durationSeconds: 1200, watts: 305 },
    ];
    const result = fitCriticalPower(sparse);
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient") {
      return;
    }
    expect(result.reason).toBe("too-few-efforts");
    expect(result.effortCount).toBe(2);
  });

  it("refuses a fit when standard error exceeds 5%", () => {
    const noisy: ReadonlyArray<PowerCurvePoint> = [
      { durationSeconds: 120, watts: 450 },
      { durationSeconds: 240, watts: 310 },
      { durationSeconds: 420, watts: 410 },
      { durationSeconds: 600, watts: 270 },
      { durationSeconds: 900, watts: 350 },
    ];
    const result = fitCriticalPower(noisy);
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient") {
      return;
    }
    expect(result.reason).toBe("standard-error-too-high");
    expect(result.standardErrorPct).not.toBeNull();
    expect(result.standardErrorPct ?? 0).toBeGreaterThan(CRITICAL_POWER_MAX_STANDARD_ERROR_PCT);
  });

  it("reads the efforts from 2 to 15 minutes, both included", () => {
    const durations = [120, 300, 900];
    const outside = [
      { durationSeconds: 119, watts: 900 },
      { durationSeconds: 901, watts: 900 },
    ];
    const result = fitCriticalPower([...makeSyntheticEfforts(280, 15_000, durations), ...outside]);
    expect(result).toMatchObject({ status: "fitted", effortCount: 3 });
    expect(result.status === "fitted" ? result.cpWatts : 0).toBeCloseTo(280, 6);
  });

  it("accepts a standard error just below 5 % and refuses one just above it", () => {
    const withNoise = (noiseWatts: number) => {
      const efforts: Array<PowerCurvePoint> = [];
      for (const [index, point] of makeSyntheticEfforts(
        280,
        15_000,
        [120, 240, 420, 600, 900],
      ).entries()) {
        efforts.push({
          ...point,
          watts: point.watts + (index % 2 === 0 ? noiseWatts : -noiseWatts),
        });
      }
      return fitCriticalPower(efforts);
    };
    const accepted = withNoise(14);
    const refused = withNoise(15);
    expect([accepted.status, refused.status]).toEqual(["fitted", "insufficient"]);
    expect(accepted.standardErrorPct).toBeCloseTo(4.68, 2);
    expect(refused.standardErrorPct).toBeCloseTo(5.02, 2);
  });

  it("refuses a W' below 1 kJ, which only easy runs give", () => {
    const statusOf = (wPrimeJoules: number): string =>
      fitCriticalPower(makeSyntheticEfforts(220, wPrimeJoules, [120, 300, 900])).status;
    expect([statusOf(990), statusOf(1010)]).toEqual(["insufficient", "fitted"]);
  });

  it("refuses non-physical negative W' fits cleanly", () => {
    const inverted: ReadonlyArray<PowerCurvePoint> = [
      { durationSeconds: 120, watts: 280 },
      { durationSeconds: 300, watts: 300 },
      { durationSeconds: 900, watts: 340 },
    ];
    const result = fitCriticalPower(inverted);
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient") {
      return;
    }
    expect(result.reason).toBe("non-physical-fit");
  });

  it("aggregates best efforts across a 90-day rolling window and excludes stale or future runs", () => {
    const staleRun: DatedPowerCurve = {
      date: "2026-01-01",
      points: makeSyntheticEfforts(400, 25000, [120, 300, 900]),
    };
    const futureRun: DatedPowerCurve = {
      date: "2026-06-02",
      points: makeSyntheticEfforts(420, 25000, [120, 300, 900]),
    };
    const inWindowRun1: DatedPowerCurve = {
      date: "2026-03-10",
      points: [
        { durationSeconds: 120, watts: 280 + 15000 / 120 },
        { durationSeconds: 300, watts: 260 },
      ],
    };
    const inWindowRun2: DatedPowerCurve = {
      date: "2026-05-01",
      points: [
        { durationSeconds: 300, watts: 280 + 15000 / 300 },
        { durationSeconds: 600, watts: 280 + 15000 / 600 },
        { durationSeconds: 900, watts: 280 + 15000 / 900 },
      ],
    };

    const result = fitCriticalPowerFromWindow(
      [staleRun, futureRun, inWindowRun1, inWindowRun2],
      "2026-06-01",
    );
    expect(result.status).toBe("fitted");
    if (result.status !== "fitted") {
      return;
    }
    expect(result.cpWatts).toBeCloseTo(280, 6);
    expect(result.wPrimeJoules).toBeCloseTo(15000, 4);
  });

  it("refuses a steady submaximal easy run as non-physical", () => {
    const steadyEasy = Array.from({ length: 1800 }, () => 220);
    const curve = computePowerCurve(steadyEasy);
    const result = fitCriticalPowerFromWindow(
      [{ date: "2026-05-01", points: curve.points }],
      "2026-05-05",
    );
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient") {
      return;
    }
    expect(result.reason).toBe("non-physical-fit");
  });

  it("merges runs of different lengths on the shared canonical grid without easy runs degrading the fit", () => {
    const hardCurve = computePowerCurve(
      Array.from({ length: 1800 }, (_, i) => (i < 120 ? 450 : i < 360 ? 360 : 320)),
    );
    const easyCurve = computePowerCurve(Array.from({ length: 5400 }, () => 220));
    const hardOnly = fitCriticalPowerFromWindow(
      [{ date: "2026-05-01", points: hardCurve.points }],
      "2026-05-10",
    );
    const withEasy = fitCriticalPowerFromWindow(
      [
        { date: "2026-05-01", points: hardCurve.points },
        { date: "2026-05-05", points: easyCurve.points },
      ],
      "2026-05-10",
    );
    expect(hardOnly.status).toBe("fitted");
    expect(withEasy.status).toBe("fitted");
    if (hardOnly.status !== "fitted" || withEasy.status !== "fitted") {
      return;
    }
    expect(withEasy.cpWatts).toBeCloseTo(hardOnly.cpWatts, 6);
    expect(withEasy.wPrimeJoules).toBeCloseTo(hardOnly.wPrimeJoules, 4);
  });

  it("refuses an invalid asOfDate cleanly", () => {
    const result = fitCriticalPowerFromWindow([], "2026-02-30");
    expect(result.status).toBe("insufficient");
    if (result.status !== "insufficient") {
      return;
    }
    expect(result.reason).toBe("invalid-date");
  });
});

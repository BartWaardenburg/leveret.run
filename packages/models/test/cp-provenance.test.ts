import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  computeCpProvenance,
  CP_PROVENANCE_MODEL_VERSION,
  type DatedRunPowerCurve,
} from "../src/cpProvenance.ts";

describe("critical power provenance", () => {
  it("classifies new, maintained, and dropped efforts across the 90-day window", () => {
    const runs: ReadonlyArray<DatedRunPowerCurve> = [
      {
        runId: "run-expiring",
        date: "2026-01-01",
        points: [{ durationSeconds: 180, watts: 350 }],
      },
      {
        runId: "run-maintained",
        date: "2026-03-01",
        points: [
          { durationSeconds: 120, watts: 270 + 15_000 / 120 },
          { durationSeconds: 300, watts: 270 + 15_000 / 300 },
          { durationSeconds: 720, watts: 270 + 15_000 / 720 },
        ],
      },
      {
        runId: "run-new",
        date: "2026-04-02",
        points: [
          { durationSeconds: 900, watts: 270 + 15_000 / 900 },
          { durationSeconds: 1200, watts: 275 },
        ],
      },
    ];

    // 2026-01-01 is 91 days before 2026-04-02, so it was in the window on 2026-04-01 and drops on 2026-04-02.
    const result = computeCpProvenance(runs, "2026-04-02");

    expect(result.modelVersion).toBe(CP_PROVENANCE_MODEL_VERSION);
    expect(result.mode).toBe("auto");
    expect(result.fit.status).toBe("fitted");
    expect(result.effectiveCpWatts).toBeCloseTo(270, 1);
    expect(result.eligibility).toEqual({
      has3m: true,
      has12m: true,
      has20m: true,
    });

    const byDuration = new Map(
      Arr.map(result.contributingEfforts, (effort) => [effort.durationSeconds, effort]),
    );
    expect(byDuration.get(180)?.role).toBe("dropped");
    expect(byDuration.get(180)?.runId).toBe("run-expiring");
    expect(byDuration.get(300)?.role).toBe("maintained");
    expect(byDuration.get(720)?.role).toBe("maintained");
    expect(byDuration.get(900)?.role).toBe("new");
    expect(byDuration.get(900)?.runId).toBe("run-new");
  });

  it("supports manual CP override while still reporting eligibility and fit provenance", () => {
    const runs: ReadonlyArray<DatedRunPowerCurve> = [
      {
        runId: "short-run",
        date: "2026-05-01",
        points: [{ durationSeconds: 180, watts: 310 }],
      },
    ];

    const result = computeCpProvenance(runs, "2026-05-01", {
      mode: "manual",
      manualCpWatts: 285,
    });

    expect(result.mode).toBe("manual");
    expect(result.manualCpWatts).toBe(285);
    expect(result.effectiveCpWatts).toBe(285);
    expect(result.fit.status).toBe("insufficient");
    expect(result.eligibility).toEqual({
      has3m: true,
      has12m: false,
      has20m: false,
    });
  });

  it("handles invalid dates and empty inputs safely", () => {
    const invalid = computeCpProvenance([], "not-a-date");
    expect(invalid.fit.status).toBe("insufficient");
    expect(invalid.effectiveCpWatts).toBeNull();
    expect(invalid.contributingEfforts).toEqual([]);
    expect(invalid.eligibility).toEqual({
      has3m: false,
      has12m: false,
      has20m: false,
    });
  });
});

import { describe, expect, it } from "@effect/vitest";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import { DEFAULT_ZONE_BOUNDARIES_PCT } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { CP_CHANGE_MIN_W, cpChange } from "../src/app/criticalPower.ts";
import { unitsSample } from "../src/app/units.ts";
import { decodePolyline, elevationGainM } from "@leveret/models/Route";
import { gpxFilename, gpxFromRun, hasGpsTrack, routeFromGpx } from "../src/app/gpx.ts";
import {
  clampRange,
  rangeSummary,
  sampleIndexes,
  stretchDraft,
  stretchFromRange,
} from "../src/app/rangeInspector.ts";
import { boundaryPct, boundaryProblems, boundaryText, customZones } from "../src/app/zoneEditor.ts";
import { sampleSettings } from "./apiFake.ts";

/** A run of 300 one-second samples that climbs north, 0.1 m a second. */
const track = {
  startedAt: Date.UTC(2026, 9, 15, 8, 10, 0),
  name: "Dike & <tower>",
  elapsedSec: Arr.makeBy(300, (index) => index),
  lat: Arr.makeBy(300, (index): number | null => (index === 7 ? null : 52 + index * 0.00003)),
  lon: Arr.makeBy(300, (): number | null => 5),
  altitudeM: Arr.makeBy(300, (index): number | null => (index === 8 ? null : 10 + index / 10)),
};

/** The detail document of the same run, with power, heart rate and distance. */
const detail: RunDetailDocument = {
  version: 1,
  run: {
    id: "run_climb",
    sourceId: "watch:run_climb",
    filename: "climb.lvrr",
    startedAt: track.startedAt,
    durationSec: 300,
    distanceM: 1000,
    averagePowerW: 254,
    maxPowerW: 259,
    averageHeartRateBpm: 140,
    maxHeartRateBpm: 140,
    averageSpeedMps: 3.3,
    averageCadenceSpm: 180,
    elevationGainM: 30,
    strydCpWatts: null,
    signature64: { paceSecPerKm: [], heartRateBpm: [] },
    bestPowers: [],
    changeSeq: 1,
  },
  columns: {
    elapsedSec: track.elapsedSec,
    powerW: Arr.makeBy(300, (index) => (index === 40 ? null : 250 + (index % 10))),
    heartRateBpm: Arr.makeBy(300, () => 140),
    speedMps: Arr.makeBy(300, () => 3.3),
    cadenceSpm: Arr.makeBy(300, () => 180),
    altitudeM: track.altitudeM,
    distanceM: Arr.makeBy(300, (index) => index * 3.3356),
    lat: track.lat,
    lon: track.lon,
  },
};

describe("the GPX export", () => {
  it("writes a GPX 1.1 track that the GPX import reads back to the same route", () => {
    const text = gpxFromRun(track);
    expect(text).not.toBeNull();
    const gpx = text ?? "";
    expect(gpx).toContain('<gpx version="1.1" creator="Leveret"');
    expect(gpx).toContain("<name>Dike &amp; &lt;tower&gt;</name>");
    expect(gpx).toContain("<time>2026-10-15T08:10:00.000Z</time>");
    // The sample without a position has no point; the sample without altitude has no `ele`.
    expect(Str.split("<trkpt ")(gpx).length - 1).toBe(299);
    expect(gpx).toContain('<trkpt lat="52.0002400" lon="5.0000000"><time>');

    const imported = routeFromGpx(gpx, "export.gpx");
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.route.name).toBe("Dike & <tower>");
      expect(imported.route.shape).toBe("point_to_point");
      // 299 steps of 0.00003 degrees of latitude: about 997 m.
      expect(imported.route.distanceM).toBeGreaterThan(990);
      expect(imported.route.distanceM).toBeLessThan(1000);
      // The import counts a climb in steps of 3 m, as for the source samples.
      expect(imported.route.elevationGainM).toBe(Math.round(elevationGainM(track.altitudeM)));
      const outline = decodePolyline(imported.route.polyline);
      expect(outline[0]).toStrictEqual({ lat: 52, lon: 5 });
      expect(outline.at(-1)).toStrictEqual({ lat: 52.00897, lon: 5 });
    }
  });

  it("gives no file for a run without two positions", () => {
    expect(gpxFromRun({ ...track, lat: Arr.makeBy(300, () => null) })).toBeNull();
    expect(
      gpxFromRun({ ...track, lat: [0, 0, 52], lon: [0, 0, 5], elapsedSec: [0, 1, 2] }),
    ).toBeNull();
  });

  it("offers the export only for a track that gives a file", () => {
    const zeros = Arr.makeBy(300, () => 0);
    expect(gpxFromRun({ ...track, lat: zeros, lon: zeros })).toBeNull();
    expect(hasGpsTrack(zeros, zeros)).toBe(false);
    expect(hasGpsTrack([0, 0, 52], [0, 0, 5])).toBe(false);
    expect(hasGpsTrack([null, 91, 52], [5, 5, 5])).toBe(false);
    expect(hasGpsTrack(track.lat, track.lon)).toBe(true);
  });

  it("names the file by the start day and a slug of the run name", () => {
    expect(gpxFilename("Dike & <tower>", track.startedAt)).toBe("2026-10-15-dike-tower.gpx");
    expect(gpxFilename("  ", track.startedAt)).toBe("2026-10-15.gpx");
  });
});

describe("the range inspector", () => {
  it("clamps, orders and rounds a range, and drops a range under one second", () => {
    expect(clampRange(94.4, 18.6, 299)).toStrictEqual({ startSec: 19, endSec: 94 });
    expect(clampRange(-20, 400, 299)).toStrictEqual({ startSec: 0, endSec: 299 });
    expect(clampRange(50, 50.4, 299)).toBeNull();
    expect(clampRange(10, 20, 0)).toBeNull();
    expect(clampRange(Number.NaN, 20, 299)).toBeNull();
  });

  it("finds the samples inside a range", () => {
    expect(sampleIndexes([0, 1, 5, 6, 9], { startSec: 2, endSec: 6 })).toStrictEqual({
      from: 2,
      to: 3,
    });
    expect(sampleIndexes([0, 1, 9], { startSec: 2, endSec: 6 })).toBeNull();
  });

  it("sums the time, distance, power, heart rate, pace, cadence, climb and grade of a range", () => {
    // 7.5 m of climb counts in steps of at least 3 m above the last low point.
    const altitudes = Arr.map(Arr.range(19, 94), (second) => 10 + second / 10);
    const gainM = elevationGainM(altitudes);
    expect(Math.round(gainM)).toBe(6);
    expect(rangeSummary(detail, { startSec: 19, endSec: 94 })).toMatchObject({
      from: 19,
      to: 94,
      durationSec: 75,
      distanceM: expect.closeTo(75 * 3.3356, 6),
      // 250 + (second % 10) over seconds 19 to 94, with the missing sample at 40 left out.
      averagePowerW: expect.closeTo((334 + 75 * 250) / 75, 6),
      averageHeartRateBpm: 140,
      averageCadenceSpm: 180,
      paceSecPerKm: expect.closeTo(75 / ((75 * 3.3356) / 1000), 6),
      elevationGainM: gainM,
      avgGradePct: expect.closeTo((7.5 / (75 * 3.3356)) * 100, 6),
    });
  });

  it("gives no distance, pace or grade for a range whose first sample has no distance", () => {
    // Samples 0 to 29 have no distance: 30 s of distance over 60 s of time doubles the pace.
    const late: RunDetailDocument = {
      ...detail,
      columns: {
        ...detail.columns,
        distanceM: Arr.map(detail.columns.distanceM, (value, index) => (index < 30 ? null : value)),
      },
    };
    const summary = rangeSummary(late, { startSec: 0, endSec: 60 });
    expect(summary).toMatchObject({
      durationSec: 60,
      distanceM: null,
      paceSecPerKm: null,
      avgGradePct: null,
      averageHeartRateBpm: 140,
    });
    expect(summary === null ? null : stretchDraft(summary, "km").distance).toBe("");
    expect(rangeSummary(late, { startSec: 30, endSec: 60 })).toMatchObject({
      distanceM: expect.closeTo(30 * 3.3356, 6),
      paceSecPerKm: expect.closeTo(30 / ((30 * 3.3356) / 1000), 6),
    });
  });

  it("builds the stretch request of a range with the range as the first attempt", () => {
    const summary = rangeSummary(detail, { startSec: 19, endSec: 94 });
    expect(summary).not.toBeNull();
    if (summary === null) {
      return;
    }
    const draft = stretchDraft(summary, "km");
    expect(draft).toStrictEqual({
      unit: "km",
      name: "",
      distance: "0.25",
      elevationGainM: "6",
    });
    expect(stretchFromRange(draft, summary, detail.run)).toStrictEqual({
      ok: false,
      field: "name",
      reason: "Enter a name.",
    });
    expect(
      stretchFromRange({ ...draft, name: "Dike", distance: "0" }, summary, detail.run),
    ).toStrictEqual({
      ok: false,
      field: "distance",
      reason: "Distance must be a positive number of km.",
    });
    expect(
      stretchFromRange({ ...draft, name: "Dike", elevationGainM: "-1" }, summary, detail.run),
    ).toStrictEqual({ ok: false, field: "elevationGainM", reason: "Gain cannot be negative." });
    expect(stretchFromRange({ ...draft, name: " Dike " }, summary, detail.run)).toStrictEqual({
      ok: true,
      request: {
        name: "Dike",
        distanceM: 250,
        elevationGainM: 6,
        avgGradePct: 3,
        attempts: [
          {
            runId: "run_climb",
            date: "2026-10-15",
            elapsedSeconds: 75,
            averagePowerW: 254,
            averageHeartRateBpm: 140,
          },
        ],
      },
    });
  });
});

describe("the stretch of a range without an altitude", () => {
  it("asks for the gain and calculates the grade from it", () => {
    const summary = {
      distanceM: 500,
      elevationGainM: null,
      avgGradePct: null,
      durationSec: 120,
      averagePowerW: null,
      averageHeartRateBpm: null,
    };
    const draft = { ...stretchDraft(summary, "km"), name: "Dike" };
    expect(stretchFromRange(draft, summary, detail.run)).toStrictEqual({
      ok: false,
      field: "elevationGainM",
      reason: "Enter the gain in m.",
    });
    expect(stretchFromRange({ ...draft, elevationGainM: "10" }, summary, detail.run)).toMatchObject(
      { request: { elevationGainM: 10, avgGradePct: 2 } },
    );
  });
});

describe("the CP consent", () => {
  const manual = { ...sampleSettings, cpMode: "manual" as const, manualCpWatts: 288 };
  const fitted = (latestCpWatts: number | null, powerSource?: "pod" | "watch") => ({
    latestCpWatts,
    ...(powerSource === undefined ? {} : { powerSource }),
  });

  it("offers a fitted CP that differs by 3 W or more from the manual CP", () => {
    expect(CP_CHANGE_MIN_W).toBe(3);
    expect(cpChange(manual, fitted(291.4))).toStrictEqual({
      fittedWatts: 291,
      currentWatts: 288,
      deltaWatts: 3,
    });
    expect(cpChange(manual, fitted(283))).toStrictEqual({
      fittedWatts: 283,
      currentWatts: 288,
      deltaWatts: -5,
    });
    expect(cpChange(manual, fitted(290))).toBeNull();
  });

  it("offers nothing in auto mode, without a manual CP, or without a fit", () => {
    expect(cpChange({ ...manual, cpMode: "auto" }, fitted(300))).toBeNull();
    expect(cpChange({ ...manual, manualCpWatts: null }, fitted(300))).toBeNull();
    expect(cpChange(manual, fitted(null))).toBeNull();
    expect(cpChange(null, fitted(300))).toBeNull();
  });

  it("offers nothing when the two values come from two known power sources", () => {
    const pod = { ...manual, manualCpWatts: 300, manualCpSource: "pod" as const };
    const change = { fittedWatts: 270, currentWatts: 300, deltaWatts: -30 };
    expect(cpChange(pod, fitted(270, "watch"))).toBeNull();
    expect(cpChange(pod, fitted(270, "pod"))).toStrictEqual(change);
    expect(cpChange(pod, fitted(270))).toStrictEqual(change);
    expect(cpChange({ ...manual, manualCpWatts: 300 }, fitted(270, "watch"))).toStrictEqual(change);
  });
});

describe("the live units sample", () => {
  it("shows one pace, temperature and power in the chosen units", () => {
    const units = { distanceUnit: "km", tempUnit: "c", powerDisplay: "watts" } as const;
    expect(unitsSample(units, 275)).toBe("5:12 /km, 18 °C, 242 W, 88% CP");
    expect(unitsSample({ ...units, distanceUnit: "mi", tempUnit: "f" }, 275)).toBe(
      "8:22 /mi, 64 °F, 242 W, 88% CP",
    );
    expect(unitsSample({ ...units, powerDisplay: "percent_cp" }, 275)).toBe(
      "5:12 /km, 18 °C, 88% CP, 242 W",
    );
    expect(unitsSample(units, null)).toBe("5:12 /km, 18 °C, 242 W");
  });
});

describe("the zones editor", () => {
  it("accepts the default boundaries", () => {
    expect(boundaryProblems(DEFAULT_ZONE_BOUNDARIES_PCT)).toStrictEqual([null, null, null, null]);
  });

  it("asks for ascending boundaries inside the range of the API", () => {
    expect(boundaryProblems([75, 72, 93, 100])).toStrictEqual([
      "Must be below Z2 to Z3 (72% CP).",
      "Must be above Z1 to Z2 (75% CP).",
      null,
      null,
    ]);
    expect(boundaryProblems([75, 96, 93, 100])).toStrictEqual([
      null,
      "Must be below Z3 to Z4 (93% CP).",
      "Must be above Z2 to Z3 (96% CP).",
      null,
    ]);
    expect(boundaryProblems([75, 75.5, 93, 100])).toStrictEqual([null, null, null, null]);
    expect(boundaryProblems([75, 75, 93, 100])).toStrictEqual([
      "Must be below Z2 to Z3 (75% CP).",
      "Must be above Z1 to Z2 (75% CP).",
      null,
      null,
    ]);
    expect(boundaryProblems([39, 85, null, 131])).toStrictEqual([
      "At least 40% CP.",
      null,
      "Enter a number.",
      "At most 130% CP.",
    ]);
  });

  it("reads and writes a boundary in percent of CP or in watts", () => {
    expect(boundaryPct("220", "watts", 275)).toBe(80);
    expect(boundaryPct("80", "pct", 275)).toBe(80);
    expect(boundaryPct("", "pct", 275)).toBeNull();
    expect(boundaryPct("220", "watts", 0)).toBeNull();
    expect(boundaryText(80, "watts", 275)).toBe("220");
    expect(boundaryText(82.25, "pct", 275)).toBe("82.3");
  });

  it("gives five zones from four boundaries with watts at the CP", () => {
    expect(customZones([70, 82, 92, 102], 300)).toStrictEqual([
      { id: "Z1", name: "Easy", minPct: 0, maxPct: 70, minWatts: 0, maxWatts: 210 },
      { id: "Z2", name: "Steady", minPct: 70, maxPct: 82, minWatts: 210, maxWatts: 246 },
      { id: "Z3", name: "Tempo", minPct: 82, maxPct: 92, minWatts: 246, maxWatts: 276 },
      { id: "Z4", name: "Threshold", minPct: 92, maxPct: 102, minWatts: 276, maxWatts: 306 },
      { id: "Z5", name: "VO2 max", minPct: 102, maxPct: null, minWatts: 306, maxWatts: null },
    ]);
  });
});

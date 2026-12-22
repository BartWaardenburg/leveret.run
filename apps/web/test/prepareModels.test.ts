import type { RunSummary } from "@leveret/contract/Runs";
import type { Workout } from "@leveret/contract/Workout";
import { instantiate, TEMPLATES, THRESHOLD_5X4M_WORKOUT } from "@leveret/workouts";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { decodePolyline, elevationGainM, encodePolyline, routeShape } from "@leveret/models/Route";
import { routeFromGpx } from "../src/app/gpx.ts";
import {
  applyAdaptation,
  newAdaptation,
  parseClock,
  planDiff,
  predictRace,
  raceSplits,
  seasonOf,
  seasonWeeks,
  starterWeeks,
} from "../src/app/plan.ts";
import { TEMPLATE_WORKOUTS } from "../src/app/pages/prepare/workoutEdit.ts";
import {
  applyEdits,
  editsOf,
  hasBalance,
  hasRepeat,
  lowestBalance,
  stripSteps,
  structureLine,
  workLengthUnit,
  workoutSeconds,
  workoutVerdict,
  wPrimeTrace,
} from "../src/app/workoutCatalogue.ts";
import { sampleRun } from "./apiFake.ts";

/** A track point without elevation. */
const at = (lat: number, lon: number) => ({ lat, lon, ele: null });

/** A straight track north from 52.00, one point per 0.001 degree (about 111 m). */
const northward = (count: number) => Arr.makeBy(count, (index) => at(52 + index * 0.001, 5));

describe("the GPX import", () => {
  it("encodes and decodes the reference polyline with five decimals", () => {
    const points = [
      { lat: 38.5, lon: -120.2 },
      { lat: 40.7, lon: -120.95 },
      { lat: 43.252, lon: -126.453 },
    ];
    expect(encodePolyline(points)).toBe("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toStrictEqual(points);
    expect(decodePolyline("not a polyline~~~")).toHaveLength(0);
  });

  it("counts a climb only past 3 m above the last low point, so GPS noise adds nothing", () => {
    expect(elevationGainM([10, 12, 10, 12, 10, 12])).toBe(0);
    expect(elevationGainM([10, 12, 11, 14, 20, 18, 30])).toBe(22);
    expect(elevationGainM([null, 10, null, 20])).toBe(10);
  });

  it("tells a loop, an out-and-back and a point-to-point route apart", () => {
    const out = northward(11);
    const outAndBack = [...out, ...Arr.reverse(out)];
    expect(routeShape(outAndBack, 2220)).toBe("out_and_back");
    const square = [
      ...Arr.makeBy(10, (index) => at(52 + index * 0.001, 5)),
      ...Arr.makeBy(10, (index) => at(52.01, 5 + index * 0.0016)),
      ...Arr.makeBy(10, (index) => at(52.01 - index * 0.001, 5.016)),
      ...Arr.makeBy(11, (index) => at(52, 5.016 - index * 0.0016)),
    ];
    expect(routeShape(square, 4400)).toBe("loop");
    expect(routeShape(northward(20), 2100)).toBe("point_to_point");
    expect(routeShape([], 0)).toBe("point_to_point");
  });

  it("builds a route request from a GPX file and refuses a file without a track", () => {
    const gpx = `<gpx><rte>${Arr.join(
      Arr.makeBy(
        5,
        (index) => `<rtept lat="${52 + index * 0.001}" lon="5"><ele>${index * 4}</ele></rtept>`,
      ),
      "",
    )}</rte></gpx>`;
    const result = routeFromGpx(gpx, "Dike run.gpx");
    expect(result).toMatchObject({
      ok: true,
      route: { name: "Dike run", shape: "point_to_point", elevationGainM: 16 },
    });
    expect(result.ok && Math.abs(result.route.distanceM - 445)).toBeLessThan(5);
    expect(routeFromGpx("<gpx></gpx>", "empty.gpx")).toStrictEqual({
      ok: false,
      reason: "The file has no track.",
    });
  });
  /** Eleven GPX points of one kind from (52, 5) north to (52.01, 5). */
  const gpxLine = (tag: "trkpt" | "rtept"): string =>
    Arr.join(
      Arr.makeBy(
        11,
        (index) => `<${tag} lat="${(52 + index * 0.001).toFixed(3)}" lon="5"></${tag}>`,
      ),
      "",
    );

  it("reads only the track when a GPX file holds a route and a track of one path", () => {
    const gpx = `<gpx><rte>${gpxLine("rtept")}</rte><trk><trkseg>${gpxLine("trkpt")}</trkseg></trk></gpx>`;
    const result = routeFromGpx(gpx, "Both.gpx");
    expect(result).toMatchObject({ ok: true, route: { shape: "point_to_point" } });
    expect(result.ok && Math.abs(result.route.distanceM - 1112)).toBeLessThan(5);
  });

  it("reads the route points when a GPX file has no track", () => {
    const result = routeFromGpx(`<gpx><rte>${gpxLine("rtept")}</rte></gpx>`, "Route only.gpx");
    expect(result).toMatchObject({ ok: true, route: { name: "Route only" } });
    expect(result.ok && Math.abs(result.route.distanceM - 1112)).toBeLessThan(5);
  });
});

/** A run with a speed per watt of `economy` at 250 W. */
const runAt = (id: string, economy: number): RunSummary => ({
  ...sampleRun,
  id,
  averagePowerW: 250,
  averageSpeedMps: 250 * economy,
});

describe("the training plan", () => {
  it("reads h:mm:ss and mm:ss and refuses other text", () => {
    expect(parseClock("1:45:00")).toBe(6300);
    expect(parseClock(" 22:00 ")).toBe(1320);
    expect(parseClock("0:00")).toBeNull();
    expect(parseClock("1:75:00")).toBeNull();
    expect(parseClock("fast")).toBeNull();
  });

  it("predicts a race only with a CP and 3 runs with power, inside its range", () => {
    const runs = [runAt("a", 0.0128), runAt("b", 0.0132), runAt("c", 0.0136)];
    expect(predictRace("half", null, runs)).toBeNull();
    expect(predictRace("half", 280, Arr.take(runs, 2))).toBeNull();
    const prediction = predictRace("half", 280, runs);
    expect(prediction).not.toBeNull();
    if (prediction !== null) {
      expect(prediction.lowSeconds).toBeLessThan(prediction.seconds);
      expect(prediction.seconds).toBeLessThan(prediction.highSeconds);
      expect(prediction.powerWatts).toBeLessThan(280);
      expect(prediction.economy).toBeCloseTo(0.0132, 6);
    }
    const fiveK = predictRace("5k", 280, runs);
    expect(fiveK?.powerWatts ?? 0).toBeGreaterThan(prediction?.powerWatts ?? Infinity);
  });

  it("builds 12 weeks of base, build, peak and taper from the fitness", () => {
    const weeks = seasonWeeks(50);
    expect(weeks).toHaveLength(12);
    expect(weeks[0]).toStrictEqual({
      week: 1,
      phase: "base",
      load: 350,
      isDeload: false,
      isBRace: false,
    });
    expect(weeks[3]?.isDeload).toBe(true);
    expect(weeks[7]?.isDeload).toBe(true);
    expect(Arr.dedupe(Arr.map(weeks, (week) => week.phase))).toStrictEqual([
      "base",
      "build",
      "peak",
      "taper",
    ]);
    expect(seasonWeeks(null)[0]?.load).toBe(280);
  });

  it("changes only the weeks of a plan change and lists them in the diff", () => {
    const weeks = starterWeeks(50, "2026-12-14");
    const before = seasonOf(weeks);
    const vacation = newAdaptation("vacation", "2027-01-11", "vacation");
    const after = seasonOf(applyAdaptation(vacation, weeks));
    expect(before).toStrictEqual(seasonWeeks(50));
    expect(planDiff(before, after)).toStrictEqual([
      { week: 5, phase: "build", before: 402, after: 121 },
      { week: 6, phase: "build", before: 424, after: 360 },
    ]);
    expect(planDiff(before, before)).toStrictEqual([]);
  });

  it("puts the fuel marks of a half marathon at 7 and 14 km", () => {
    const splits = raceSplits("half");
    expect(Arr.map(splits, (split) => split.fuelKm)).toStrictEqual([[], [7], [14], []]);
    expect(Arr.map(splits, (split) => split.share)).toStrictEqual([0.98, 1, 1, 1.02]);
    expect(splits[3]?.toKm).toBe(21.1);
    expect(Arr.flatMap(raceSplits("5k"), (split) => split.fuelKm)).toStrictEqual([]);
  });
});

describe("the workout builder", () => {
  const physiology = { cpWatts: 250, wPrimeJoules: 20_000 };
  const templateOf = (id: string): Workout => Effect.runSync(Effect.orDie(instantiate(id, {})));
  const easy = templateOf("easy");

  it("reads the edits of a catalogue workout and applies new ones", () => {
    expect(editsOf(THRESHOLD_5X4M_WORKOUT)).toStrictEqual({
      reps: 5,
      workLength: 240,
      workPct: 100,
    });
    expect(hasRepeat(THRESHOLD_5X4M_WORKOUT)).toBe(true);
    const edited = applyEdits(THRESHOLD_5X4M_WORKOUT, { reps: 6, workLength: 300, workPct: 105 });
    expect(structureLine(edited)).toBe(
      "10 min warm-up, 6 x 5 min at 103-107% CP, 2 min recovery, 10 min cool-down",
    );
    expect(workoutSeconds(edited)).toBe(600 + 6 * (300 + 120) + 600);
    expect(stripSteps(edited)).toHaveLength(1 + 6 * 2 + 1);
    expect(stripSteps(edited)[1]).toStrictEqual({
      kind: "work",
      seconds: 300,
      label: "Threshold",
      detail: "103-107% CP",
    });
  });

  it("leaves every template and its power bands as they are without an edit", () => {
    expect(TEMPLATE_WORKOUTS).toHaveLength(TEMPLATES.length);
    for (const { workout } of TEMPLATE_WORKOUTS) {
      expect(applyEdits(workout, editsOf(workout))).toStrictEqual(workout);
    }
    expect(stripSteps(applyEdits(easy, editsOf(easy)))).toMatchObject([{ detail: "68-78% CP" }]);
  });

  it("keeps the end and the target of a distance step and of a step without a target", () => {
    const long = templateOf("long");
    expect(workLengthUnit(long)).toStrictEqual({ label: "km", size: 1000 });
    expect(structureLine(applyEdits(long, { ...editsOf(long), workLength: 16_000 }))).toBe(
      "2 km warm-up, 16 km at 74-82% CP, 2 km cool-down",
    );
    const test = templateOf("cp-test");
    expect(editsOf(test)).toStrictEqual({ reps: 1, workLength: 180, workPct: null });
    expect(structureLine(applyEdits(test, { ...editsOf(test), workPct: 110 }))).toBe(
      structureLine(test),
    );
    expect(Arr.map([long, test, THRESHOLD_5X4M_WORKOUT], hasBalance)).toStrictEqual([
      false,
      false,
      true,
    ]);
  });

  it("keeps the band width of a work step when the runner moves its intensity", () => {
    const harder = applyEdits(easy, { ...editsOf(easy), workPct: 80 });
    expect(stripSteps(harder)).toMatchObject([{ detail: "75-85% CP" }]);
  });

  it("keeps the W' balance full on an easy run and ends the trace at the end of the workout", () => {
    const trace = wPrimeTrace(easy, physiology);
    expect(lowestBalance(trace)).toBe(20_000);
    expect(trace[trace.length - 1]).toStrictEqual({ seconds: 2700, joules: 20_000 });
    expect(workoutVerdict(easy, physiology)).toStrictEqual({ ok: true });
  });

  it("refuses a workout whose W' balance runs out and names the step", () => {
    const hard = applyEdits(THRESHOLD_5X4M_WORKOUT, { reps: 5, workLength: 240, workPct: 140 });
    expect(lowestBalance(wPrimeTrace(hard, physiology))).toBeLessThan(0);
    expect(workoutVerdict(hard, physiology)).toMatchObject({ ok: false, stepName: "Threshold" });
  });
});

import type { Workout } from "@leveret/contract/Workout";
import { instantiate, TEMPLATES, THRESHOLD_5X4M_WORKOUT } from "@leveret/workouts";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { decodePolyline, elevationGainM, encodePolyline, routeShape } from "@leveret/models/Route";
import { routeFromGpx } from "../src/app/gpx.ts";
import {
  newAdaptation,
  parseClock,
  planDiff,
  raceSplits,
  seasonOf,
  withAdaptation,
} from "../src/app/plan.ts";
import type { RowField } from "../src/app/pages/prepare/stepFields.ts";
import {
  builtWorkout,
  committed,
  openNew,
  openTemplate,
  TEMPLATE_WORKOUTS,
  withCopy,
  type WorkoutEdit,
} from "../src/app/pages/prepare/workoutEdit.ts";
import { placesOf } from "../src/app/pages/prepare/workoutTree.ts";
import {
  firstRecovery,
  hasBalance,
  lowestBalance,
  stressRange,
  stripSteps,
  structureLine,
  workoutSeconds,
  workoutVerdict,
  timedWorkout,
  wPrimeTrace,
} from "../src/app/workoutCatalogue.ts";
import { blockWeeks } from "./blockWeeks.ts";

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
      reason: "The file has no route. Choose a .gpx file with a track or a route.",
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

describe("the training plan", () => {
  it("reads h:mm:ss and mm:ss and refuses other text", () => {
    expect(parseClock("1:45:00")).toBe(6300);
    expect(parseClock(" 22:00 ")).toBe(1320);
    expect(parseClock("0:00")).toBeNull();
    expect(parseClock("1:75:00")).toBeNull();
    expect(parseClock("fast")).toBeNull();
  });

  it("changes only the weeks of a plan change and lists them in the diff", () => {
    const weeks = blockWeeks("2026-12-14");
    const before = seasonOf(weeks);
    const vacation = newAdaptation("vacation", "2027-01-11", "vacation");
    const after = seasonOf(withAdaptation({ weeks, adaptations: [] }, vacation).weeks);
    expect(planDiff(before, after)).toStrictEqual([
      { week: 5, phase: "build", before: 380, after: 114 },
      { week: 6, phase: "build", before: 400, after: 340 },
    ]);
    expect(planDiff(before, before)).toStrictEqual([]);
  });

  it("puts the fuel marks of a half marathon at 7 and 14 km", () => {
    const splits = raceSplits("half", 21.0975);
    expect(Arr.map(splits, (split) => split.fuelKm)).toStrictEqual([[], [7], [14], []]);
    expect(Arr.map(splits, (split) => split.share)).toStrictEqual([0.98, 1, 1, 1.02]);
    expect(splits[3]?.toKm).toBe(21.0975);
    expect(Arr.flatMap(raceSplits("5k", 5), (split) => split.fuelKm)).toStrictEqual([]);
  });
});

/** The edit of a template that exists. */
const opened = (templateId: string): WorkoutEdit => openTemplate(templateId, 0) ?? openNew(0);

/** The edit after new texts in the fields of its first repeat and its first work step. */
const changedFields = (
  start: WorkoutEdit,
  texts: ReadonlyArray<readonly [RowField, string]>,
): WorkoutEdit =>
  Arr.reduce(texts, start, (edit, [field, text]) => {
    const place = Arr.findFirst(placesOf(edit.tree), ({ node }) =>
      field === "count"
        ? node.type === "repeat"
        : node.type === "step" && node.step.kind === "work",
    );
    const id = place._tag === "Some" ? place.value.node.id : 0;
    return committed(edit, { id, field }, text, "km");
  });

describe("the workout builder", () => {
  const physiology = { cpWatts: 250, wPrimeJoules: 20_000 };

  it("gives back W' in the rests of the 5 x 3 min template, which have no target", () => {
    const reps = Effect.runSync(instantiate("reps-vo2", {}));
    const runner = { cpWatts: 280, wPrimeJoules: 15_000 };
    expect(workoutVerdict(reps, runner)).toStrictEqual({ ok: true });
    // Without the rests, 5 reps at 22.4 W above the CP use 20.2 kJ.
    const low = lowestBalance(wPrimeTrace(reps, runner));
    expect(low).toBeGreaterThan(1000);
    expect(low).toBeLessThan(6000);
    expect(firstRecovery(reps, runner)?.share).toBeGreaterThan(0.15);
  });

  it("checks a distance step above the CP with the speed of the runner", () => {
    const interval: Workout = {
      ...THRESHOLD_5X4M_WORKOUT,
      elements: [
        {
          type: "step",
          kind: "work",
          name: "Fast kilometre",
          end: { type: "meters", meters: 1000 },
          target: { type: "watts", minWatts: 300, maxWatts: 300 },
        },
      ],
    };
    expect(hasBalance(timedWorkout(interval, physiology))).toBe(false);

    // 300 W at 0.0125 m/s per watt is 3.75 m/s, so the step takes 267 s and 13.3 kJ.
    const fast = { ...physiology, speedPerWatt: 0.0125 };
    expect(hasBalance(timedWorkout(interval, fast))).toBe(true);
    expect(workoutVerdict(interval, fast)).toStrictEqual({ ok: true });
    expect(lowestBalance(wPrimeTrace(timedWorkout(interval, fast), fast))).toBeCloseTo(6666.7, 0);

    // The same distance takes a slower runner 417 s, more than the W' of 20 kJ holds.
    const slow = { ...physiology, speedPerWatt: 0.008 };
    expect(workoutVerdict(interval, slow)).toMatchObject({
      ok: false,
      stepName: "Fast kilometre",
    });
  });
  const templateOf = (id: string): Workout => Effect.runSync(Effect.orDie(instantiate(id, {})));
  const easy = templateOf("easy");

  it("puts new values in the words, the time and the strip of a catalogue workout", () => {
    const threshold = opened("reps-threshold");
    const edited = builtWorkout(
      changedFields(threshold, [
        ["count", "6"],
        ["length", "5:00"],
        ["high", "107"],
        ["low", "103"],
      ]),
    );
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
    for (const { id, workout } of TEMPLATE_WORKOUTS) {
      expect(builtWorkout(opened(id))).toStrictEqual(workout);
    }
    expect(stripSteps(builtWorkout(opened("easy")))).toMatchObject([{ detail: "68-78% CP" }]);
  });

  it("keeps the end and the target of a distance step and of a step without a target", () => {
    const long = templateOf("long");
    expect(structureLine(builtWorkout(changedFields(opened("long"), [["length", "16"]])))).toBe(
      "2 km warm-up, 16 km at 74-82% CP, 2 km cool-down",
    );
    const test = templateOf("cp-test");
    expect(structureLine(builtWorkout(changedFields(opened("cp-test"), [["low", "110"]])))).toBe(
      structureLine(test),
    );
    expect(Arr.map([long, test, THRESHOLD_5X4M_WORKOUT], hasBalance)).toStrictEqual([
      false,
      false,
      true,
    ]);
  });

  it("keeps the W' balance full on an easy run and ends the trace at the end of the workout", () => {
    const trace = wPrimeTrace(easy, physiology);
    expect(lowestBalance(trace)).toBe(20_000);
    expect(trace[trace.length - 1]).toStrictEqual({ seconds: 2700, joules: 20_000 });
    expect(workoutVerdict(easy, physiology)).toStrictEqual({ ok: true });
  });

  it("keeps the trace of a very long workout short, with its exact end and floor", () => {
    const easyStep = easy.elements[0];
    const long: Workout = {
      ...easy,
      elements: [
        {
          type: "step",
          kind: "work",
          name: "Hard",
          end: { type: "seconds", seconds: 100 },
          target: { type: "watts", minWatts: 300, maxWatts: 300 },
        },
        ...(easyStep?.type === "step"
          ? [{ ...easyStep, end: { type: "seconds", seconds: 50_000_000 } as const }]
          : []),
      ],
    };
    const trace = wPrimeTrace(long, physiology);
    expect(trace.length).toBeLessThan(2100);
    expect(trace[trace.length - 1]?.seconds).toBe(50_000_100);
    expect(lowestBalance(trace)).toBe(15_000);
  });

  it("gives the stress case of each work band, from the lowest to the highest", () => {
    const threshold = opened("reps-threshold");
    expect(stressRange(builtWorkout(threshold), 250)).toStrictEqual({ low: 275, high: 275 });
    const work = placesOf(threshold.tree)[2]?.node.id ?? 0;
    const mixed = committed(
      withCopy(threshold, work),
      { id: threshold.tree.nextId, field: "high" },
      "120",
      "km",
    );
    expect(stressRange(builtWorkout(mixed), 250)).toStrictEqual({ low: 275, high: 320 });
    expect(stressRange(builtWorkout(openNew(0)), 250)).toBeNull();
  });

  it("refuses a workout whose W' balance runs out and names the step", () => {
    const hard = builtWorkout(changedFields(opened("reps-threshold"), [["low", "138"]]));
    expect(lowestBalance(wPrimeTrace(hard, physiology))).toBeLessThan(0);
    expect(workoutVerdict(hard, physiology)).toMatchObject({ ok: false, stepName: "Threshold" });
  });
});

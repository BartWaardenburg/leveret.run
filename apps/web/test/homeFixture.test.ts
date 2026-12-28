import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  REP_POWERS,
  RUN_SAMPLES,
  RUN_SECONDS,
  RUN_STEPS,
  SAMPLE_SECONDS,
} from "../src/app/pages/home/exampleRun.ts";
import { NOW_SECONDS, PLAN, READOUTS, TARGET } from "../src/app/pages/home/homeFixture.ts";

const sum = (values: ReadonlyArray<number>): number =>
  Arr.reduce(values, 0, (total, value) => total + value);
const mean = (values: ReadonlyArray<number>): number => sum(values) / values.length;

const samplesOf = (start: number, end: number) =>
  RUN_SAMPLES.slice(start / SAMPLE_SECONDS, end / SAMPLE_SECONDS);

/** The metres between two moments of the run. */
const metres = (start: number, end: number): number =>
  sum(Arr.map(samplesOf(start, end), ({ speed }) => speed * SAMPLE_SECONDS));

const reps = Arr.filter(RUN_STEPS, ({ kind }) => kind === "work");
const workSamples = Arr.flatMap(reps, (rep) => samplesOf(rep.startSeconds, rep.endSeconds));

/** The fourth power mean of the 30 second averages. */
const normalisedPower = (): number => {
  const width = 30 / SAMPLE_SECONDS;
  const windows = Arr.makeBy(RUN_SAMPLES.length - width + 1, (from) =>
    mean(Arr.map(RUN_SAMPLES.slice(from, from + width), ({ power }) => power)),
  );
  return mean(Arr.map(windows, (value) => value ** 4)) ** 0.25;
};

describe("the example run of the homepage", () => {
  it("has the steps and the time of the planned workout", () => {
    expect(RUN_SAMPLES).toHaveLength(RUN_SECONDS / SAMPLE_SECONDS);
    expect(Arr.map(PLAN, ({ kind, minutes }) => [kind, minutes * 60])).toStrictEqual(
      Arr.map(RUN_STEPS, (step) => [step.kind, step.endSeconds - step.startSeconds]),
    );
    expect(READOUTS.durationSec).toBe(RUN_SECONDS);
  });

  it("has the power of each rep in its samples", () => {
    expect(
      Arr.map(reps, (rep) =>
        Math.round(mean(Arr.map(samplesOf(rep.startSeconds, rep.endSeconds), (s) => s.power))),
      ),
    ).toStrictEqual(REP_POWERS);
  });

  it("shows readouts that agree with the samples", () => {
    const power = Arr.map(RUN_SAMPLES, (sample) => sample.power);
    expect(Math.round(mean(power))).toBe(READOUTS.averagePowerW);
    expect(Math.round(normalisedPower())).toBe(READOUTS.normalisedPowerW);
    expect(metres(0, RUN_SECONDS) / 1000).toBeCloseTo(READOUTS.distanceM / 1000, 1);
    expect(RUN_SECONDS / (READOUTS.distanceM / 1000)).toBeCloseTo(READOUTS.paceSecPerKm, 0);
    const rates = Arr.map(RUN_SAMPLES, (sample) => sample.heartRate);
    expect(Math.round(mean(rates))).toBe(READOUTS.averageHeartRateBpm);
    expect(Math.max(...rates)).toBe(READOUTS.peakHeartRateBpm);
    expect(Math.round(mean(Arr.map(workSamples, (s) => s.heartRate)))).toBe(
      READOUTS.workHeartRateBpm,
    );
  });

  it("shows the shares of the work time under, in and over the target", () => {
    const share = (test: (watts: number) => boolean): number =>
      Math.round((Arr.filter(workSamples, (s) => test(s.power)).length / workSamples.length) * 100);
    expect({
      under: share((watts) => watts < TARGET.min),
      in: share((watts) => watts >= TARGET.min && watts <= TARGET.max),
      over: share((watts) => watts > TARGET.max),
    }).toStrictEqual(READOUTS.shares);
  });

  it("shows on the watch the values of the samples at that moment", () => {
    const rep = reps[3];
    const now = RUN_SAMPLES[NOW_SECONDS / SAMPLE_SECONDS];
    expect(now?.power).toBe(303);
    expect(now?.heartRate).toBe(174);
    // Pace 3:20 and lap pace 3:24 for a kilometre, 7.21 km, and 1:25 of the rep left.
    expect(Math.round(1000 / (now?.speed ?? 0))).toBe(200);
    const start = rep?.startSeconds ?? 0;
    expect(Math.round(((NOW_SECONDS - start) / metres(start, NOW_SECONDS)) * 1000)).toBe(204);
    expect((metres(0, NOW_SECONDS) / 1000).toFixed(2)).toBe("7.21");
    expect((rep?.endSeconds ?? 0) - NOW_SECONDS).toBe(85);
  });
});

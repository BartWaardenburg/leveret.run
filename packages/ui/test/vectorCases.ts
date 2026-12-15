/**
 * The cases of the shared geometry vectors. Each case holds the input, the
 * frame and the output of one geometry function. `scripts/vectors.ts` writes
 * them to `vectors/`, and `vectors.test.ts` checks the written files.
 */
import * as Arr from "effect/Array";
import { runSignature, type RunSignatureFrame } from "../src/geometry/runSignature.ts";
import { type LaneFrame, type LaneInput, timeSeriesLane } from "../src/geometry/timeSeries.ts";
import {
  type StripStep,
  workoutStrip,
  type WorkoutStripFrame,
} from "../src/geometry/workoutStrip.ts";

/** A case as it is written to a vector file. */
interface VectorCase {
  readonly name: string;
  readonly input: unknown;
  readonly frame: unknown;
  readonly output: unknown;
}

/** One vector file and its cases. */
interface VectorFile {
  readonly file: string;
  readonly cases: ReadonlyArray<VectorCase>;
}

const signatureFrame: RunSignatureFrame = { width: 256, height: 48, barGap: 1, lineGap: 1 };

/** A wave from 0 to 1 over 64 points, with the heart rate behind the pace. */
const wave = (shift: number): ReadonlyArray<number> =>
  Arr.makeBy(64, (index) => Math.round((0.5 + 0.5 * Math.sin((index + shift) / 6)) * 1000) / 1000);

const signatureCases: ReadonlyArray<{
  readonly name: string;
  readonly input: {
    readonly pace: ReadonlyArray<number | null>;
    readonly heartRate: ReadonlyArray<number | null>;
  };
  readonly frame: RunSignatureFrame;
}> = [
  {
    name: "a full signature",
    input: { pace: wave(0), heartRate: wave(-4) },
    frame: signatureFrame,
  },
  {
    name: "missing values draw no bar",
    input: {
      pace: [0.2, null, 0.6, null, 1],
      heartRate: [null, 0.4, null, 0.8],
    },
    frame: signatureFrame,
  },
  {
    name: "values outside 0 to 1 are clamped",
    input: { pace: [-0.5, 0, 1, 1.5], heartRate: [2, -1] },
    frame: signatureFrame,
  },
  {
    name: "a flat signature",
    input: { pace: Arr.replicate(0.5, 64), heartRate: Arr.replicate(0.5, 64) },
    frame: signatureFrame,
  },
  { name: "an empty signature", input: { pace: [], heartRate: [] }, frame: signatureFrame },
  {
    name: "a signature on the watch",
    input: { pace: wave(10), heartRate: wave(6) },
    frame: { width: 160, height: 24, barGap: 0.5, lineGap: 0.5 },
  },
  {
    name: "a frame of zero size",
    input: { pace: [0.5], heartRate: [0.5] },
    frame: { width: 0, height: 0, barGap: 1, lineGap: 1 },
  },
];

const stripFrame: WorkoutStripFrame = { width: 640, height: 24, gap: 2 };

/** 20 min warm-up, 5 x 10 min with 3 min easy, 20 min cool-down. */
const longReps: ReadonlyArray<StripStep> = [
  { kind: "warmUp", seconds: 1200 },
  ...Arr.flatten(
    Arr.makeBy(5, (rep): ReadonlyArray<StripStep> =>
      rep === 4
        ? [{ kind: "work", seconds: 600 }]
        : [
            { kind: "work", seconds: 600 },
            { kind: "recovery", seconds: 180 },
          ],
    ),
  ),
  { kind: "coolDown", seconds: 1200 },
];

const stripCases: ReadonlyArray<{
  readonly name: string;
  readonly input: ReadonlyArray<StripStep>;
  readonly frame: WorkoutStripFrame;
}> = [
  { name: "a workout with reps", input: longReps, frame: stripFrame },
  { name: "one step", input: [{ kind: "work", seconds: 1800 }], frame: stripFrame },
  { name: "no steps", input: [], frame: stripFrame },
  {
    name: "steps without a duration draw no block",
    input: [
      { kind: "warmUp", seconds: 600 },
      { kind: "work", seconds: 0 },
      { kind: "recovery", seconds: -60 },
      { kind: "coolDown", seconds: 300 },
    ],
    frame: stripFrame,
  },
  {
    name: "gaps wider than the strip are dropped",
    input: [
      { kind: "work", seconds: 60 },
      { kind: "recovery", seconds: 60 },
      { kind: "work", seconds: 60 },
    ],
    frame: { width: 3, height: 8, gap: 2 },
  },
  { name: "the strip on the watch", input: longReps, frame: { width: 180, height: 10, gap: 1 } },
];

const laneFrame: LaneFrame = { width: 640, height: 120, yTickCount: 4, xTickCount: 6 };

/** A power trace of one minute with a dropout of the pod. */
const powerWithGap: ReadonlyArray<number | null> = Arr.makeBy(61, (second) =>
  second >= 20 && second < 25 ? null : 240 + ((second * 7) % 30),
);

const laneCases: ReadonlyArray<{
  readonly name: string;
  readonly input: LaneInput;
  readonly frame: LaneFrame;
}> = [
  {
    name: "power with a dropout",
    input: { kind: "power", values: powerWithGap },
    frame: laneFrame,
  },
  {
    name: "heart rate rising",
    input: { kind: "heartRate", values: Arr.makeBy(121, (second) => 120 + Math.floor(second / 4)) },
    frame: laneFrame,
  },
  {
    name: "pace puts the fastest pace at the top",
    input: { kind: "pace", values: [300, 290, 280, 270, 260, 275, 285] },
    frame: laneFrame,
  },
  {
    name: "a flat series",
    input: { kind: "power", values: Arr.replicate(250, 30) },
    frame: laneFrame,
  },
  { name: "one sample", input: { kind: "heartRate", values: [142] }, frame: laneFrame },
  {
    name: "isolated samples between gaps",
    input: { kind: "power", values: [null, 200, null, 210, 220, null, 230] },
    frame: laneFrame,
  },
  { name: "no samples", input: { kind: "power", values: [] }, frame: laneFrame },
  { name: "only gaps", input: { kind: "pace", values: [null, null, null] }, frame: laneFrame },
  {
    name: "one sample a minute over 2 hours",
    input: {
      kind: "power",
      sampleSeconds: 60,
      values: Arr.makeBy(121, (index) => 200 + ((index * 13) % 60)),
    },
    frame: laneFrame,
  },
];

/** The vector files with the output of the TypeScript geometry for each case. */
export const vectorFiles = (): ReadonlyArray<VectorFile> => [
  {
    file: "run-signature.json",
    cases: Arr.map(signatureCases, ({ name, input, frame }) => ({
      name,
      input,
      frame,
      output: runSignature(input, frame),
    })),
  },
  {
    file: "workout-strip.json",
    cases: Arr.map(stripCases, ({ name, input, frame }) => ({
      name,
      input,
      frame,
      output: workoutStrip(input, frame),
    })),
  },
  {
    file: "time-series.json",
    cases: Arr.map(laneCases, ({ name, input, frame }) => ({
      name,
      input,
      frame,
      output: timeSeriesLane(input, frame),
    })),
  },
];

/**
 * The geometry of the workout strip (DESIGN.md): the steps of a workout as
 * blocks on a time axis. The width of a block is its duration.
 *
 * A step with a duration that is missing, zero, negative or not finite draws
 * no block. The boundaries are the x positions between two blocks, where the
 * review draws the step lines through the chart lanes.
 */
import type { StepKind } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import { coordinate, size } from "./number.ts";

/** One compiled step of a workout, with its planned or measured duration. */
export interface StripStep {
  readonly kind: StepKind;
  readonly seconds: number;
}

/** The box of the strip and the space between two blocks. */
export interface WorkoutStripFrame {
  readonly width: number;
  readonly height: number;
  readonly gap: number;
}

/** One block of the strip. `step` is the index of the step in the input. */
export interface StripBlock {
  readonly step: number;
  readonly kind: StepKind;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly x: number;
  readonly width: number;
}

/** The blocks of a strip and the x position of each boundary between two blocks. */
export interface WorkoutStripGeometry {
  readonly width: number;
  readonly height: number;
  readonly totalSeconds: number;
  readonly blocks: ReadonlyArray<StripBlock>;
  readonly boundaries: ReadonlyArray<number>;
}

/** The default frame: the strip above the charts of the review. */
export const defaultStripFrame: WorkoutStripFrame = { width: 640, height: 24, gap: 2 };

interface Timed {
  readonly step: number;
  readonly kind: StepKind;
  readonly seconds: number;
  readonly startSeconds: number;
}

/** The steps with a duration, each with its start time. */
const timed = (steps: ReadonlyArray<StripStep>): ReadonlyArray<Timed> => {
  const done: Array<Timed> = [];
  let startSeconds = 0;
  for (const [step, { kind, seconds: raw }] of steps.entries()) {
    const seconds = size(raw);
    if (seconds > 0) {
      done.push({ step, kind, seconds, startSeconds });
      startSeconds += seconds;
    }
  }
  return done;
};

/** The blocks of a workout strip in a frame. */
export const workoutStrip = (
  steps: ReadonlyArray<StripStep>,
  frame: WorkoutStripFrame = defaultStripFrame,
): WorkoutStripGeometry => {
  const width = size(frame.width);
  const height = size(frame.height);
  const blocks = timed(steps);
  const totalSeconds = Arr.reduce(blocks, 0, (total, block) => total + block.seconds);
  const gaps = Math.max(0, blocks.length - 1);
  const wanted = size(frame.gap);
  const gap = wanted * gaps < width ? wanted : 0;
  const scale = totalSeconds === 0 ? 0 : width / totalSeconds;
  const placed = Arr.map(blocks, (block, order) => {
    const rawStart = block.startSeconds * scale;
    const rawEnd = (block.startSeconds + block.seconds) * scale;
    const leftInset = order === 0 ? 0 : gap / 2;
    const rightInset = order === blocks.length - 1 ? 0 : gap / 2;
    const x = rawStart + leftInset;
    const blockWidth = Math.max(0, rawEnd - rawStart - leftInset - rightInset);
    return {
      step: block.step,
      kind: block.kind,
      startSeconds: coordinate(block.startSeconds),
      endSeconds: coordinate(block.startSeconds + block.seconds),
      x: coordinate(x),
      width: coordinate(blockWidth),
    };
  });
  return {
    width: coordinate(width),
    height: coordinate(height),
    totalSeconds: coordinate(totalSeconds),
    blocks: placed,
    boundaries: Arr.map(Arr.drop(blocks, 1), (block) => coordinate(block.startSeconds * scale)),
  };
};

import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import { type StripStep, workoutStrip } from "../src/geometry/workoutStrip.ts";
import { badNumbers } from "./finite.ts";

const frame = { width: 100, height: 10, gap: 0 };

describe("workoutStrip", () => {
  it("makes the width of each block proportional to its duration", () => {
    const geometry = workoutStrip(
      [
        { kind: "warmUp", seconds: 600 },
        { kind: "work", seconds: 300 },
        { kind: "coolDown", seconds: 300 },
      ],
      { width: 120, height: 10, gap: 0 },
    );
    expect(geometry.totalSeconds).toBe(1200);
    expect(Arr.map(geometry.blocks, (block) => [block.kind, block.x, block.width])).toStrictEqual([
      ["warmUp", 0, 60],
      ["work", 60, 30],
      ["coolDown", 90, 30],
    ]);
    expect(geometry.boundaries).toStrictEqual([60, 90]);
  });

  it("keeps the blocks and the gaps inside the width", () => {
    const geometry = workoutStrip(
      Arr.makeBy(11, (index) => ({
        kind: index % 2 === 0 ? "work" : "recovery",
        seconds: 60 + index,
      })),
      { width: 300, height: 10, gap: 2 },
    );
    const last = geometry.blocks.at(-1);
    expect(last === undefined ? 0 : last.x + last.width).toBeCloseTo(300, 1);
    for (const [left, right] of Arr.zip(geometry.blocks, Arr.drop(geometry.blocks, 1))) {
      expect(right.x - (left.x + left.width)).toBeCloseTo(2, 1);
    }
  });

  it("places each boundary in the middle of its gap", () => {
    const geometry = workoutStrip(
      [
        { kind: "work", seconds: 60 },
        { kind: "recovery", seconds: 60 },
      ],
      { width: 102, height: 10, gap: 2 },
    );
    expect(geometry.boundaries).toStrictEqual([51]);
  });

  it("skips steps with a zero, negative, NaN or infinite duration and keeps the step index", () => {
    const geometry = workoutStrip(
      [
        { kind: "warmUp", seconds: 0 },
        { kind: "work", seconds: -5 },
        { kind: "work", seconds: Number.NaN },
        { kind: "recovery", seconds: Number.POSITIVE_INFINITY },
        { kind: "coolDown", seconds: 60 },
      ],
      frame,
    );
    expect(Arr.map(geometry.blocks, (block) => block.step)).toStrictEqual([4]);
    expect(geometry.blocks[0]?.width).toBe(100);
  });

  it("gives no block and no NaN for an empty workout", () => {
    const geometry = workoutStrip([], frame);
    expect(geometry).toStrictEqual({
      width: 100,
      height: 10,
      totalSeconds: 0,
      blocks: [],
      boundaries: [],
    });
  });

  it("gives one full-width block for one step", () => {
    const geometry = workoutStrip([{ kind: "work", seconds: 1 }], frame);
    expect(geometry.blocks[0]).toMatchObject({ x: 0, width: 100 });
    expect(geometry.boundaries).toStrictEqual([]);
  });

  it("drops the gaps when they do not fit and emits no NaN for a broken frame", () => {
    const rep: StripStep = { kind: "work", seconds: 30 };
    const steps = Arr.replicate(rep, 4);
    expect(workoutStrip(steps, { width: 4, height: 4, gap: 5 }).blocks[1]?.x).toBe(1);
    const broken = workoutStrip(steps, {
      width: Number.NaN,
      height: Number.NEGATIVE_INFINITY,
      gap: Number.NaN,
    });
    expect(badNumbers(broken)).toStrictEqual([]);
  });
});

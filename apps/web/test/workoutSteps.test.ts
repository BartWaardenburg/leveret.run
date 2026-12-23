/** The edits of the steps of a workout: add, copy, move, remove, the fields, and the check before a save. */
import { describe, expect, it } from "@effect/vitest";
import type { WorkoutElement } from "@leveret/contract/Workout";
import * as Arr from "effect/Array";
import {
  builtWorkout,
  committed,
  isEdited,
  openNew,
  openSaved,
  openTemplate,
  reset,
  saveOf,
  saveProblem,
  settled,
  sourceOf,
  type WorkoutEdit,
  withCopy,
  withDraft,
  withEnd,
  withFamily,
  withKind,
  withMove,
  withoutNode,
  withRepeat,
  withStep,
  withTarget,
} from "../src/app/pages/prepare/workoutEdit.ts";

const RUNNER = { cpWatts: 250 };

/** The structure of a workout in short words, such as `warm-up, 5x(work recovery)`. */
const shapeOf = (edit: WorkoutEdit): string =>
  Arr.join(
    Arr.map(builtWorkout(edit).elements, (element: WorkoutElement) =>
      element.type === "step"
        ? element.kind
        : `${element.count}x(${Arr.join(
            Arr.map(element.steps, ({ kind }) => kind),
            " ",
          )})`,
    ),
    ", ",
  );

/** The identifier of the top element at `index`, or of a step in its repeat. */
const idAt = (edit: WorkoutEdit, index: number, inner?: number): number => {
  const node = edit.tree.nodes[index];
  const found = inner === undefined || node?.type !== "repeat" ? node : node.steps[inner];
  return found?.id ?? -1;
};

/** Warm-up, five times work and recovery, and cool-down. */
const threshold = openTemplate("reps-threshold", 0) ?? openNew(0);

const fromScratch = Arr.reduce(
  ["warm-up", "work", "cool-down"] as const,
  openNew(0),
  (edit, kind) => withStep(edit, kind, null),
);

describe("a workout from scratch", () => {
  it("starts without a step, and cannot go in the week before a save", () => {
    const edit = openNew(3);
    expect(builtWorkout(edit).elements).toStrictEqual([]);
    expect(isEdited(edit)).toBe(false);
    expect(sourceOf(edit)).toBeNull();
    expect(saveProblem(edit)).toStrictEqual({ _tag: "NoSteps" });
  });

  it("gets each step at the end, and a name and a family from its structure", () => {
    expect(shapeOf(fromScratch)).toBe("warm-up, work, cool-down");
    expect(builtWorkout(fromScratch)).toMatchObject({ name: "4 min work", family: "easy" });
    const reps = withRepeat(fromScratch);
    expect(shapeOf(reps)).toBe("warm-up, work, cool-down, 5x(work recovery)");
    expect(builtWorkout(reps).family).toBe("reps");
    expect(builtWorkout(withFamily(reps, "test")).family).toBe("test");
    expect(saveProblem(reps)).toBeNull();
  });

  it("is a save without a template and without a revision", () => {
    expect(saveOf(fromScratch, 1, "new-id")).toMatchObject({
      workoutId: "new-id",
      templateId: null,
      revision: null,
      autoName: true,
      workout: { id: "new-id", name: "4 min work" },
    });
  });

  it("is empty again after a reset", () => {
    const again = reset(withFamily(withRepeat(fromScratch), "long"));
    expect(shapeOf(again)).toBe("");
    expect(builtWorkout(withRepeat(again)).family).toBe("reps");
  });
});

describe("the order of the steps", () => {
  it("copies a step next to it, and a repeat with its own steps", () => {
    expect(shapeOf(withCopy(threshold, idAt(threshold, 0)))).toBe(
      "warm-up, warm-up, 5x(work recovery), cool-down",
    );
    const twice = withCopy(threshold, idAt(threshold, 1));
    expect(shapeOf(twice)).toBe("warm-up, 5x(work recovery), 5x(work recovery), cool-down");
    const changed = committed(twice, { id: idAt(twice, 2, 0), field: "length" }, "3", "km");
    expect(builtWorkout(changed).name).toBe("5 x 4 min threshold and 5 x 3 min threshold");
    const ids = Arr.flatMap(twice.tree.nodes, (node) =>
      node.type === "repeat" ? [node.id, ...Arr.map(node.steps, ({ id }) => id)] : [node.id],
    );
    expect(Arr.dedupe(ids)).toHaveLength(ids.length);
  });

  it("copies, moves and removes a step inside its repeat only", () => {
    const work = idAt(threshold, 1, 0);
    expect(shapeOf(withCopy(threshold, work))).toBe("warm-up, 5x(work work recovery), cool-down");
    expect(shapeOf(withMove(threshold, work, 1))).toBe("warm-up, 5x(recovery work), cool-down");
    expect(withMove(threshold, work, -1)).toBe(threshold);
    expect(shapeOf(withoutNode(threshold, work))).toBe("warm-up, 5x(recovery), cool-down");
  });

  it("moves a repeat as one element, and stops at both ends", () => {
    const repeat = idAt(threshold, 1);
    const last = withMove(threshold, repeat, 1);
    expect(shapeOf(last)).toBe("warm-up, cool-down, 5x(work recovery)");
    expect(withMove(last, repeat, 1)).toBe(last);
    expect(isEdited(withMove(last, repeat, -1))).toBe(false);
  });

  it("removes a repeat with its steps", () => {
    expect(shapeOf(withoutNode(threshold, idAt(threshold, 1)))).toBe("warm-up, cool-down");
  });

  it("adds a step to a repeat", () => {
    expect(shapeOf(withStep(threshold, "work", idAt(threshold, 1)))).toBe(
      "warm-up, 5x(work recovery work), cool-down",
    );
  });
});

describe("the fields of a step", () => {
  const work = idAt(threshold, 1, 0);
  const stepOf = (edit: WorkoutEdit) => {
    const repeat = builtWorkout(edit).elements[1];
    return repeat?.type === "repeat" ? repeat.steps[0] : undefined;
  };
  const length = { id: work, field: "length" } as const;
  const low = { id: work, field: "low" } as const;
  const high = { id: work, field: "high" } as const;

  it("reads a time as minutes, as m:ss and as h:mm:ss", () => {
    for (const [text, seconds] of [
      ["3", 180],
      ["4.5", 270],
      ["4,5", 270],
      ["0:45", 45],
      ["1:10:00", 4200],
    ] as const) {
      expect(stepOf(committed(threshold, length, text, "km"))?.end).toStrictEqual({
        type: "seconds",
        seconds,
      });
    }
  });

  it("stores a distance in metres from the unit of the runner", () => {
    const km = committed(withEnd(threshold, work, "meters", "km"), length, "1.2", "km");
    expect(stepOf(km)?.end).toStrictEqual({ type: "meters", meters: 1200 });
    const mi = committed(withEnd(threshold, work, "meters", "mi"), length, "0.5", "mi");
    expect(stepOf(mi)?.end).toStrictEqual({ type: "meters", meters: 805 });
    expect(stepOf(withEnd(threshold, work, "button", "km"))?.end).toStrictEqual({ type: "button" });
  });

  it("changes one edge of a target, and takes the other edge along when they cross", () => {
    expect(stepOf(committed(threshold, high, "106.5", "km"))?.target).toStrictEqual({
      type: "percentCp",
      lowPct: 98,
      highPct: 106.5,
    });
    expect(stepOf(committed(threshold, low, "110", "km"))?.target).toStrictEqual({
      type: "percentCp",
      lowPct: 110,
      highPct: 114,
    });
  });

  it("keeps the power when the unit goes from percent of CP to watts and back", () => {
    const watts = withTarget(threshold, work, "watts", RUNNER, "km");
    expect(stepOf(watts)?.target).toStrictEqual({ type: "watts", minWatts: 245, maxWatts: 255 });
    expect(stepOf(withTarget(watts, work, "percentCp", RUNNER, "km"))?.target).toStrictEqual({
      type: "percentCp",
      lowPct: 98,
      highPct: 102,
    });
    expect(stepOf(withTarget(watts, work, "none", RUNNER, "km"))?.target).toStrictEqual({
      type: "none",
    });
  });

  it("reads a pace in the unit of the runner and stores it for a kilometre", () => {
    const pace = withTarget(threshold, work, "paceSecPerKm", RUNNER, "mi");
    const typed = committed(committed(pace, high, "8:30", "mi"), low, "8:00", "mi");
    const target = stepOf(typed)?.target;
    expect(target?.type === "paceSecPerKm" && target.minSecondsPerKm).toBeCloseTo(298.26, 2);
    expect(target?.type === "paceSecPerKm" && target.maxSecondsPerKm).toBeCloseTo(316.9, 2);
  });

  it("gives a heart rate target in whole beats", () => {
    const heart = withTarget(threshold, work, "heartRateBpm", RUNNER, "km");
    const typed = committed(committed(heart, high, "172", "km"), low, "165.4", "km");
    expect(stepOf(typed)?.target).toStrictEqual({ type: "heartRateBpm", minBpm: 165, maxBpm: 172 });
  });

  it("changes the kind and the name of a step, and keeps its length and its target", () => {
    expect(stepOf(withKind(threshold, work, "recovery"))).toMatchObject({
      kind: "recovery",
      name: "Recovery",
      end: { type: "seconds", seconds: 240 },
      target: { type: "percentCp", lowPct: 98, highPct: 102 },
    });
    expect(stepOf(withKind(threshold, work, "work"))?.name).toBe("Threshold");
  });
});

describe("the check before a save", () => {
  const work = idAt(threshold, 1, 0);
  const repeat = idAt(threshold, 1);

  it("refuses a repeat without a step", () => {
    const empty = withoutNode(withoutNode(threshold, work), idAt(threshold, 1, 1));
    expect(shapeOf(empty)).toBe("warm-up, 5x(), cool-down");
    expect(saveProblem(empty)).toStrictEqual({ _tag: "EmptyRepeat", id: repeat });
  });

  it("refuses a repeat count outside 1 to 100 and keeps the text of the runner", () => {
    for (const text of ["0", "101", "2.5", ""]) {
      const edit = committed(threshold, { id: repeat, field: "count" }, text, "km");
      expect(saveProblem(edit)).toStrictEqual({ _tag: "Field", id: repeat, field: "count" });
      expect(edit.drafts).toMatchObject([{ text, settled: true }]);
      expect(shapeOf(edit)).toBe(shapeOf(threshold));
    }
    const good = committed(threshold, { id: repeat, field: "count" }, "99", "km");
    expect(saveProblem(good)).toBeNull();
  });

  it("refuses a target and a length outside their limits", () => {
    for (const [field, text] of [
      ["low", "5"],
      ["high", "501"],
      ["length", "0:00"],
      ["length", "soon"],
      ["length", "25:00:00"],
    ] as const) {
      const edit = committed(threshold, { id: work, field }, text, "km");
      expect(saveProblem(edit)).toStrictEqual({ _tag: "Field", id: work, field });
    }
  });

  it("forgets the wrong text of a field that goes away", () => {
    const wrong = committed(threshold, { id: work, field: "low" }, "5", "km");
    expect(saveProblem(withoutNode(wrong, work))).toBeNull();
    expect(saveProblem(withoutNode(wrong, repeat))).toBeNull();
    expect(saveProblem(withTarget(wrong, work, "none", RUNNER, "km"))).toBeNull();
    expect(saveProblem(committed(wrong, { id: work, field: "low" }, "90", "km"))).toBeNull();
  });

  it("takes the text that the runner did not leave yet", () => {
    const typing = withDraft(threshold, { id: repeat, field: "count" }, "7");
    expect(saveProblem(typing)).toBeNull();
    expect(shapeOf(settled(typing, "km"))).toBe("warm-up, 7x(work recovery), cool-down");
  });

  it("refuses more steps than the server stores", () => {
    const many = committed(withCopy(threshold, work), { id: repeat, field: "count" }, "100", "km");
    expect(saveProblem(many)).toStrictEqual({
      _tag: "Extent",
      text: "A workout has at most 200 steps after the repeats.",
    });
    const long = Arr.reduce(Arr.range(1, 51), openNew(0), (edit) => withStep(edit, "work", null));
    expect(saveProblem(long)).toStrictEqual({
      _tag: "Extent",
      text: "A workout has at most 50 elements.",
    });
  });

  it("keeps the steps of a saved workout as they are without an edit", () => {
    const workout = { ...builtWorkout(threshold), id: "saved" };
    const saved = openSaved(
      {
        id: "saved",
        workout,
        autoName: true,
        revision: 1,
        updatedAt: 1_797_000_000_000,
        deleted: false,
        changeSeq: 1,
      },
      0,
    );
    expect(isEdited(saved)).toBe(false);
    expect(builtWorkout(saved)).toStrictEqual(workout);
  });
});

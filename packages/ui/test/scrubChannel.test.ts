import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import { nearestPlace, nearestSorted } from "../src/scrub/nearest.ts";
import {
  mapReadout,
  scrubChannel,
  type ScrubPoint,
  type ScrubReadout,
  stripReadout,
} from "../src/scrub/scrubChannel.ts";

const frames = new Map<number, () => void>();

/** Runs the callbacks of one frame. */
const passFrame = (): void => {
  const waiting = Arr.fromIterable(frames.values());
  frames.clear();
  for (const run of waiting) {
    run();
  }
};

const readout: ScrubReadout = {
  distance: "3.24 km",
  time: "14:32",
  pace: "4:28 /km",
  power: "287 W",
  heartRate: "158 bpm",
  elevation: "34 m",
  grade: "+2.1%",
  step: "Rep 2",
};

describe("the scrub channel", () => {
  let id = 0;
  beforeEach(() => {
    frames.clear();
    vi.stubGlobal("requestAnimationFrame", (run: () => void): number => {
      id += 1;
      frames.set(id, run);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (frame: number): void => {
      frames.delete(frame);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives a listener the last point of a frame, one time", () => {
    const channel = scrubChannel("run_frame");
    const seen: Array<ScrubPoint | null> = [];
    const stop = channel.subscribe((point) => seen.push(point));
    channel.publish({ index: 1, source: "chart" });
    channel.publish({ index: 2, source: "chart" });
    channel.publish({ index: 3, source: "chart" });
    expect(seen).toStrictEqual([]);
    passFrame();
    expect(seen).toStrictEqual([{ index: 3, source: "chart" }]);
    channel.publish({ index: 3, source: "chart" });
    expect(frames.size).toBe(0);
    channel.publish(null);
    passFrame();
    expect(seen.at(-1)).toBeNull();
    stop();
  });

  it("gives a late listener the current point, and nothing after its end", () => {
    const channel = scrubChannel("run_late");
    const stopFirst = channel.subscribe(() => undefined);
    channel.publish({ index: 7, source: "map" });
    const seen: Array<ScrubPoint | null> = [];
    const stop = channel.subscribe((point) => seen.push(point));
    passFrame();
    expect(seen).toStrictEqual([{ index: 7, source: "map" }]);
    channel.publish({ index: 8, source: "map" });
    stop();
    passFrame();
    expect(seen).toHaveLength(1);
    stopFirst();
  });

  it("shares one channel per key, and forgets its point after the last user", () => {
    const channel = scrubChannel("run_shared");
    const stop = channel.subscribe(() => undefined);
    channel.publish({ index: 4, source: "keys" });
    expect(scrubChannel("run_shared").current()).toStrictEqual({ index: 4, source: "keys" });
    expect(scrubChannel("run_other").current()).toBeNull();
    stop();
    expect(scrubChannel("run_shared").current()).toBeNull();
  });

  it("keeps the newest describer when an older one ends", () => {
    const channel = scrubChannel("run_text");
    const forgetFirst = channel.describeWith(() => readout);
    const forgetSecond = channel.describeWith((index) => ({ ...readout, power: `${index} W` }));
    forgetFirst();
    expect(channel.describe(12).power).toBe("12 W");
    forgetSecond();
    expect(channel.describe(12).power).toBeNull();
  });
});

describe("the readouts", () => {
  it("tells the effort of a run on the map", () => {
    expect(mapReadout(readout)).toStrictEqual({
      head: "3.24 km, 14:32",
      detail: "4:28 /km, 287 W, 158 bpm",
    });
  });

  it("tells the ground of a route, and leaves out what is absent", () => {
    const ground = { ...readout, time: null, pace: null, power: null, heartRate: null };
    expect(mapReadout(ground)).toStrictEqual({ head: "3.24 km", detail: "34 m, +2.1%" });
    expect(stripReadout(ground)).toBe("3.24 km, 34 m, +2.1%");
    expect(stripReadout({ ...ground, elevation: null, grade: null })).toBe("3.24 km");
  });
});

describe("the nearest position", () => {
  const row = [0, 10, 20, 40];
  const nearest = (target: number): number =>
    nearestSorted(row.length, (index) => row[index] ?? 0, target);

  it("finds the nearest value of a row, also outside its ends", () => {
    expect(Arr.map([-5, 0, 4, 6, 29, 31, 99], nearest)).toStrictEqual([0, 0, 0, 1, 2, 3, 3]);
  });

  it("takes the first of two values at the same distance, and nothing of an empty row", () => {
    expect(nearest(15)).toBe(1);
    expect(nearestSorted(0, () => 0, 5)).toBe(-1);
  });

  it("finds the nearest place within the reach", () => {
    const places = Float64Array.from([0, 0, 100, 0, 100, 20]);
    expect(nearestPlace(places, 98, 12, 24)).toBe(2);
    expect(nearestPlace(places, 24, 0, 24)).toBe(0);
    expect(nearestPlace(places, 50, 0, 24)).toBe(-1);
    expect(nearestPlace(new Float64Array(0), 0, 0, 24)).toBe(-1);
  });
});

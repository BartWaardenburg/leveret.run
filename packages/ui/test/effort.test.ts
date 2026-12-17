import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  effortLevel,
  effortTone,
  HEART_RATE_FLOORS,
  heartRateBar,
  LOAD_PIP_FLOORS,
} from "../src/geometry/effort.ts";

describe("the load meter of a run", () => {
  it("gives no pip to a run without a usable load", () => {
    expect(effortLevel(null)).toBe(0);
    expect(effortLevel(undefined)).toBe(0);
    expect(effortLevel(Number.NaN)).toBe(0);
    expect(effortLevel(-1)).toBe(0);
  });

  it("starts each pip at its floor", () => {
    expect(effortLevel(0)).toBe(1);
    expect(effortLevel(LOAD_PIP_FLOORS.two - 0.1)).toBe(1);
    expect(effortLevel(LOAD_PIP_FLOORS.two)).toBe(2);
    expect(effortLevel(LOAD_PIP_FLOORS.three - 0.1)).toBe(2);
    expect(effortLevel(LOAD_PIP_FLOORS.three)).toBe(3);
    expect(effortLevel(LOAD_PIP_FLOORS.four - 0.1)).toBe(3);
    expect(effortLevel(LOAD_PIP_FLOORS.four)).toBe(4);
    expect(effortLevel(400)).toBe(4);
  });

  it("colours 1 and 2 pips olive, 3 ochre and 4 deep heather", () => {
    expect(Arr.map([30, 50, 80, 120], (load) => effortTone(effortLevel(load)))).toStrictEqual([
      "olive",
      "olive",
      "ochre",
      "deepHeather",
    ]);
  });
});

describe("the heart rate micro-bar of a run", () => {
  it("has no bar without an average or a highest heart rate", () => {
    expect(heartRateBar(null, 190)).toBeNull();
    expect(heartRateBar(150, undefined)).toBeNull();
    expect(heartRateBar(0, 190)).toBeNull();
  });

  it("puts the level floors at their share of the highest heart rate", () => {
    expect(heartRateBar(HEART_RATE_FLOORS.steady * 200 - 1, 200)?.level).toBe("moderate");
    expect(heartRateBar(HEART_RATE_FLOORS.steady * 200, 200)).toStrictEqual({
      level: "steady",
      tone: "ochre",
      fill: 0.45,
    });
    expect(heartRateBar(HEART_RATE_FLOORS.hard * 200, 200)).toStrictEqual({
      level: "hard",
      tone: "deepHeather",
      fill: 0.63,
    });
  });

  it("keeps a short fill for a low heart rate and a full bar at the highest", () => {
    expect(heartRateBar(90, 200)?.fill).toBe(0.1);
    expect(heartRateBar(200, 200)?.fill).toBe(1);
    expect(heartRateBar(220, 200)?.fill).toBe(1);
  });
});

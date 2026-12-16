import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import {
  clockText,
  dayText,
  shortDayText,
  timeText,
  kilometres,
  numberText,
  paceSecPerKm,
  signatureBars,
  startText,
} from "../src/app/format.ts";

describe("the view formats", () => {
  it("prints numbers, clocks and starts, and `-` for missing values", () => {
    expect(numberText(281.4)).toBe("281");
    expect(numberText(null)).toBe("-");
    expect(numberText(Number.NaN)).toBe("-");
    expect(numberText(kilometres(12_345), 2)).toBe("12.35");
    expect(clockText(3725)).toBe("1:02:05");
    expect(clockText(75)).toBe("1:15");
    expect(clockText(-1)).toBe("-");
    expect(startText(1_792_049_400_000)).toBe("2026-10-15 07:30");
    expect(startText(Number.NaN)).toBe("-");
    expect(dayText(1_792_049_400_000)).toBe("Thursday, 15 October 2026");
    expect(shortDayText(1_792_049_400_000)).toBe("15 Oct 2026");
    expect(timeText(1_792_049_400_000)).toBe("07:30");
    expect(dayText(Number.NaN)).toBe("-");
    expect(timeText(Number.POSITIVE_INFINITY)).toBe("-");
  });

  it("derives pace from speed and leaves slow or missing samples empty", () => {
    expect(paceSecPerKm(4)).toBe(250);
    expect(paceSecPerKm(0.5)).toBeNull();
    expect(paceSecPerKm(0)).toBeNull();
    expect(paceSecPerKm(null)).toBeNull();
    expect(paceSecPerKm(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("normalises a signature so the fastest pace and the highest heart rate reach 1", () => {
    const bars = signatureBars({
      paceSecPerKm: [300, 240, null, 270, 0],
      heartRateBpm: [140, 170, 155, Number.NaN, null],
    });
    expect(bars.pace).toStrictEqual([0.2, 1, null, 0.6000000000000001, null]);
    expect(bars.heartRate).toStrictEqual([0.2, 1, 0.6000000000000001, null, null]);
  });

  it("draws a full bar for a flat series and no bar for an empty one", () => {
    const bars = signatureBars({
      paceSecPerKm: Arr.makeBy(64, () => 300),
      heartRateBpm: Arr.makeBy(64, () => null),
    });
    expect(Arr.every(bars.pace, (value) => value === 1)).toBe(true);
    expect(Arr.every(bars.heartRate, (value) => value === null)).toBe(true);
  });
});

import { describe, expect, it } from "@effect/vitest";
import { clamp, coordinate, finiteOrNull, size } from "../src/geometry/number.ts";

describe("the number rules of the geometry", () => {
  it("rounds a coordinate to two decimals", () => {
    expect(coordinate(1.234_56)).toBe(1.23);
    expect(coordinate(2.006)).toBe(2.01);
  });

  it("turns NaN, an infinity and -0 into 0", () => {
    expect(coordinate(Number.NaN)).toBe(0);
    expect(coordinate(Number.POSITIVE_INFINITY)).toBe(0);
    expect(Object.is(coordinate(-0.001), 0)).toBe(true);
  });

  it("keeps only finite input values", () => {
    expect(finiteOrNull(3)).toBe(3);
    expect(finiteOrNull(Number.NaN)).toBeNull();
    expect(finiteOrNull(undefined)).toBeNull();
    expect(finiteOrNull(null)).toBeNull();
  });

  it("clamps into a range and sends a broken value to the low end", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(Number.NaN, 0, 1)).toBe(0);
  });

  it("gives a size of 0 for a negative or broken value", () => {
    expect(size(12)).toBe(12);
    expect(size(-1)).toBe(0);
    expect(size(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

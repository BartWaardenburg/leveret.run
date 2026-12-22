import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { ElevationProfile } from "../src/Routing.ts";

const decodeProfileExit = Schema.decodeUnknownExit(ElevationProfile);

describe("the elevation profile", () => {
  it("accepts two columns of the same length", () => {
    const exit = decodeProfileExit({
      source: "terrain",
      distanceM: [0, 30, 60],
      elevationM: [2, 5, 4],
    });
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("refuses columns of a different length", () => {
    const exit = decodeProfileExit({
      source: "file",
      distanceM: [0, 30, 60],
      elevationM: [2, 5],
    });
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

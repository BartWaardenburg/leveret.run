import { describe, expect, it } from "@effect/vitest";
import type { MapPlaceKind } from "@leveret/contract/Maps";
import * as Str from "effect/String";
import {
  coordinateOption,
  nearText,
  placeOption,
  placeQuery,
} from "../src/app/pages/prepare/placeText.ts";

describe("the coordinates in a search text", () => {
  it.each([
    ["52.12, 5.87", 52.12, 5.87],
    ["  52.12,5.87 ", 52.12, 5.87],
    ["52.12 5.87", 52.12, 5.87],
    ["-33.9, 151.2", -33.9, 151.2],
    ["52, 5.", 52, 5],
    ["90, -180", 90, -180],
  ])("reads %j", (text, lat, lon) => {
    expect(coordinateOption(text)).toMatchObject({ lat, lon, zoom: 14 });
    expect(placeQuery(text)).toBeNull();
  });

  it.each(["95, 5", "52, 181", "Ede", "52.12, 5.87, 3", "A50 12", "1234 5678"])(
    "reads no position in %j",
    (text) => {
      expect(coordinateOption(text)).toBeNull();
      expect(placeQuery(text)).toBe(text);
    },
  );

  it.each(["52", "52.1", "52.12,", "52.12, ", "52.12, -"])(
    "asks for no place while the runner types %j",
    (text) => {
      expect(coordinateOption(text)).toBeNull();
      expect(placeQuery(text)).toBeNull();
    },
  );
});

describe("the query of a search text", () => {
  it("has 2 to 64 characters without the spaces around it", () => {
    expect(placeQuery(" E ")).toBeNull();
    expect(placeQuery(" Ee ")).toBe("Ee");
    expect(placeQuery(Str.repeat(64)("a"))).toBe(Str.repeat(64)("a"));
    expect(placeQuery(Str.repeat(65)("a"))).toBeNull();
  });

  it("puts the camera in the range of the API", () => {
    expect(nearText({ lat: 52.123_456, lon: 5.5 })).toBe("5.5000,52.1235");
    expect(nearText({ lat: 0, lon: 185 })).toBe("-175.0000,0.0000");
    expect(nearText({ lat: 0, lon: -190 })).toBe("170.0000,0.0000");
    expect(nearText({ lat: 0, lon: 0.000_000_1 })).toBe("0.0000,0.0000");
  });
});

describe("the row of a place", () => {
  const row = (kind: MapPlaceKind, region: string) =>
    placeOption({ name: "Ede", kind, region, lon: 5.67, lat: 52.04, rank: 1 });

  it.each([
    ["city", 11],
    ["town", 12],
    ["village", 14],
    ["neighbourhood", 14],
    ["park", 14],
    ["forest", 14],
    ["heath", 14],
    ["water", 14],
  ] as const)("shows a %s at zoom %i", (kind, zoom) => {
    expect(row(kind, "").zoom).toBe(zoom);
  });

  it("names the kind, and the region when it is known", () => {
    expect(row("town", "Utrecht").detail).toBe("Town, Utrecht");
    expect(row("heath", "").detail).toBe("Heath");
  });
});

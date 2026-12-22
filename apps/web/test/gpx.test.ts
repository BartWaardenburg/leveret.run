import { describe, expect, it } from "@effect/vitest";
import { elevationGainM, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { gpxFromRoute, routeFromGpx, routeGpxFilename } from "../src/app/gpx.ts";

/** A line of 40 points north and east of Amsterdam with a rising elevation. */
const LINE = Arr.map(Arr.range(0, 39), (index) => ({
  lat: 52.36 + index * 0.0004,
  lon: 4.88 + (index % 2) * 0.0003,
  ele: index < 20 ? 2 + index : null,
}));

/** The number of times a text holds a part. */
const countOf = (text: string, part: string): number => Str.split(part)(text).length - 1;

describe("the GPX export of a route", () => {
  it("writes one track with each point and one route with the control waypoints", () => {
    const text = gpxFromRoute({
      name: "Dike <loop> & back",
      points: LINE,
      controlPoints: [LINE[0] ?? { lat: 0, lon: 0 }, LINE[39] ?? { lat: 0, lon: 0 }],
    });
    expect(countOf(text, "<trk>")).toBe(1);
    expect(countOf(text, "<rte>")).toBe(1);
    expect(countOf(text, "<trkpt ")).toBe(40);
    expect(countOf(text, "<rtept ")).toBe(2);
    expect(countOf(text, "<ele>")).toBe(20);
    expect(Str.includes("Dike &lt;loop&gt; &amp; back")(text)).toBe(true);
    expect(Str.includes("<loop>")(text)).toBe(false);
  });

  it("reads back with the same distance within 1 m and the same name", () => {
    const text = gpxFromRoute({ name: "Dike & back", points: LINE, controlPoints: [] });
    const parsed = routeFromGpx(text, "export.gpx");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.route.name).toBe("Dike & back");
      expect(Math.abs(parsed.route.distanceM - pathDistanceM(LINE))).toBeLessThanOrEqual(1);
      expect(parsed.route.elevationGainM).toBe(
        Math.round(elevationGainM(Arr.map(LINE, (point) => point.ele))),
      );
    }
  });

  it("names the file after the route", () => {
    expect(routeGpxFilename("Vondelpark: 2 laps")).toBe("vondelpark-2-laps.gpx");
    expect(routeGpxFilename("  ")).toBe("route.gpx");
  });
});

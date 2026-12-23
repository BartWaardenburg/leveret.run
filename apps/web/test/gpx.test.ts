import { describe, expect, it } from "@effect/vitest";
import { elevationGainM, pathDistanceM } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { gpxFromRoute, routeFromGpx, routeGpxFilename } from "../src/app/gpx.ts";
import { routeGpxFile } from "../src/app/pages/prepare/routeExport.ts";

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

  it("writes the metadata, the route and then the track, as the GPX 1.1 schema orders them", () => {
    const text = gpxFromRoute({
      name: "Dike",
      points: LINE,
      controlPoints: [LINE[0] ?? { lat: 0, lon: 0 }, LINE[39] ?? { lat: 0, lon: 0 }],
    });
    const at = (part: string): number => Option.getOrElse(Str.indexOf(part)(text), () => -1);
    const metadata = at("<metadata>");
    const route = at("<rte>");
    const track = at("<trk>");
    expect(metadata).toBeGreaterThan(0);
    expect(route).toBeGreaterThan(metadata);
    expect(track).toBeGreaterThan(route);
    expect(at("</rte>")).toBeLessThan(track);
    // The import reads the track, not the two control waypoints of the route.
    const parsed = routeFromGpx(text, "export.gpx");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Math.abs(parsed.route.distanceM - pathDistanceM(LINE))).toBeLessThanOrEqual(1);
    }
  });

  it("names the file after the route", () => {
    expect(routeGpxFilename("Vondelpark: 2 laps")).toBe("vondelpark-2-laps.gpx");
    expect(routeGpxFilename("  ")).toBe("route.gpx");
  });
});

describe("a GPX file that is cut off", () => {
  const whole = gpxFromRoute({ name: "Dike", points: LINE, controlPoints: [] });

  it("is not a route, wherever the text ends", () => {
    for (const share of [0.3, 0.5, 0.9]) {
      const cut = Str.slice(0, Math.floor(whole.length * share))(whole);
      expect(routeFromGpx(cut, "dike.gpx")).toEqual({
        ok: false,
        reason: "The GPX file is incomplete. Export it again.",
      });
    }
    expect(routeFromGpx(whole, "dike.gpx").ok).toBe(true);
  });
});

describe("the elevation of a GPX import", () => {
  /** A GPX file of the line, with `ele` on each point when `withEle` is true. */
  const gpxOf = (withEle: boolean): string =>
    gpxFromRoute({
      name: "Dike",
      points: Arr.map(LINE, (point, index) => ({ ...point, ele: withEle ? 2 + index : null })),
      controlPoints: [],
    });

  it("keeps the file elevations as a file profile, and the export writes them back", () => {
    const parsed = routeFromGpx(gpxOf(true), "dike.gpx");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const elevation = parsed.route.elevation ?? null;
    expect(elevation?.source).toBe("file");
    expect(elevation?.elevationM[0]).toBe(2);
    expect(elevation?.elevationM[(elevation?.elevationM.length ?? 0) - 1]).toBe(41);
    expect(elevation?.distanceM).toHaveLength(elevation?.elevationM.length ?? -1);
    expect(parsed.route.elevationGainM).toBe(39);
    const exported = routeGpxFile({
      name: parsed.route.name,
      polyline: parsed.route.polyline,
      distanceM: parsed.route.distanceM,
      elevationGainM: parsed.route.elevationGainM ?? null,
      controlPoints: [],
      elevation,
    });
    expect(countOf(exported.text, "<ele>")).toBe(40);
  });

  it("gives no profile for a file without elevations", () => {
    const parsed = routeFromGpx(gpxOf(false), "dike.gpx");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.route.elevation).toBeUndefined();
      expect(parsed.route.elevationGainM).toBeNull();
    }
  });
});

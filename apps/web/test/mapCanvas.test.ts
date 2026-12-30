import { describe, expect, it, layer } from "@effect/vitest";
import type { PersonalStretch } from "@leveret/contract/Stretches";
import { encodePolyline } from "@leveret/models/Route";
import { MAP_ATTRIBUTION } from "@leveret/tokens/mapStyle";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { App } from "../src/app/App.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { MapData, MAX_MAP_POINTS, routeMapData, runMapData } from "../src/app/map/mapData.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, gpsRoutes, gpsRun, prepareRoutes, sampleStretch } from "./apiFake.ts";
import { chartHost, dragSlots } from "./chartInput.ts";
import { webHandler } from "./support/render.ts";

/** The session cookie of the browser in these tests. */
const COOKIE = "leveret_session=token-1";

/** A manifest of an API that serves tiles without labels. */
const tilesAnswer = {
  status: 200,
  body: {
    version: 1,
    available: true,
    labels: false,
    tileUrlTemplate: null,
    minZoom: 0,
    maxZoom: 15,
    bounds: { west: 3.2, south: 50.7, east: 7.3, north: 53.6 },
    tilesetId: '"archive-1"',
  },
};

/** What the entry module provides, and a fake of the browser downloads. */
const appTest = (url: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    AtomRegistry.layer,
    api,
    TestFiles.layer,
  ).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

/** The server render of one page path. */
const serverRender = (path: string, api: Layer.Layer<HttpClient.HttpClient>) =>
  Effect.gen(function* () {
    const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api);
    const handler = webHandler(client);
    const response = yield* Effect.promise(() =>
      handler(new Request(`http://localhost${path}`, { headers: { cookie: COOKIE } })),
    );
    return yield* Effect.promise(() => response.text());
  });

const MountArgs = Schema.Struct({
  data: MapData,
  tiles: Schema.NullOr(Schema.String),
  glyphs: Schema.NullOr(Schema.String),
  interactive: Schema.String,
});

/** The live map mounts that `TestHost` recorded, with their decoded args. */
const mapMounts = Effect.gen(function* () {
  const test = yield* TestHost.TestHost;
  return yield* Effect.forEach(
    Arr.filter(test.host.mounts(), (record) => record.mount.name === "LeveretMap"),
    (record) =>
      Schema.decodeUnknownEffect(MountArgs)(record.mount.args).pipe(
        Effect.map((args) => ({ node: record.node, args })),
      ),
  );
});

const roles = (data: MapData): ReadonlyArray<string> => Arr.map(data.lines, (line) => line.role);

const reviewMap = Locator.attr("data-frame", "review");

const attribution = HtmlLocator.role("link", { name: MAP_ATTRIBUTION });

describe("the review map without tiles", () => {
  const api = apiRoutes({ ...prepareRoutes, ...gpsRoutes });

  it.effect("renders the fallback SVG on the server and no attribution", () =>
    Effect.gen(function* () {
      const body = yield* serverRender(`/runs/${gpsRun.id}`, api.layer);
      expect(body).toContain('data-frame="review"');
      expect(body).toContain('data-state="static"');
      expect(Str.includes('class="rr-map-fallback"')(body)).toBe(true);
      expect(body).not.toContain(MAP_ATTRIBUTION);
      expect(body).not.toContain('class="rr-map-canvas"');
    }),
  );

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("test host", (it) => {
    it.effect("keeps the fallback SVG and starts no map", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(reviewMap).toHaveAttribute("data-state", "static");
        yield* play.expect(Locator.inside(reviewMap, Locator.tag("svg"))).toExist();
        yield* play.expect(attribution).toBeAbsent();
        expect(yield* mapMounts).toHaveLength(0);
      }),
    );
  });
});

describe("the review map with tiles", () => {
  const api = apiRoutes({ ...prepareRoutes, ...gpsRoutes, "/map/manifest": tilesAnswer });

  layer(appTest(`/runs/${gpsRun.id}`, api.layer), { buildPerTest: true })("test host", (it) => {
    it.effect("mounts one map with the tiles of the API and the route of the run", () =>
      Effect.gen(function* () {
        yield* HtmlPlay.make(App, Router.props(AppRoute));
        const mounts = yield* mapMounts;
        expect(mounts).toHaveLength(1);
        const [mount] = mounts;
        expect(mount?.args.tiles).toBe("/api/tiles/{z}/{x}/{y}.mvt");
        expect(mount?.args.glyphs).toBeNull();
        expect(mount?.args.interactive).toBe("view");
        expect(mount === undefined ? [] : roles(mount.args.data)).toStrictEqual(["line"]);
        expect(Arr.map(mount?.args.data.marks ?? [], (mark) => mark.kind)).toStrictEqual([
          "finish",
          "start",
        ]);
      }),
    );

    it.effect("shows the attribution once the map is ready", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.expect(attribution).toBeAbsent();
        yield* play.mounted(LeveretMapMount, { type: "ready" });
        yield* play.expect(reviewMap).toHaveAttribute("data-state", "live");
        yield* play.expect(attribution).toExist();
      }),
    );

    it.effect("adds a highlight line for a selected range without a new mount", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.mounted(LeveretMapMount, { type: "ready" });
        const [before] = yield* mapMounts;
        yield* dragSlots(play, 10, 50);
        yield* play.expect(Locator.attr("data-selection", "19-94")).toExist();
        const after = yield* mapMounts;
        expect(after).toHaveLength(1);
        expect(after[0]?.node).toBe(before?.node);
        expect(after[0] === undefined ? [] : roles(after[0].args.data)).toStrictEqual([
          "line",
          "highlight",
        ]);
        const highlight = Arr.findFirst(
          after[0]?.args.data.lines ?? [],
          (line) => line.role === "highlight",
        );
        expect(highlight._tag === "Some" ? highlight.value.coordinates.length : 0).toBe(76);
      }),
    );
  });
});

describe("the stretch map with tiles", () => {
  // The outline has two equal parts, and the stretch is 1.2 km, so its first kilometre ends in the second part.
  const stretch: PersonalStretch = {
    ...sampleStretch,
    distanceM: 1200,
    line: encodePolyline([
      { lat: 52.358, lon: 4.868 },
      { lat: 52.362, lon: 4.87 },
      { lat: 52.366, lon: 4.868 },
    ]),
  };
  const api = apiRoutes({
    ...prepareRoutes,
    "/map/manifest": tilesAnswer,
    "/routes": { status: 200, body: { version: 1, routes: [] } },
    "/stretches": { status: 200, body: { version: 1, stretches: [stretch] } },
  });

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("test host", (it) => {
    it.effect("has the distance marks of its drawing without tiles", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
        yield* play.click(HtmlLocator.role("tab", { name: "Stretches" }));
        const [mount] = yield* mapMounts;
        const marks = Arr.filter(mount?.args.data.marks ?? [], ({ kind }) => kind === "distance");
        expect(Arr.map(marks, ({ label }) => label)).toStrictEqual(["1"]);
        expect(marks[0]?.lat).toBeCloseTo(52.364667, 4);
        expect(marks[0]?.lon).toBeCloseTo(4.868667, 4);
      }),
    );
  });
});

describe("the route card map with tiles", () => {
  const api = apiRoutes({ ...prepareRoutes, "/map/manifest": tilesAnswer });

  layer(appTest("/prepare", api.layer), { buildPerTest: true })("test host", (it) => {
    it.effect("mounts a still map for the card", () =>
      Effect.gen(function* () {
        yield* HtmlPlay.make(App, Router.props(AppRoute));
        const mounts = yield* mapMounts;
        expect(mounts.length).toBeGreaterThan(0);
        expect(Arr.map(mounts, (mount) => mount.args.interactive)).toContain("none");
      }),
    );
  });
});

describe("the map data of a run", () => {
  const nulls = (values: ReadonlyArray<number>, gap: ReadonlyArray<number>) =>
    Arr.map(values, (value, index) => (Arr.contains(gap, index) ? null : value));

  it("ends a line at a sample without a position and starts a line at a tone change", () => {
    const lat = nulls([52, 52.001, 52.002, 0, 52.004, 52.005, 52.006], [3]);
    const lon = nulls([5, 5, 5, 0, 5, 5.001, 5.002], [3]);
    const data = runMapData(
      { lat, lon, distanceM: [0, 100, 200, null, 400, 500, 600] },
      ["easy", "easy", "easy", "easy", "in", "over", "over"],
      null,
      "km",
    );
    expect(Arr.map(data.lines, (line) => [line.tone, line.coordinates.length])).toStrictEqual([
      ["easy", 3],
      ["in", 2],
      ["over", 2],
    ]);
    expect(data.lines[2]?.coordinates[0]).toStrictEqual([5.001, 52.005]);
    expect(Arr.map(data.marks, (mark) => mark.kind)).toStrictEqual(["finish", "start"]);
    expect(data.bounds).toStrictEqual([5, 52, 5.002, 52.006]);
  });

  it("keeps at most the point budget and the ends of each tone", () => {
    const count = 5 * MAX_MAP_POINTS;
    const data = runMapData(
      {
        lat: Arr.makeBy(count, (index) => 52 + index * 0.00001),
        lon: Arr.makeBy(count, () => 5),
        distanceM: Arr.makeBy(count, (index) => index),
      },
      Arr.makeBy(count, (index) => (index < count / 2 ? "easy" : "in")),
      null,
      "km",
    );
    const points = Arr.reduce(data.lines, 0, (total, line) => total + line.coordinates.length);
    expect(points).toBeLessThanOrEqual(MAX_MAP_POINTS + 4);
    expect(data.lines[0]?.coordinates[0]).toStrictEqual([5, 52]);
    expect(Arr.last(data.lines[1]?.coordinates ?? [])._tag).toBe("Some");
    expect(data.lines[1]?.coordinates.at(-1)).toStrictEqual([5, 52 + (count - 1) * 0.00001]);
  });

  it("splits a highlight at a sample without a position", () => {
    const lat = nulls([52, 52.001, 0, 52.003, 52.004], [2]);
    const lon = nulls([5, 5, 0, 5.001, 5.002], [2]);
    const data = runMapData(
      { lat, lon, distanceM: [0, 100, null, 300, 400] },
      ["run", "run", "run", "run", "run"],
      { from: 4, to: 0 },
      "km",
    );
    const highlights = Arr.filter(data.lines, (line) => line.role === "highlight");
    expect(Arr.map(highlights, (line) => line.coordinates)).toStrictEqual([
      [
        [5, 52],
        [5, 52.001],
      ],
      [
        [5.001, 52.003],
        [5.002, 52.004],
      ],
    ]);
    expect(Arr.filter(data.lines, (line) => line.role === "line")).toHaveLength(2);
  });

  it("keeps the ends of each highlight row of a long range", () => {
    const count = 3 * MAX_MAP_POINTS;
    const gap = count / 2;
    const data = runMapData(
      {
        lat: Arr.makeBy(count, (index) => (index === gap ? null : 52 + index * 0.00001)),
        lon: Arr.makeBy(count, (index) => (index === gap ? null : 5)),
        distanceM: Arr.makeBy(count, (index) => index),
      },
      Arr.makeBy(count, () => "run"),
      { from: 0, to: count - 1 },
      "km",
    );
    const highlights = Arr.filter(data.lines, (line) => line.role === "highlight");
    expect(highlights).toHaveLength(2);
    expect(highlights[0]?.coordinates.at(-1)).toStrictEqual([5, 52 + (gap - 1) * 0.00001]);
    expect(highlights[1]?.coordinates[0]).toStrictEqual([5, 52 + (gap + 1) * 0.00001]);
    const points = Arr.reduce(highlights, 0, (total, line) => total + line.coordinates.length);
    expect(points).toBeLessThanOrEqual(MAX_MAP_POINTS + 4);
  });

  it("draws a saved route as one route line with a finish and a start for a loop", () => {
    const data = routeMapData([
      { lat: 52, lon: 5 },
      { lat: 52.01, lon: 5.01 },
      { lat: 52, lon: 5 },
    ]);
    expect(Arr.map(data.lines, (line) => [line.role, line.tone])).toStrictEqual([
      ["line", "route"],
    ]);
    expect(Arr.map(data.marks, (mark) => mark.kind)).toStrictEqual(["finish", "start"]);
  });

  it("marks one position with a start and no finish", () => {
    const data = routeMapData([{ lat: 52, lon: 5 }]);
    expect(Arr.map(data.marks, (mark) => mark.kind)).toStrictEqual(["start"]);
  });
});

import { describe, expect, it, layer } from "@effect/vitest";
import { mapThemes, routeLensRamps } from "@leveret/tokens/mapTheme";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { App } from "../src/app/App.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { MapData, MAX_MAP_POINTS, runMapData } from "../src/app/map/mapData.ts";
import { lanePath } from "../src/app/map/TrackDock.ts";
import { mapCanvasStyle } from "../src/app/map/mapCss.ts";
import { runDescriber } from "../src/app/map/scrubReadouts.ts";
import { lensView } from "../src/app/pages/review/routeLenses.ts";
import { AppRoute } from "../src/app/routes.ts";
import { apiRoutes, gpsDetail, gpsRoutes, gpsRun, prepareRoutes } from "./apiFake.ts";
import { chartHost } from "./chartInput.ts";

const api = apiRoutes({
  ...prepareRoutes,
  ...gpsRoutes,
  "/map/manifest": {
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
  },
});

const page = Layer.mergeAll(
  Router.memory({ routes: AppRoute, url: `/runs/${gpsRun.id}` }),
  AtomRegistry.layer,
  api.layer,
  TestFiles.layer,
).pipe(Layer.provideMerge(chartHost), Layer.provideMerge(TestHost.layer()));

const Args = Schema.Struct({
  data: MapData,
  tiles: Schema.NullOr(Schema.String),
  fitSeq: Schema.Int,
  expanded: Schema.Boolean,
  scrubKey: Schema.NullOr(Schema.String),
});

/** The one live map of the page, with its args. */
const liveMap = Effect.gen(function* () {
  const { host } = yield* TestHost.TestHost;
  const records = Arr.filter(host.mounts(), ({ mount }) => mount.name === "LeveretMap");
  expect(records).toHaveLength(1);
  const args = yield* Schema.decodeUnknownEffect(Args)(records[0]?.mount.args);
  return { node: records[0]?.node, args };
});

const colors = (data: MapData): ReadonlyArray<string | undefined> =>
  Arr.dedupe(Arr.map(data.lines, ({ color }) => color));

const map = Locator.attr("data-frame", "review");
const button = (name: string) => HtmlLocator.role("button", { name });
const lens = (name: string) => HtmlLocator.role("radio", { name });

const ready = Effect.gen(function* () {
  const play = yield* HtmlPlay.make(App, Router.props(AppRoute));
  yield* play.mounted(LeveretMapMount, { type: "ready" });
  return play;
});

layer(page, { buildPerTest: true })("the controls of the review map", (it) => {
  it.effect("changes the colours of the route on the same map", () =>
    Effect.gen(function* () {
      const play = yield* ready;
      const before = yield* liveMap;
      yield* play.click(lens("Grade"));
      const after = yield* liveMap;
      expect(after.node).toBe(before.node);
      expect(after.args.tiles).toBe(before.args.tiles);
      // The fixture climbs 0.1 m each 3.3356 m: a grade of 3 percent.
      expect(colors(after.args.data)).toStrictEqual([routeLensRamps.light.grade[3]]);
      yield* play.expect(HtmlLocator.role("group", { name: "Grade legend" })).toExist();
    }),
  );

  it.effect("fits the route with a button", () =>
    Effect.gen(function* () {
      const play = yield* ready;
      yield* play.click(button("Fit route"));
      expect((yield* liveMap).args.fitSeq).toBe(1);
    }),
  );

  it.effect("expands the same map, and Escape gives the focus back to Expand", () =>
    Effect.gen(function* () {
      const play = yield* ready;
      const before = yield* liveMap;
      yield* play.click(button("Expand map"));
      const open = yield* liveMap;
      expect(open.node).toBe(before.node);
      expect(open.args.expanded).toBe(true);
      yield* play.expect(map).toHaveAttribute("role", "dialog");
      yield* play.expect(button("Close map")).toBeFocused();
      yield* play.press("Escape");
      expect((yield* liveMap).args.expanded).toBe(false);
      yield* play.expect(button("Close map")).toBeAbsent();
      yield* play.expect(button("Expand map")).toBeFocused();
    }),
  );

  it.effect("shares the scrub of the run with the chart", () =>
    Effect.gen(function* () {
      yield* ready;
      expect((yield* liveMap).args.scrubKey).toBe(gpsRun.id);
    }),
  );
});

describe("the lens of a run", () => {
  const zones = { cpWatts: 300, boundariesPct: [75, 85, 93, 100] };
  const units = { distance: "km", display: { unit: "W", cpWatts: 300 } } as const;
  const view = (hasSteps: boolean, chosen: Parameters<typeof lensView>[2]) =>
    lensView(gpsDetail, hasSteps, chosen, zones, units);

  it("starts with the target of a run with steps, else with the pace", () => {
    expect(view(true, null).lens).toBe("target");
    expect(view(true, null).colors).toBeUndefined();
    expect(view(false, null).lens).toBe("pace");
    expect(view(false, "target").lens).toBe("pace");
  });

  it("gives each sample the colour of its power zone", () => {
    const { colors: samples, legend } = view(false, "power");
    // 250 W to 259 W is 83 to 86 percent of 300 W; the mean stays near 85 percent.
    for (const color of samples ?? []) {
      expect(routeLensRamps.light.power.slice(1, 3)).toContain(color);
    }
    expect(legend).toMatchObject({
      kind: "scale",
      values: ["75", "85", "93", "100"],
      unit: "% CP",
    });
  });
});

describe("the track of a run", () => {
  const long = MAX_MAP_POINTS * 3;
  const columns = {
    lat: Arr.makeBy(long, (index) => (index === 1 ? null : 52 + index / 1e5)),
    lon: Arr.makeBy(long, () => 5),
    distanceM: Arr.makeBy(long, (index) => index * 3),
  };

  it("keeps the sample index of each position, both ends, and the point budget", () => {
    const { track } = runMapData(columns, [], null, "km");
    expect(track.length).toBeLessThanOrEqual(MAX_MAP_POINTS + 1);
    expect(track[0]?.index).toBe(0);
    expect(track.at(-1)?.index).toBe(long - 1);
    for (const { index, lat } of track) {
      expect(lat).toBe(columns.lat[index]);
    }
  });

  it("splits the lines where the colour changes, and gives a sample without a value the easy tone", () => {
    const { lines } = runMapData(
      { lat: [52, 52.1, 52.2, 52.3, 52.4], lon: [5, 5, 5, 5, 5], distanceM: [0, 1, 2, 3, 4] },
      ["over", "over", "over", "over", "over"],
      null,
      "km",
      ["#AA0000", "#AA0000", "#00AA00", null, null],
    );
    expect(Arr.map(lines, ({ color, tone }) => [tone, color])).toStrictEqual([
      ["run", "#AA0000"],
      ["run", "#00AA00"],
      ["easy", undefined],
    ]);
  });
});

describe("the readout of a run sample", () => {
  const describeSample = runDescriber({
    elapsedSec: [0, 60, 120],
    distanceM: [0, 200, 400],
    speedMps: [3.3333, null, 4],
    powerW: [250, null, 300],
    heartRateBpm: [140, null, 150],
    altitudeM: [10, 14, 18],
    steps: [
      { name: "Warm-up", startSec: 0, endSec: 60 },
      { name: "Rep 1", startSec: 60, endSec: 120 },
    ],
    unit: "km",
    display: { unit: "W", cpWatts: 300 },
  });

  it("tells each value with its unit, and the step", () => {
    expect(describeSample(0)).toMatchObject({
      time: "0:00",
      pace: "5:00 /km",
      power: "250 W",
      heartRate: "140 bpm",
      elevation: "10 m",
      grade: "+2.0%",
      step: "Warm-up",
    });
  });

  it("has no text for a missing value or after the last step", () => {
    expect(describeSample(1)).toMatchObject({ pace: null, power: null, step: "Rep 1" });
    expect(describeSample(2).step).toBeNull();
  });
});

describe("the lane of the dock", () => {
  const path = (seconds: ReadonlyArray<number>, ys: ReadonlyArray<number | null>): string =>
    lanePath(
      seconds,
      Arr.map(seconds, (second) => second / (seconds.at(-1) ?? 1)),
      ys,
    );
  const each = Arr.makeBy(2000, (index) => index);

  it("draws one line through values at each second sample", () => {
    const drawn = path(
      each,
      Arr.map(each, (index) => (index % 2 === 1 ? 0.5 : null)),
    );
    expect(drawn).toMatch(/^M0\.5 32\.0L/);
    expect(drawn).toMatch(/L1000\.0 32\.0$/);
    expect(Str.split(drawn, "M")).toHaveLength(2);
    expect(Str.split(drawn, "L").length).toBeGreaterThan(900);
  });

  it("joins a sparse lane, breaks at a long gap, and draws a value alone as a dot", () => {
    const sparse = Arr.map(each, (index) => (index % 60 === 0 ? 0.5 : null));
    expect(Str.split(path(each, sparse), "M")).toHaveLength(2);
    const paused = Arr.map(each, (index) => (index > 500 && index < 900 ? null : 0.5));
    expect(Str.split(path(each, paused), "M")).toHaveLength(3);
    expect(path([0, 1, 2], [null, 0.5, null])).toBe("M500.0 32.0h0");
    expect(path([0, 1], [null, null])).toBe("");
  });
});

describe("the style of the map", () => {
  const rule = (selector: string): string =>
    Arr.findFirst(Str.split(mapCanvasStyle, "\n"), (line) =>
      Str.startsWith(`${selector} {`)(line),
    ).pipe(Option.getOrElse(() => ""));
  const channels = (hex: string): ReadonlyArray<number> =>
    Arr.map([1, 3, 5], (at) => Number.parseInt(Str.slice(at, at + 2)(hex), 16));
  const luminance = (rgb: ReadonlyArray<number>): number => {
    const [red = 0, green = 0, blue = 0] = Arr.map(rgb, (value) =>
      value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };

  it("keeps the attribution readable over each area of the light map", () => {
    const style = rule(".rr-map-attribution");
    const pill = /background: (#[0-9A-F]{6})([0-9A-F]{2})/.exec(style);
    const alpha = Number.parseInt(pill?.[2] ?? "0", 16) / 255;
    expect(style).toContain(" color: var(--color-muted);");
    const text = luminance(channels(palette.muted));
    const { ground, heath, park, water, woods } = mapThemes.light;
    for (const area of [ground, woods, park, heath, water]) {
      const below = channels(area);
      const back = luminance(
        Arr.map(
          channels(pill?.[1] ?? ""),
          (value, at) => value * alpha + (below[at] ?? 0) * (1 - alpha),
        ),
      );
      expect((back + 0.05) / (text + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws the focus ring of the map inside the box that clips it", () => {
    expect(rule(".rr-map-canvas")).toContain("overflow: hidden");
    expect(rule(".rr-map-canvas canvas:focus-visible")).toContain("outline-offset: -2px");
  });
});

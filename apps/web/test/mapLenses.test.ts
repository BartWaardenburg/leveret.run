import { describe, expect, it, layer } from "@effect/vitest";
import { routeLensRamps } from "@leveret/tokens/mapTheme";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AtomRegistry } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestFiles } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import * as Schema from "effect/Schema";
import { App } from "../src/app/App.ts";
import { LeveretMapMount } from "../src/app/map/MapCanvas.ts";
import { MapData, MAX_MAP_POINTS, runMapData } from "../src/app/map/mapData.ts";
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

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { leveretMapStyle } from "@leveret/tokens/mapStyle";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { builderInsets } from "../src/app/map/builderInsets.ts";
import { startLineDrag } from "../src/app/map/lineDrag.ts";
import type { MapData } from "../src/app/map/mapData.ts";
import { markPlaces } from "../src/app/map/shownMarks.ts";
import type { LeveretMapModule, MapEvent, MapOptions } from "../src/app/map/protocol.ts";

/**
 * A fake of the parts of MapLibre that the map module uses. A route source is
 * busy from a write until the test ends the update, and the style of the map
 * is not loaded while the source is busy, as in MapLibre.
 */
const fake = (() => {
  class FakeGeoJSONSource {
    readonly writes: Array<unknown> = [];
    busy = false;
    setData(data: unknown): this {
      this.writes.push(data);
      this.busy = true;
      return this;
    }
  }

  class FakeMap {
    static readonly instances: Array<FakeMap> = [];
    readonly options: Readonly<Record<string, unknown>>;
    readonly handlers: Array<{ readonly type: string; readonly run: (event: unknown) => void }> =
      [];
    removed = false;
    source: FakeGeoJSONSource | undefined = new FakeGeoJSONSource();
    readonly touchZoomRotate = { disableRotation: (): void => undefined };
    constructor(options: Readonly<Record<string, unknown>>) {
      this.options = options;
      FakeMap.instances.push(this);
    }
    on(type: string, run: (event: unknown) => void): this {
      this.handlers.push({ type, run });
      return this;
    }
    fire(type: string, event: unknown = {}): void {
      for (const handler of this.handlers) {
        if (handler.type === type) {
          handler.run(event);
        }
      }
    }
    getSource(): FakeGeoJSONSource | undefined {
      return this.source;
    }
    isStyleLoaded(): boolean {
      return this.source !== undefined && !this.source.busy;
    }
    center = { lat: 52, lng: 5 };
    readonly pans: Array<readonly [number, number]> = [];
    getCenter(): { readonly lat: number; readonly lng: number } {
      return this.center;
    }
    panBy(offset: readonly [number, number]): void {
      this.pans.push(offset);
    }
    /** The pixels of one degree. */
    scale = 1000;
    project([lng, lat]: readonly [number, number]): { readonly x: number; readonly y: number } {
      return { x: lng * this.scale, y: lat * this.scale };
    }
    /** The canvas in its container, as the map puts it in the host. */
    readonly canvas = document.createElement("canvas");
    getCanvas(): HTMLElement {
      return this.canvas;
    }
    getZoom(): number {
      return 10;
    }
    readonly images: Array<ReadonlyArray<unknown>> = [];
    addImage(...image: ReadonlyArray<unknown>): this {
      this.images.push(image);
      return this;
    }
    resolveImage: (id: string) => unknown = () => undefined;
    setMissingStyleImageResolver(resolver: (id: string) => unknown): this {
      this.resolveImage = resolver;
      return this;
    }
    resize(): void {}
    readonly fits: Array<unknown> = [];
    fitBounds(_bounds: unknown, move: unknown): void {
      this.fits.push(move);
    }
    unproject([x, y]: readonly [number, number]): { readonly lng: number; readonly lat: number } {
      return { lng: x / this.scale, lat: y / this.scale };
    }
    getContainer(): unknown {
      return this.options["container"];
    }
    remove(): void {
      this.removed = true;
    }
    setStyle(): void {}
    readonly moves: Array<readonly [string, unknown]> = [];
    flyTo(view: unknown): void {
      this.moves.push(["fly", view]);
    }
    jumpTo(view: unknown): void {
      this.moves.push(["jump", view]);
    }
    zoomTo(): void {}
  }

  class FakeMarker {
    static readonly instances: Array<FakeMarker> = [];
    readonly element: HTMLElement;
    constructor(options: { readonly element: HTMLElement }) {
      this.element = options.element;
      FakeMarker.instances.push(this);
    }
    setLngLat(): this {
      return this;
    }
    addTo(): this {
      return this;
    }
    on(): this {
      return this;
    }
    offset: readonly [number, number] = [0, 0];
    setOffset(offset: readonly [number, number]): this {
      this.offset = offset;
      return this;
    }
    remove(): void {}
    getElement(): HTMLElement {
      return this.element;
    }
    getLngLat(): { readonly lng: number; readonly lat: number } {
      return { lng: 5, lat: 52 };
    }
  }

  return {
    GeoJSONSource: FakeGeoJSONSource,
    Map: FakeMap,
    Marker: FakeMarker,
  };
})();

/** A fake of the viewport observer that lets a test move a card into view. */
class FakeIntersectionObserver {
  static readonly instances: Array<FakeIntersectionObserver> = [];
  readonly callback: (entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void;
  constructor(callback: (entries: ReadonlyArray<{ readonly isIntersecting: boolean }>) => void) {
    this.callback = callback;
    FakeIntersectionObserver.instances.push(this);
  }
  observe(): void {}
  disconnect(): void {}
  enter(): void {
    this.callback([{ isIntersecting: true }]);
  }
}

/** A context that the WebGL probe gets: the probe only reads that it exists, then frees it. */
const probeContext = {
  canvas: document.createElement("canvas"),
  transferFromImageBitmap: (): void => undefined,
  getExtension: (): null => null,
};

const route = (coordinates: ReadonlyArray<readonly [number, number]>): MapData => ({
  lines: [{ role: "line", tone: "route", coordinates }],
  marks: [],
  waypoints: [],
  track: [],
  bounds: [5, 52, 5.01, 52.01],
});

const COORDINATES: ReadonlyArray<readonly [number, number]> = [
  [5, 52],
  [5.01, 52.01],
];

const withHighlight: MapData = {
  ...route(COORDINATES),
  lines: [
    { role: "line", tone: "route", coordinates: COORDINATES },
    { role: "highlight", tone: "route", coordinates: COORDINATES },
  ],
};

/** The calls that wait for the time limit of the tiles. */
const waiting = new Set<() => void>();

/** Ends the time that a new map waits for its tiles. */
const passTileLimit = (): void => {
  for (const run of waiting) {
    run();
  }
};

const options = (interactive: MapOptions["interactive"]): MapOptions => ({
  style: leveretMapStyle({ theme: "light", tiles: null, glyphs: null }),
  chevron: { id: "leveret-chevron", size: 2, alpha: [0, 64, 192, 255] },
  interactive,
  scrub: null,
  gestureText: { desktop: "Use two fingers", touch: "Use two fingers" },
  afterTileLimit: (run) => {
    waiting.add(run);
    return () => {
      waiting.delete(run);
    };
  },
  afterMillis: () => () => undefined,
  markPlaces,
  lineDrag: startLineDrag,
  builderInsets,
});

/** The roles of the lines of one GeoJSON write. */
const writtenRoles = (write: unknown): ReadonlyArray<unknown> =>
  typeof write === "object" && write !== null && "features" in write && Arr.isArray(write.features)
    ? Arr.map(write.features, (feature: unknown) =>
        typeof feature === "object" &&
        feature !== null &&
        "properties" in feature &&
        typeof feature.properties === "object" &&
        feature.properties !== null &&
        "role" in feature.properties
          ? feature.properties.role
          : null,
      )
    : [];

/** A fresh map module on the fake MapLibre, so the WebGL probe of each test starts without an answer. */
const loadMount: Effect.Effect<LeveretMapModule> = Effect.promise(
  () => import("../src/app/map/mountMap.ts"),
);

const mount = (
  mapModule: LeveretMapModule,
  interactive: MapOptions["interactive"],
  events: Array<MapEvent> = [],
) =>
  mapModule.mountLeveretMap(
    document.createElement("div"),
    options(interactive),
    route(COORDINATES),
    (event) => events.push(event),
  );

const lastMap = Effect.sync(() => fake.Map.instances.at(-1));

describe("the map mount", () => {
  let getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext");

  beforeEach(() => {
    vi.resetModules();
    vi.doMock("maplibre-gl", () => fake);
    fake.Map.instances.length = 0;
    fake.Marker.instances.length = 0;
    waiting.clear();
    FakeIntersectionObserver.instances.length = 0;
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(probeContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.effect("ends without a highlight when a clear follows a select during an update", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const map = mount(mapModule, "view");
      const target = yield* lastMap;
      target?.fire("style.load");
      target?.fire("load");
      const source = target?.source;
      if (source !== undefined) {
        source.busy = false;
      }
      map.setData(withHighlight);
      expect(target?.isStyleLoaded()).toBe(false);
      map.setData(route(COORDINATES));
      expect(writtenRoles(source?.writes.at(-1))).toStrictEqual(["line"]);
    }),
  );

  it.effect("hides a distance pin under another mark until the zoom sets them apart", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const map = mount(mapModule, "view");
      const target = yield* lastMap;
      target?.fire("style.load");
      const pin = (label: string, lon: number) =>
        ({ kind: "distance", label, lon, lat: 52 }) as const;
      map.setData({
        ...route(COORDINATES),
        marks: [
          pin("1", 5.05),
          pin("2", 5.1),
          pin("3", 5.055),
          pin("4", 5.005),
          { ...pin("", 5), kind: "start" },
          pin("5", 5.205),
          { ...pin("", 5.2), kind: "finish" },
        ],
      });
      const shown = () =>
        Arr.map(
          Arr.filter(
            fake.Marker.instances.slice(-7),
            ({ element }) => element.style.visibility !== "hidden",
          ),
          ({ element }) => element.textContent,
        );
      expect(shown()).toStrictEqual(["1", "2", "", ""]);
      if (target !== undefined) {
        target.scale = 10_000;
      }
      target?.fire("zoom");
      expect(shown()).toStrictEqual(["1", "2", "3", "4", "", "5", ""]);
    }),
  );

  it.effect("sets the start of a loop to the left of the finish, and leaves a clear pair", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const map = mount(mapModule, "view");
      const target = yield* lastMap;
      target?.fire("style.load");
      const offsets = (finishLon: number) => {
        map.setData({
          ...route(COORDINATES),
          marks: [
            { kind: "finish", label: "", lon: finishLon, lat: 52 },
            { kind: "start", label: "", lon: 5, lat: 52 },
          ],
        });
        return Arr.map(
          fake.Marker.instances.slice(-2),
          ({ element, offset }) => `${element.dataset["kind"]} ${Math.round(offset[0])}`,
        );
      };
      expect(offsets(5)).toStrictEqual(["finish 10", "start -10"]);
      expect(offsets(5.012)).toStrictEqual(["finish 4", "start -4"]);
      expect(offsets(5.05)).toStrictEqual(["finish 0", "start 0"]);
    }),
  );

  it.effect("keeps a distance pin clear of the moved start and finish of a loop", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const map = mount(mapModule, "view");
      const target = yield* lastMap;
      target?.fire("style.load");
      const mark = (kind: "start" | "finish" | "distance", label: string, lon: number) =>
        ({ kind, label, lon, lat: 52 }) as const;
      map.setData({
        ...route(COORDINATES),
        marks: [
          mark("distance", "1", 5.022),
          mark("distance", "2", 4.978),
          mark("distance", "3", 5.031),
          mark("distance", "4", 4.969),
          mark("finish", "", 5),
          mark("start", "", 5),
        ],
      });
      const visible = Arr.map(
        Arr.filter(
          fake.Marker.instances.slice(-6),
          ({ element }) => element.style.visibility !== "hidden",
        ),
        ({ element }) => element.textContent,
      );
      expect(visible).toStrictEqual(["3", "4", "", ""]);
    }),
  );

  it.effect("adds the chevron as a distance field when the style misses it", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      mount(mapModule, "view");
      const target = yield* lastMap;
      target?.resolveImage("other");
      expect(target?.images).toHaveLength(0);
      target?.resolveImage("leveret-chevron");
      const data = new Uint8ClampedArray([
        255, 255, 255, 0, 255, 255, 255, 64, 255, 255, 255, 192, 255, 255, 255, 255,
      ]);
      expect(target?.images).toStrictEqual([
        ["leveret-chevron", { width: 2, height: 2, data }, { sdf: true }],
      ]);
    }),
  );

  it.effect("writes the latest data once the route source exists", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const map = mount(mapModule, "view");
      const target = yield* lastMap;
      const source = target?.source;
      if (target !== undefined) {
        target.source = undefined;
      }
      map.setData(withHighlight);
      map.setData(route(COORDINATES));
      expect(source?.writes).toHaveLength(0);
      if (target !== undefined) {
        target.source = source;
      }
      target?.fire("styledata");
      expect(source?.writes).toHaveLength(1);
      expect(writtenRoles(source?.writes.at(-1))).toStrictEqual(["line"]);
      target?.fire("styledata");
      expect(source?.writes).toHaveLength(1);
    }),
  );

  it.effect("gives the arrow keys to a review map and not to a card map", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      mount(mapModule, "view");
      expect((yield* lastMap)?.options["keyboard"]).toBe(true);
      mount(mapModule, "edit");
      expect((yield* lastMap)?.options["keyboard"]).toBe(true);
      mount(mapModule, "none");
      for (const observer of FakeIntersectionObserver.instances) {
        observer.enter();
      }
      expect((yield* lastMap)?.options["keyboard"]).toBe(false);
      expect((yield* lastMap)?.options["interactive"]).toBe(false);
    }),
  );

  it.effect(
    "probes WebGL once per page, and for a card only when the card nears the viewport",
    () =>
      Effect.gen(function* () {
        const mapModule = yield* loadMount;
        for (const _card of Arr.range(1, 5)) {
          mount(mapModule, "none");
        }
        expect(getContext).not.toHaveBeenCalled();
        expect(fake.Map.instances).toHaveLength(0);
        for (const observer of FakeIntersectionObserver.instances) {
          observer.enter();
        }
        expect(getContext).toHaveBeenCalledTimes(1);
        expect(fake.Map.instances).toHaveLength(5);
        mount(mapModule, "view");
        expect(getContext).toHaveBeenCalledTimes(1);
      }),
  );

  it.effect("reports the camera centre at load and after a keyboard pan", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const events: Array<MapEvent> = [];
      const map = mount(mapModule, "edit", events);
      const target = yield* lastMap;
      target?.fire("load");
      expect(events.at(-1)).toMatchObject({ type: "moved", center: { lon: 5, lat: 52 } });
      map.panBy(100, 0);
      expect(target?.pans).toStrictEqual([[100, 0]]);
      if (target !== undefined) {
        target.center = { lat: 52, lng: 5.002 };
      }
      target?.fire("moveend");
      expect(events.at(-1)).toMatchObject({ type: "moved", center: { lon: 5.002, lat: 52 } });
    }),
  );

  it.effect("adds a waypoint with a drag of the line, and only on a map to edit", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const withLeg: MapData = {
        ...route(COORDINATES),
        legs: [
          {
            from: { lon: 0.1, lat: 0.1 },
            to: { lon: 0.5, lat: 0.1 },
            coordinates: [
              [0.1, 0.1],
              [0.5, 0.1],
            ],
          },
        ],
      };
      const inserted = (interactive: MapOptions["interactive"]): ReadonlyArray<MapEvent> => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const events: Array<MapEvent> = [];
        const map = mapModule.mountLeveretMap(host, options(interactive), withLeg, (event) =>
          events.push(event),
        );
        for (const [type, clientY] of [
          ["pointerdown", 100],
          ["pointermove", 200],
          ["pointerup", 200],
        ] as const) {
          const buttons = type === "pointerup" ? 0 : 1;
          host.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerType: "mouse",
              buttons,
              clientX: 300,
              clientY,
            }),
          );
        }
        map.remove();
        host.remove();
        return Arr.filter(events, (event) => event.type === "waypointInserted");
      };
      expect(inserted("edit")).toStrictEqual([
        {
          type: "waypointInserted",
          lon: 0.3,
          lat: 0.2,
          anchorLon: expect.closeTo(0.3, 9),
          anchorLat: 0.1,
        },
      ]);
      expect(inserted("view")).toStrictEqual([]);
    }),
  );

  it.effect("fits a route that is outside the view, and leaves one inside it", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const host = document.createElement("div");
      Object.defineProperties(host, { clientWidth: { value: 1000 }, clientHeight: { value: 700 } });
      const map = mapModule.mountLeveretMap(
        host,
        options("edit"),
        route(COORDINATES),
        () => undefined,
      );
      const target = yield* lastMap;
      const count = target?.fits.length ?? 0;
      // The fake map has the north at the bottom.
      map.setData({ ...route(COORDINATES), bounds: [0.1, 0.6, 0.9, 0.1] });
      map.fitOutside();
      expect(target?.fits).toHaveLength(count);
      map.setData({ ...route(COORDINATES), bounds: [0.1, 0.6, 1.1, 0.1] });
      map.fitOutside();
      expect(target?.fits).toHaveLength(count + 1);
      // The place search, the buttons and the tools at the foot stay free of the route.
      expect(target?.fits.at(-1)).toMatchObject({ padding: { top: 70, right: 70, bottom: 96 } });
    }),
  );

  it.effect("keeps a fitted route clear of the place search on a low map", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const host = document.createElement("div");
      Object.defineProperties(host, { clientWidth: { value: 288 }, clientHeight: { value: 276 } });
      mapModule.mountLeveretMap(host, options("edit"), route(COORDINATES), () => undefined).fit();
      expect((yield* lastMap)?.fits.at(-1)).toMatchObject({ padding: { top: 80, bottom: 148 } });
    }),
  );

  it.effect("flies to a place, and moves at once for a runner who prefers less motion", () =>
    Effect.gen(function* () {
      const mapModule = yield* loadMount;
      const place = { center: [5.88, 52.12], zoom: 14 };
      mount(mapModule, "edit").moveTo(5.88, 52.12, 14);
      expect((yield* lastMap)?.moves).toStrictEqual([["fly", { ...place, duration: 1200 }]]);
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      mount(mapModule, "edit").moveTo(5.88, 52.12, 14);
      expect((yield* lastMap)?.moves).toStrictEqual([["jump", place]]);
    }),
  );

  describe("an error before the map is ready", () => {
    const error = { message: "Request failed" };
    const tileError = { error, sourceId: "leveret", tile: { state: "errored" } };
    const tile = { sourceId: "leveret", tile: { state: "loaded", latestFeatureIndex: {} } };
    const routeTile = { sourceId: "leveret-route", tile: { state: "loaded" } };

    /** Fires the events on a new map and tells what the map reported. */
    const play = (events: ReadonlyArray<readonly [string, unknown]>, after = () => {}) =>
      Effect.gen(function* () {
        const mapModule = yield* loadMount;
        const reports: Array<MapEvent> = [];
        mount(mapModule, "edit", reports);
        const target = yield* lastMap;
        for (const [type, event] of events) {
          target?.fire(type, event);
        }
        after();
        // The map leaves the page in a microtask after a failure.
        yield* Effect.promise(() => Promise.resolve());
        return { types: Arr.map(reports, (event) => event.type), removed: target?.removed };
      });

    it.effect("keeps the map when one tile fails", () =>
      Effect.gen(function* () {
        const result = yield* play([
          ["error", tileError],
          ["sourcedata", tile],
          ["load", {}],
        ]);
        expect(result).toStrictEqual({ types: ["ready", "moved"], removed: false });
      }),
    );

    it.effect("gives the fallback when no tile loads", () =>
      Effect.gen(function* () {
        const result = yield* play([
          ["sourcedata", routeTile],
          ["error", tileError],
          ["error", tileError],
          ["load", {}],
        ]);
        expect(result).toStrictEqual({ types: ["failed"], removed: true });
      }),
    );

    // MapLibre reports a tile with status 404 as loaded, without a feature index and without an error.
    it.effect("gives the fallback when each tile is absent", () =>
      Effect.gen(function* () {
        const absent = { sourceId: "leveret", tile: { state: "loaded" } };
        const result = yield* play([
          ["sourcedata", absent],
          ["sourcedata", absent],
          ["load", {}],
        ]);
        expect(result).toStrictEqual({ types: ["failed"], removed: true });
      }),
    );

    it.effect("gives the fallback when no tile gets an answer before the time limit", () =>
      Effect.gen(function* () {
        const result = yield* play([["sourcedata", routeTile]], passTileLimit);
        expect(result).toStrictEqual({ types: ["failed"], removed: true });
        expect(waiting.size).toBe(0);
      }),
    );

    it.effect("shows the tiles that loaded when another tile gets no answer", () =>
      Effect.gen(function* () {
        const result = yield* play([["sourcedata", tile]], passTileLimit);
        expect(result).toStrictEqual({ types: ["ready", "moved"], removed: false });
        (yield* lastMap)?.fire("load");
        expect(waiting.size).toBe(0);
      }),
    );

    it.effect("ends the wait for the tiles when the map is ready", () =>
      Effect.gen(function* () {
        yield* play([
          ["sourcedata", tile],
          ["load", {}],
        ]);
        expect(waiting.size).toBe(0);
      }),
    );

    it.effect("gives the fallback when the style fails", () =>
      Effect.gen(function* () {
        const result = yield* play([["error", { error }]]);
        expect(result).toStrictEqual({ types: ["failed"], removed: true });
      }),
    );
  });

  it.effect("reports a failure and starts no map without WebGL", () =>
    Effect.gen(function* () {
      getContext.mockReturnValue(null);
      const mapModule = yield* loadMount;
      const events: Array<MapEvent> = [];
      mount(mapModule, "view", events);
      mount(mapModule, "view", events);
      expect(fake.Map.instances).toHaveLength(0);
      expect(events).toStrictEqual([
        { type: "failed", reason: "This browser cannot draw maps." },
        { type: "failed", reason: "This browser cannot draw maps." },
      ]);
      expect(getContext).toHaveBeenCalledTimes(1);
    }),
  );
});

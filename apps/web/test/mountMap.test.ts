// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { leveretMapStyle } from "@leveret/tokens/mapStyle";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { MapData } from "../src/app/map/mapData.ts";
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
    readonly handlers: Array<{ readonly type: string; readonly run: () => void }> = [];
    source: FakeGeoJSONSource | undefined = new FakeGeoJSONSource();
    readonly touchZoomRotate = { disableRotation: (): void => undefined };
    constructor(options: Readonly<Record<string, unknown>>) {
      this.options = options;
      FakeMap.instances.push(this);
    }
    on(type: string, run: () => void): this {
      this.handlers.push({ type, run });
      return this;
    }
    fire(type: string): void {
      for (const handler of this.handlers) {
        if (handler.type === type) {
          handler.run();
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
    getZoom(): number {
      return 10;
    }
    resize(): void {}
    fitBounds(): void {}
    remove(): void {}
    setStyle(): void {}
    zoomTo(): void {}
  }

  class FakeMarker {
    setLngLat(): this {
      return this;
    }
    addTo(): this {
      return this;
    }
    on(): this {
      return this;
    }
    remove(): void {}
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

const options = (interactive: MapOptions["interactive"]): MapOptions => ({
  style: leveretMapStyle({ theme: "web", tiles: null, glyphs: null }),
  interactive,
  gestureText: { desktop: "Use two fingers", touch: "Use two fingers" },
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

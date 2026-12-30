// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { nearestPlace, nearestSorted } from "@leveret/ui/scrub/nearest";
import { drawCursor } from "@leveret/ui/scrub/ScrubCursor";
import { mapReadout, scrubChannel, type ScrubSource } from "@leveret/ui/scrub/scrubChannel";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { builderInsets } from "../src/app/map/builderInsets.ts";
import { startLineDrag } from "../src/app/map/lineDrag.ts";
import type { MapData } from "../src/app/map/mapData.ts";
import { intoRange } from "../src/app/map/mapInsets.ts";
import type { LeveretMap, LeveretMapModule } from "../src/app/map/protocol.ts";
import { leveretMapStyle } from "@leveret/tokens/mapStyle";

const WIDTH = 900;
const HEIGHT = 600;

/** A fake of the parts of MapLibre that a scrub uses. One degree is 1000 pixels. */
const fake = (() => {
  class FakeMap {
    static last: FakeMap | undefined = undefined;
    readonly host: unknown;
    readonly handlers: Array<{ readonly type: string; readonly run: (event: unknown) => void }> =
      [];
    readonly eases: Array<unknown> = [];
    readonly fits: Array<unknown> = [];
    readonly jumps: Array<unknown> = [];
    readonly gestures: Array<string> = [];
    readonly styles: Array<unknown> = [];
    readonly source = { writes: 0, setData: (): void => void (this.source.writes += 1) };
    readonly touchZoomRotate = { disableRotation: (): void => undefined };
    readonly cooperativeGestures = {
      disable: (): void => void this.gestures.push("off"),
      enable: (): void => void this.gestures.push("on"),
    };
    constructor(options: { readonly container: unknown }) {
      this.host = options.container;
      FakeMap.last = this;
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
    getContainer(): unknown {
      return this.host;
    }
    getSource(): { setData: () => void } {
      return this.source;
    }
    isStyleLoaded(): boolean {
      return true;
    }
    isMoving(): boolean {
      return false;
    }
    /** The canvas in its container, as the map puts it in the host. */
    readonly canvas = document.createElement("canvas");
    getCanvas(): HTMLElement {
      return this.canvas;
    }
    getCenter(): { readonly lat: number; readonly lng: number } {
      return { lng: 0.45, lat: 0.3 };
    }
    getZoom(): number {
      return 10;
    }
    project([lng, lat]: readonly [number, number]): { readonly x: number; readonly y: number } {
      return { x: lng * 1000, y: lat * 1000 };
    }
    unproject([x, y]: readonly [number, number]): readonly [number, number] {
      return [x / 1000, y / 1000];
    }
    easeTo(move: unknown): void {
      this.eases.push(move);
    }
    fitBounds(_bounds: unknown, move: unknown): void {
      this.fits.push(move);
    }
    jumpTo(view: unknown): void {
      this.jumps.push(view);
    }
    setStyle(style: unknown): void {
      this.styles.push(style);
    }
    setMissingStyleImageResolver(): void {}
    resize(): void {}
    zoomTo(): void {}
    remove(): void {}
  }
  class FakeMarker {
    readonly element: HTMLElement;
    constructor(options: { readonly element: HTMLElement }) {
      this.element = options.element;
    }
    setLngLat([lng, lat]: readonly [number, number]): this {
      this.element.dataset["at"] = `${lng},${lat}`;
      return this;
    }
    addTo(map: FakeMap): this {
      if (map.host instanceof HTMLElement) {
        map.host.appendChild(this.element);
      }
      return this;
    }
    remove(): void {
      this.element.remove();
    }
    on(): this {
      return this;
    }
    setOffset(): this {
      return this;
    }
    getElement(): HTMLElement {
      return this.element;
    }
  }
  return { Map: FakeMap, Marker: FakeMarker, GeoJSONSource: Object };
})();

/** A track on one row at 300 pixels from the top: sample 0, 10, 20 and so on, each 100 pixels. */
const track: MapData["track"] = Arr.makeBy(12, (at) => ({
  index: at * 10,
  lon: at / 10,
  lat: 0.3,
}));

const data: MapData = {
  lines: [],
  marks: [],
  waypoints: [],
  track,
  bounds: [0, 0, 1, 1],
};

const probeContext = {
  canvas: document.createElement("canvas"),
  transferFromImageBitmap: (): void => undefined,
  getExtension: (): null => null,
};

/** The delayed calls of the map that no one cancelled. */
const delays = new Set<{ readonly millis: number; readonly run: () => void }>();

const frames: Array<() => void> = [];
const passFrame = (): void => {
  for (const run of frames.splice(0)) {
    run();
  }
};

const sized = (width: number, height: number): HTMLElement => {
  const host = document.createElement("div");
  Object.defineProperties(host, {
    clientWidth: { value: width },
    clientHeight: { value: height },
  });
  document.body.appendChild(host);
  return host;
};

const loadMount: Effect.Effect<LeveretMapModule> = Effect.promise(
  () => import("../src/app/map/mountMap.ts"),
);

const started = (key: string, interactive: "view" | "edit", height = HEIGHT, width = WIDTH) =>
  Effect.gen(function* () {
    const mapModule = yield* loadMount;
    const channel = scrubChannel(key);
    const host = sized(width, height);
    const map: LeveretMap = mapModule.mountLeveretMap(
      host,
      {
        style: leveretMapStyle({ theme: "light", tiles: null, glyphs: null }),
        chevron: { id: "leveret-chevron", size: 1, alpha: [0] },
        interactive,
        scrub: { channel, nearestPlace, nearestSorted, readout: mapReadout },
        gestureText: { desktop: "", touch: "" },
        afterTileLimit: () => () => undefined,
        afterMillis: (millis, run) => {
          const task = { millis, run };
          delays.add(task);
          return () => delays.delete(task);
        },
        markPlaces: () => [],
        lineDrag: startLineDrag,
        builderInsets,
      },
      data,
      () => undefined,
    );
    fake.Map.last?.fire("style.load");
    fake.Map.last?.fire("load");
    const point = (index: number, source: ScrubSource): void => {
      channel.publish({ index, source });
      passFrame();
    };
    return {
      map,
      channel,
      host,
      point,
      target: () => fake.Map.last,
      puck: () => host.querySelector<HTMLElement>(".rr-map-puck"),
      pointer: (type: string, x: number, y: number): void => {
        fake.Map.last?.fire(type, { point: { x, y }, lngLat: { lng: 0, lat: 0 } });
        passFrame();
      },
    };
  });

describe("the scrub of a live map", () => {
  beforeEach(() => {
    vi.resetModules();
    delays.clear();
    vi.doMock("maplibre-gl", () => fake);
    frames.length = 0;
    vi.stubGlobal("requestAnimationFrame", (run: () => void): number => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", (): void => undefined);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(probeContext);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.effect("puts the puck at the track point nearest to the sample", () =>
    Effect.gen(function* () {
      const { channel, map, point, puck } = yield* started("follow", "view");
      channel.describeWith(() => ({
        distance: "3.24 km",
        time: "14:32",
        pace: null,
        power: "287 W",
        heartRate: null,
        elevation: null,
        grade: null,
        step: null,
      }));
      expect(puck()).toBeNull();
      point(34, "chart");
      expect(puck()?.dataset["at"]).toBe("0.3,0.3");
      expect(puck()?.textContent).toBe("3.24 km, 14:32287 W");
      channel.publish(null);
      passFrame();
      expect(puck()).toBeNull();
      map.remove();
    }),
  );

  it.effect("publishes the sample within 24 pixels of the pointer", () =>
    Effect.gen(function* () {
      const { channel, host, map, pointer } = yield* started("reach", "view");
      pointer("mousemove", 410, 320);
      expect(channel.current()).toStrictEqual({ index: 40, source: "map" });
      pointer("mousemove", 410, 330);
      expect(channel.current()).toBeNull();
      pointer("mousemove", 410, 320);
      host.dispatchEvent(new Event("mouseleave"));
      expect(channel.current()).toBeNull();
      map.remove();
    }),
  );

  it.effect("holds a clicked point until the chart chooses another", () =>
    Effect.gen(function* () {
      const { channel, host, map, point, pointer } = yield* started("pin", "view");
      pointer("click", 500, 300);
      pointer("mousemove", 100, 300);
      host.dispatchEvent(new Event("mouseleave"));
      expect(channel.current()?.index).toBe(50);
      point(70, "chart");
      pointer("mousemove", 100, 300);
      expect(channel.current()).toStrictEqual({ index: 10, source: "map" });
      map.remove();
    }),
  );

  it.effect("leaves the clicks of the builder to the waypoints", () =>
    Effect.gen(function* () {
      const { channel, map, pointer } = yield* started("edit", "edit");
      pointer("click", 500, 300);
      expect(channel.current()).toBeNull();
      map.remove();
    }),
  );

  it.effect("lets go of the hovered point when a drag of the line adds a waypoint", () =>
    Effect.gen(function* () {
      const { channel, host, map, pointer } = yield* started("insert", "edit");
      const [from, to] = [
        { lon: 0.1, lat: 0.3 },
        { lon: 0.9, lat: 0.3 },
      ];
      const coordinates = [
        [0.1, 0.3],
        [0.9, 0.3],
      ] as const;
      map.setData({ ...data, legs: [{ from, to, coordinates }] });
      pointer("mousemove", 500, 300);
      expect(channel.current()?.index).toBe(50);
      for (const [type, clientY, buttons] of [
        ["pointerdown", 300, 1],
        ["pointermove", 400, 1],
        ["pointerup", 400, 0],
      ] as const) {
        const at = { clientX: 500, clientY, buttons };
        host.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", ...at }));
      }
      expect(channel.current()).toBeNull();
      map.remove();
    }),
  );

  it.effect("pans only the expanded map, and only for a puck outside the view", () =>
    Effect.gen(function* () {
      const { map, point, target } = yield* started("pan", "view");
      point(110, "chart");
      expect(target()?.eases).toHaveLength(0);
      map.setExpanded(true);
      point(50, "chart");
      expect(target()?.eases).toHaveLength(0);
      point(110, "chart");
      // The puck at x 1100 moves to 48 pixels from the buttons: 1100 - (900 - 50 - 48) = 298.
      expect(target()?.eases).toStrictEqual([{ center: [0.748, 0.3], duration: 200 }]);
      map.remove();
    }),
  );

  it.effect("clears a pinned or hovered point when the map goes back into the page", () =>
    Effect.gen(function* () {
      const { channel, map, pointer, puck } = yield* started("close", "view");
      for (const type of ["mousemove", "click"]) {
        map.setExpanded(true);
        pointer(type, 500, 300);
        expect(channel.current()?.index).toBe(50);
        map.setExpanded(false);
        passFrame();
        expect(channel.current()).toBeNull();
        expect(puck()).toBeNull();
      }
      pointer("mousemove", 100, 300);
      expect(channel.current()?.index).toBe(10);
      map.remove();
    }),
  );

  it.effect("pans a puck out from under the lens panel and the buttons of a phone", () =>
    Effect.gen(function* () {
      const { map, point, target } = yield* started("chrome", "view", 844, 390);
      map.setExpanded(true);
      const at = (lon: number, lat: number): void => {
        map.setData({ ...data, track: [{ index: 0, lon, lat }] });
        point(0, "strip");
      };
      at(0.2, 0.05);
      // 84 pixels of panel and 48 of margin: the puck moves from y 50 to y 132.
      expect(target()?.eases.at(-1)).toMatchObject({ center: [0.195, 0.34] });
      at(0.35, 0.4);
      // 50 pixels of buttons and 48 of margin: the puck moves from x 350 to x 292.
      expect(target()?.eases.at(-1)).toMatchObject({ center: [0.253, 0.422] });
      const count = target()?.eases.length;
      at(0.2, 0.4);
      expect(target()?.eases).toHaveLength(count ?? 0);
      map.remove();
    }),
  );

  it.effect("puts the readout under the puck below the lens panel", () =>
    Effect.gen(function* () {
      const { map, point, puck } = yield* started("legend", "view", 844, 390);
      map.setExpanded(true);
      map.setData({ ...data, track: [{ index: 0, lon: 0.2, lat: 0.14 }] });
      point(0, "strip");
      expect(puck()?.dataset["side"]).toBe("below");
      map.remove();
    }),
  );

  it("moves to the middle of a free part without room", () => {
    expect(intoRange(106, 132, 80)).toBe(0);
    expect(intoRange(140, 132, 80)).toBe(34);
  });

  it.effect("keeps the help text of a blocked wheel until MapLibre hides it", () =>
    Effect.gen(function* () {
      const { host, map, target } = yield* started("wheel", "view");
      const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
      const seen: Array<string> = [];
      const inner = host.appendChild(document.createElement("div"));
      inner.addEventListener("wheel", () => seen.push("wheel"));
      const wheel = (): boolean => inner.dispatchEvent(new Event("wheel", { bubbles: true }));
      target()?.fire("cooperativegestureprevented");
      clock.mockReturnValue(1030);
      map.setExpanded(true);
      wheel();
      expect(target()?.gestures).toStrictEqual([]);
      expect(seen).toStrictEqual([]);
      const [wait] = delays;
      expect(wait?.millis).toBe(90);
      wait?.run();
      wheel();
      expect(target()?.gestures).toStrictEqual(["off"]);
      expect(seen).toStrictEqual(["wheel"]);
      map.setExpanded(false);
      target()?.fire("cooperativegestureprevented");
      map.setExpanded(true);
      expect(delays.size).toBe(1);
      map.setExpanded(false);
      expect(delays.size).toBe(0);
      expect(target()?.gestures).toStrictEqual(["off", "on", "on"]);
      map.remove();
    }),
  );

  it.effect("puts the readout under a puck near the top and away from a side", () =>
    Effect.gen(function* () {
      const { map, point, puck } = yield* started("flip", "view");
      point(50, "chart");
      expect(puck()?.dataset["side"]).toBe("above");
      map.setData({ ...data, track: [{ index: 0, lon: 0.5, lat: 0.01 }] });
      point(0, "chart");
      expect(puck()?.dataset["side"]).toBe("below");
      map.remove();
    }),
  );

  it.effect("fits above the dock while expanded, and restores the view of the runner", () =>
    Effect.gen(function* () {
      const { map, target } = yield* started("expand", "view");
      map.fit();
      expect(target()?.fits.at(-1)).toMatchObject({ padding: { bottom: 24 } });
      map.zoomBy(1);
      map.setExpanded(true);
      expect(target()?.fits.at(-1)).toMatchObject({ padding: { bottom: 24 + 172 } });
      map.setExpanded(false);
      expect(target()?.jumps.at(-1)).toStrictEqual({ center: [0.45, 0.3], zoom: 10 });
      expect(target()?.gestures).toStrictEqual(["off", "on"]);
      map.remove();
    }),
  );

  it.effect("leaves room for the data in a window that the dock almost covers", () =>
    Effect.gen(function* () {
      const { map, target } = yield* started("short", "view", 220);
      map.setExpanded(true);
      // 220 minus two paddings of 24 minus the smallest height of 48 leaves 124 for the dock.
      expect(target()?.fits.at(-1)).toMatchObject({ padding: { bottom: 24 + 124 } });
      map.remove();
    }),
  );

  it.effect("writes new colours to the source and keeps the style", () =>
    Effect.gen(function* () {
      const { map, target } = yield* started("lens", "view");
      const before = target()?.source.writes ?? 0;
      map.setData({
        ...data,
        lines: [
          {
            role: "line",
            tone: "run",
            color: "#112233",
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
      });
      expect(target()?.source.writes).toBe(before + 1);
      expect(target()?.styles).toHaveLength(0);
      map.remove();
    }),
  );
});

describe("the scrub cursor", () => {
  const args = {
    scrubKey: "cursor",
    source: "chart",
    xs: [0, 0.25, 0.5, 0.75, 1],
    bottom: 1,
    lanes: [{ chip: "power", ys: [0.1, 0.2, null, 0.4, 0.5] }],
    keys: true,
  } as const;

  beforeEach(() => {
    frames.length = 0;
    vi.stubGlobal("requestAnimationFrame", (run: () => void): number => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", (): void => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  /** A mounted cursor in a drawing of 400 pixels. The channel has one more user, as on a page. */
  const mounted = () => {
    const drawing = document.createElement("div");
    const cursor = document.createElement("div");
    drawing.appendChild(cursor);
    document.body.appendChild(drawing);
    vi.spyOn(drawing, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 100));
    const channel = scrubChannel("cursor");
    channel.subscribe(() => undefined);
    const { stop } = drawCursor(cursor, args);
    return { drawing, cursor, channel, stop };
  };

  it("publishes the sample under the pointer and draws the line there", () => {
    const { channel, cursor, drawing, stop } = mounted();
    drawing.dispatchEvent(new MouseEvent("pointermove", { clientX: 290 }));
    expect(channel.current()).toStrictEqual({ index: 3, source: "chart" });
    passFrame();
    expect(cursor.dataset["shown"]).toBe("true");
    expect(cursor.style.getPropertyValue("--rr-scrub-x")).toBe("75%");
    drawing.dispatchEvent(new MouseEvent("pointerleave"));
    passFrame();
    expect(cursor.dataset["shown"]).toBe("false");
    stop();
  });

  it("moves with the keys and tells the point to a screen reader", () => {
    const { channel, drawing, stop } = mounted();
    drawing.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    passFrame();
    expect(channel.current()).toStrictEqual({ index: 4, source: "keys" });
    expect(drawing.getAttribute("aria-valuenow")).toBe("4");
    stop();
  });

  it("clears its point when the element goes away", () => {
    const { channel, drawing, stop } = mounted();
    drawing.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    stop();
    expect(channel.current()).toBeNull();
  });
});

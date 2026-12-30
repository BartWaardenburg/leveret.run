// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { BrowserHost } from "effect/ui/html";
import { type LineDrag, type LineInsert, startLineDrag } from "../src/app/map/lineDrag.ts";
import type { MapData } from "../src/app/map/mapData.ts";
import {
  fitSketch,
  panSketch,
  sketchAt,
  type SketchEvent,
  SketchMap,
  sketchShows,
} from "../src/app/map/SketchMap.ts";

/** The top left corner of the host on the screen, in pixels. */
const CORNER = { left: 100, top: 50 };

/** Two legs: 400 pixels to the right, then 400 pixels down. One degree is 1000 pixels. */
const W1 = { lon: 0.1, lat: 0.1 };
const W2 = { lon: 0.5, lat: 0.1 };
const W3 = { lon: 0.5, lat: 0.5 };

const data: MapData = {
  lines: [],
  marks: [],
  waypoints: [
    { id: "w1", ...W1, selected: false },
    { id: "w2", ...W2, selected: false },
    { id: "w3", ...W3, selected: false },
  ],
  track: [],
  legs: [
    {
      from: W1,
      to: W2,
      coordinates: [
        [0.1, 0.1],
        [0.5, 0.1],
      ],
    },
    {
      from: W2,
      to: W3,
      coordinates: [
        [0.5, 0.1],
        [0.5, 0.5],
      ],
    },
  ],
  bounds: [0.1, 0.1, 0.5, 0.5],
};

/** Gives an element its box on the screen: 800 by 600 pixels at `CORNER`. */
const placeHost = (host: HTMLElement): void => {
  host.getBoundingClientRect = () => new DOMRect(CORNER.left, CORNER.top, 800, 600);
  Object.defineProperties(host, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
};

/** A host with its layer, at `CORNER` on the screen. */
const stage = () => {
  const host = document.createElement("div");
  const layer = document.createElement("div");
  host.appendChild(layer);
  document.body.appendChild(host);
  placeHost(host);
  return { host, layer };
};

/** Sends a pointer event at a pixel of the host. */
const point = (
  host: HTMLElement,
  type: string,
  [x, y]: readonly [number, number],
  options: PointerEventInit = {},
): void => {
  host.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      pointerType: "mouse",
      buttons: type === "pointerdown" ? 1 : 0,
      clientX: CORNER.left + x,
      clientY: CORNER.top + y,
      ...options,
    }),
  );
};

/** The insert within the rounding of its sums. */
const near = (insert: LineInsert) => ({
  lon: expect.closeTo(insert.lon, 9),
  lat: expect.closeTo(insert.lat, 9),
  anchorLon: expect.closeTo(insert.anchorLon, 9),
  anchorLat: expect.closeTo(insert.anchorLat, 9),
});

const HELD = { buttons: 1 };
const FINGER = { pointerType: "touch", buttons: 1, isPrimary: true };
const SECOND_FINGER = { ...FINGER, pointerId: 2, isPrimary: false };

describe("the drag of the route line", () => {
  const waits = new Set<{ readonly millis: number; readonly run: () => void }>();
  let inserts: Array<LineInsert> = [];
  let taken = 0;
  let parts = stage();
  let drag: LineDrag | null = null;
  let current = data;

  const state = (): string | undefined => parts.host.dataset["insert"];
  const handleAt = (): string | undefined =>
    parts.layer.querySelector<SVGElement>(".rr-insert-handle")?.style.transform;
  const dashes = (): ReadonlyArray<string> =>
    Arr.map([...parts.layer.querySelectorAll("line")], (line) =>
      Arr.join(
        Arr.map(["x1", "y1", "x2", "y2"], (name) => line.getAttribute(name) ?? ""),
        " ",
      ),
    );

  beforeEach(() => {
    waits.clear();
    inserts = [];
    taken = 0;
    current = data;
    parts = stage();
    drag = startLineDrag({
      ...parts,
      view: () => ({
        data: current,
        project: ({ lat, lon }) => ({ x: lon * 1000, y: lat * 1000 }),
        unproject: ({ x, y }) => ({ lon: x / 1000, lat: y / 1000 }),
      }),
      afterMillis: (millis, run) => {
        const wait = { millis, run };
        waits.add(wait);
        return () => {
          waits.delete(wait);
        };
      },
      onTake: () => {
        taken += 1;
      },
      onInsert: (insert) => {
        inserts = [...inserts, insert];
      },
    });
  });

  afterEach(() => {
    drag?.remove();
    parts.host.remove();
  });

  it.each([
    ["12 pixels from the line", [300, 112], "hover"],
    ["13 pixels from the line", [300, 113], undefined],
    ["17 pixels from a waypoint", [117, 100], "hover"],
    ["16 pixels from a waypoint", [116, 100], undefined],
  ] as const)("shows the handle by the reach: %s", (_name, at, expected) => {
    point(parts.host, "pointermove", at);
    expect(state()).toBe(expected);
  });

  it("shows the handle on the line and hides it when the pointer leaves", () => {
    point(parts.host, "pointermove", [300, 108]);
    expect(handleAt()).toBe("translate(300px, 100px)");
    point(parts.host, "pointerleave", [300, 108]);
    expect(state()).toBeUndefined();
  });

  it("draws two dashed lines to the waypoints of the leg and gives one waypoint", () => {
    point(parts.host, "pointerdown", [508, 300]);
    point(parts.host, "pointermove", [600, 320], HELD);
    expect(state()).toBe("drag");
    expect(handleAt()).toBe("translate(600px, 320px)");
    expect(dashes()).toStrictEqual(["500 100 600 320", "500 500 600 320"]);
    point(parts.host, "pointerup", [600, 320]);
    expect(inserts).toStrictEqual([near({ lon: 0.6, lat: 0.32, anchorLon: 0.5, anchorLat: 0.3 })]);
    expect(state()).toBeUndefined();
  });

  it("puts the waypoint on the line for a release under 4 pixels", () => {
    point(parts.host, "pointerdown", [300, 108]);
    point(parts.host, "pointermove", [302, 110], HELD);
    point(parts.host, "pointerup", [302, 110]);
    expect(inserts).toStrictEqual([near({ lon: 0.3, lat: 0.1, anchorLon: 0.3, anchorLat: 0.1 })]);
  });

  it("keeps the press and the click of a drag from the map, and no other press", () => {
    let seen: ReadonlyArray<string> = [];
    for (const type of ["pointerdown", "mousedown", "click"]) {
      parts.host.addEventListener(type, () => {
        seen = [...seen, type];
      });
    }
    const press = (at: readonly [number, number]): void => {
      point(parts.host, "pointerdown", at);
      parts.host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      point(parts.host, "pointerup", at);
      parts.host.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    };
    press([300, 100]);
    expect(seen).toStrictEqual([]);
    press([300, 300]);
    expect(seen).toStrictEqual(["pointerdown", "mousedown", "click"]);
    expect(inserts).toHaveLength(1);
  });

  const cancels: ReadonlyArray<readonly [string, () => void]> = [
    [
      "Escape",
      () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      },
    ],
    ["a cancelled pointer", () => point(parts.host, "pointercancel", [350, 200])],
    ["a second finger", () => point(parts.host, "pointerdown", [600, 400], SECOND_FINGER)],
    [
      "a button that went up outside the window",
      () => point(parts.host, "pointermove", [350, 200]),
    ],
  ];

  it.each(cancels)("adds nothing after %s", (_name, cancel) => {
    point(parts.host, "pointerdown", [300, 100]);
    point(parts.host, "pointermove", [350, 200], HELD);
    cancel();
    expect(state()).toBeUndefined();
    point(parts.host, "pointerup", [350, 200]);
    expect(inserts).toStrictEqual([]);
  });

  it("takes a finger after 350 ms on the line", () => {
    point(parts.host, "pointerdown", [300, 120], FINGER);
    expect(state()).toBeUndefined();
    const [wait] = waits;
    expect(wait?.millis).toBe(350);
    wait?.run();
    expect(taken).toBe(1);
    point(parts.host, "pointermove", [300, 200], FINGER);
    point(parts.host, "pointerup", [300, 200], FINGER);
    expect(inserts).toStrictEqual([near({ lon: 0.3, lat: 0.2, anchorLon: 0.3, anchorLat: 0.1 })]);
  });

  it("leaves a finger that moves or goes up before 350 ms to the map", () => {
    point(parts.host, "pointerdown", [300, 100], FINGER);
    expect(waits.size).toBe(1);
    point(parts.host, "pointermove", [300, 109], FINGER);
    expect(waits.size).toBe(0);
    point(parts.host, "pointerup", [300, 109], FINGER);
    point(parts.host, "pointerdown", [300, 100], FINGER);
    point(parts.host, "pointerup", [300, 100], FINGER);
    expect(waits.size).toBe(0);
    expect(inserts).toStrictEqual([]);
  });

  it("leaves the line to the map for a second finger after a first one beside the line", () => {
    point(parts.host, "pointerdown", [300, 300], FINGER);
    point(parts.host, "pointerdown", [300, 100], SECOND_FINGER);
    expect(waits.size).toBe(0);
    point(parts.host, "pointerup", [300, 100], SECOND_FINGER);
    expect(inserts).toStrictEqual([]);
  });

  it("lets go of the line when a second finger lands beside the map", () => {
    point(parts.host, "pointerdown", [300, 100], FINGER);
    point(document.body, "pointerdown", [900, 700], SECOND_FINGER);
    expect(waits.size).toBe(0);
    point(parts.host, "pointerdown", [300, 100], FINGER);
    [...waits][0]?.run();
    expect(state()).toBe("drag");
    point(document.body, "pointerdown", [900, 700], SECOND_FINGER);
    expect(state()).toBeUndefined();
    point(parts.host, "pointerup", [300, 100], FINGER);
    expect(inserts).toStrictEqual([]);
  });

  it("lets go of a waiting finger after Escape", () => {
    point(parts.host, "pointerdown", [300, 100], FINGER);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(waits.size).toBe(0);
  });

  describe("a new answer of the router", () => {
    const [first, last] = data.legs ?? [];
    const moved: MapData = {
      ...data,
      legs: first === undefined || last === undefined ? [] : [last, first],
    };

    it("ends a drag and a hold", () => {
      point(parts.host, "pointerdown", [300, 100]);
      point(parts.host, "pointermove", [300, 200], HELD);
      current = moved;
      drag?.refresh();
      expect(state()).toBeUndefined();
      point(parts.host, "pointerup", [300, 200]);
      point(parts.host, "pointerdown", [300, 100], FINGER);
      expect(waits.size).toBe(1);
      current = data;
      drag?.refresh();
      expect(waits.size).toBe(0);
      expect(inserts).toStrictEqual([]);
    });

    it("keeps a drag when the line is the same", () => {
      point(parts.host, "pointerdown", [300, 100]);
      point(parts.host, "pointermove", [300, 200], HELD);
      current = structuredClone(data);
      drag?.refresh();
      expect(state()).toBe("drag");
      point(parts.host, "pointerup", [300, 200]);
      expect(inserts).toHaveLength(1);
    });
  });

  it("reads the line again after a change, and ends a drag without a line", () => {
    current = { ...data, legs: [] };
    drag?.refresh();
    point(parts.host, "pointermove", [300, 100]);
    expect(state()).toBeUndefined();
    current = data;
    drag?.refresh();
    point(parts.host, "pointerdown", [300, 100]);
    expect(state()).toBe("drag");
    current = { ...data, legs: [] };
    drag?.refresh();
    point(parts.host, "pointerup", [300, 200]);
    expect(inserts).toStrictEqual([]);
  });

  it("leaves no part and no listener after its end", () => {
    drag?.remove();
    point(parts.host, "pointerdown", [300, 100]);
    point(parts.host, "pointerup", [300, 200]);
    expect(parts.layer.childElementCount).toBe(0);
    expect(inserts).toStrictEqual([]);
  });
});

describe("the line drag of the sketch map", () => {
  /** A view with its centre on the first leg. One pixel is one metre. */
  const view = { ...sketchAt({ lat: 0.1, lon: 0.3 }), metresPerPixel: 1 };

  it.live("gives the place under the pointer and the place on the line", () =>
    Effect.gen(function* () {
      const container = document.createElement("div");
      document.body.appendChild(container);
      let seen: ReadonlyArray<SketchEvent> = [];
      yield* BrowserHost.mountEffect(
        SketchMap,
        { data, view, size: null, active: true, distanceUnit: "km", scrubKey: "sketch-drag" },
        container,
        {
          onEmit: (event) => {
            seen = event._tag === "Resized" ? seen : [...seen, event];
          },
        },
      );
      yield* Effect.sleep("20 millis");
      const host = container.querySelector<HTMLElement>(".rr-sketch-ground") ?? container;
      placeHost(host);
      // The centre of the host is the centre of the view.
      point(host, "pointerdown", [400, 300]);
      point(host, "pointermove", [400, 200], HELD);
      point(host, "pointerup", [400, 200]);
      yield* Effect.sleep("20 millis");
      expect(seen).toStrictEqual([
        {
          _tag: "WaypointInserted",
          view,
          lon: expect.closeTo(0.3, 6),
          // 100 pixels to the north are 100 metres.
          lat: expect.closeTo(0.1 + 100 / 111_320, 5),
          anchorLon: expect.closeTo(0.3, 6),
          anchorLat: expect.closeTo(0.1, 6),
        },
      ]);
      container.remove();
    }),
  );

  it.each([
    { width: 358, height: 420, right: 46, bottom: 154 },
    { width: 288, height: 340, right: 46, bottom: 154 },
    { width: 972, height: 712, right: 46, bottom: 72 },
  ])("fits a route clear of the tools on $width by $height pixels", (box) => {
    const size = { width: box.width, height: box.height };
    const bounds = [4.86, 52.35, 4.88, 52.37] as const;
    const fitted = fitSketch(bounds, size);
    expect(sketchShows(fitted, bounds, size)).toBe(true);
    // The note at the top takes 36 pixels. This view has its centre in the middle of the free part.
    const free = panSketch(fitted, -box.right / 2, (36 - box.bottom) / 2);
    const padded = { width: box.width - box.right - 46, height: box.height - 36 - box.bottom - 46 };
    expect(sketchShows(free, bounds, padded)).toBe(true);
  });

  it("knows if a view shows the whole route", () => {
    const size = { width: 800, height: 600 };
    expect(sketchShows(view, [0.299, 0.099, 0.301, 0.101], size)).toBe(true);
    expect(sketchShows(view, [0.299, 0.099, 0.304, 0.101], size)).toBe(false);
    expect(sketchShows(view, [0.299, 0.096, 0.301, 0.101], size)).toBe(false);
  });
});

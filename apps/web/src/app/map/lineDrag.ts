/**
 * The drag of a route line that adds a waypoint: the handle on the line under
 * the pointer, and the two dashed lines to the waypoints beside it during the
 * drag. The live map and the sketch map share it. The client passes it to the
 * map entry, because a module in both bundles makes a third file.
 */
import { type MapData, sameLegs } from "./mapData.ts";

interface Pixel {
  readonly x: number;
  readonly y: number;
}

interface Place {
  readonly lon: number;
  readonly lat: number;
}

type Leg = NonNullable<MapData["legs"]>[number];

/** The route on the screen. The pixels start at the top left corner of the host. */
export interface LineDragView {
  readonly data: MapData;
  readonly project: (place: Place) => Pixel;
  readonly unproject: (pixel: Pixel) => Place;
}

/** A new waypoint. The anchor is the position on the line where the drag started. */
export interface LineInsert extends Place {
  readonly anchorLon: number;
  readonly anchorLat: number;
}

interface LineDragOptions {
  /** The element that gets the pointer. */
  readonly host: HTMLElement;
  /** An empty element that fills the host. It holds the handle and the dashed lines. */
  readonly layer: HTMLElement;
  /** Reads the route and the camera of this moment. */
  readonly view: () => LineDragView;
  /** Calls `run` after a number of milliseconds. The result cancels the call. */
  readonly afterMillis: (millis: number, run: () => void) => () => void;
  /** A finger that the host already follows now drags the line. */
  readonly onTake: () => void;
  readonly onInsert: (insert: LineInsert) => void;
}

export interface LineDrag {
  /** Reads the view again after a change of the route or of the camera. */
  readonly refresh: () => void;
  readonly remove: () => void;
}

/** A position on the line, with its leg and its distance from the pointer in pixels. */
interface LineHit {
  readonly leg: Leg;
  readonly anchor: Place;
  readonly at: Pixel;
  readonly away: number;
}

/** The distance to the line that takes it, and the distance to each waypoint that leaves it, in pixels. */
const REACH = {
  pointer: { line: 12, waypoint: 16 },
  touch: { line: 22, waypoint: 22 },
};

/** The movement below which a release puts the waypoint on the line, in pixels. */
const CLICK_SLOP_PX = 4;

/** The movement that makes a waiting finger a pan, in pixels. */
const TOUCH_SLOP_PX = 8;

/** The time that a finger holds the line before it drags it, in milliseconds. */
const TOUCH_HOLD_MS = 350;

/**
 * The state of the last press.
 *
 * - `free`: no press, or a press that belongs to the map.
 * - `waiting`: a finger on the line, before `TOUCH_HOLD_MS`.
 * - `dragging`: the press drags the line.
 * - `ended`: the drag is over. The mouse events of its press can still come.
 */
type Phase =
  | { readonly kind: "free" }
  | {
      readonly kind: "waiting";
      readonly pointerId: number;
      readonly from: Pixel;
      readonly cancelWait: () => void;
    }
  | {
      readonly kind: "dragging";
      readonly pointerId: number;
      readonly from: Pixel;
      readonly to: Pixel;
      readonly hit: LineHit;
    }
  | { readonly kind: "ended" };

const FREE: Phase = { kind: "free" };

const SVG = "http://www.w3.org/2000/svg";

const svgChild = (
  parent: Element,
  name: string,
  attributes: ReadonlyArray<readonly [string, string]>,
): SVGElement => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of attributes) {
    node.setAttribute(key, value);
  }
  parent.appendChild(node);
  return node;
};

/** The handle of the Paper board M1-03, and the two dashed lines. */
const drawParts = (layer: HTMLElement) => {
  const lines = svgChild(layer, "svg", [
    ["class", "rr-insert-lines"],
    ["aria-hidden", "true"],
  ]);
  const handle = svgChild(layer, "svg", [
    ["class", "rr-insert-handle"],
    ["viewBox", "-14 -14 28 28"],
    ["aria-hidden", "true"],
  ]);
  svgChild(handle, "circle", [
    ["class", "rr-insert-halo"],
    ["r", "14"],
  ]);
  svgChild(handle, "circle", [
    ["class", "rr-insert-disc"],
    ["r", "7.5"],
  ]);
  svgChild(handle, "path", [
    ["class", "rr-insert-plus"],
    ["d", "M-3.2 0h6.4M0 -3.2v6.4"],
  ]);
  return {
    lines,
    handle,
    sides: [svgChild(lines, "line", []), svgChild(lines, "line", [])] as const,
  };
};

const distance = (a: Pixel, b: Pixel): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The share of the way from `a` to `b` that is nearest to `point`. */
const nearestShare = (point: Pixel, a: Pixel, b: Pixel): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  return length === 0
    ? 0
    : Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
};

const between = (from: number, to: number, share: number): number => from + (to - from) * share;

/** The pixels of each leg. */
const projectLegs = ({ data, project }: LineDragView): ReadonlyArray<ReadonlyArray<Pixel>> => {
  const legs: Array<ReadonlyArray<Pixel>> = [];
  for (const leg of data.legs ?? []) {
    const pixels: Array<Pixel> = [];
    for (const [lon, lat] of leg.coordinates) {
      pixels.push(project({ lon, lat }));
    }
    legs.push(pixels);
  }
  return legs;
};

/** The position of the line nearest to `point`, or `null` for a route without a line. */
const nearestHit = (
  legs: ReadonlyArray<Leg>,
  pixels: ReadonlyArray<ReadonlyArray<Pixel>>,
  point: Pixel,
): LineHit | null => {
  let nearest: LineHit | null = null;
  for (const [legIndex, leg] of legs.entries()) {
    const row = pixels[legIndex] ?? [];
    for (let index = 1; index < row.length; index += 1) {
      const a = row[index - 1];
      const b = row[index];
      const from = leg.coordinates[index - 1];
      const to = leg.coordinates[index];
      if (a === undefined || b === undefined || from === undefined || to === undefined) {
        continue;
      }
      const share = nearestShare(point, a, b);
      const at = { x: between(a.x, b.x, share), y: between(a.y, b.y, share) };
      const away = distance(at, point);
      if (nearest === null || away < nearest.away) {
        const anchor = {
          lon: between(from[0], to[0], share),
          lat: between(from[1], to[1], share),
        };
        nearest = { leg, anchor, at, away };
      }
    }
  }
  return nearest;
};

/**
 * Starts the line drag on a host. A press on the line goes to the drag and
 * not to the host: the drag stops the events of that press in the capture
 * phase. A press elsewhere stays with the host.
 */
export const startLineDrag = ({
  afterMillis,
  host,
  layer,
  onInsert,
  onTake,
  view,
}: LineDragOptions): LineDrag => {
  const { handle, lines, sides } = drawParts(layer);
  let phase: Phase = FREE;
  /** The pixels of the legs, or `null` after a change of the view. */
  let pixels: ReadonlyArray<ReadonlyArray<Pixel>> | null = null;
  /** The legs at the last look at the view. */
  let legs = view().data.legs;

  const pixelOf = ({ clientX, clientY }: MouseEvent): Pixel => {
    const { left, top } = host.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };

  const hitAt = (point: Pixel, reach: (typeof REACH)["pointer"]): LineHit | null => {
    const current = view();
    for (const waypoint of current.data.waypoints) {
      if (distance(current.project(waypoint), point) <= reach.waypoint) {
        return null;
      }
    }
    pixels ??= projectLegs(current);
    const hit = nearestHit(current.data.legs ?? [], pixels, point);
    return hit !== null && hit.away <= reach.line ? hit : null;
  };

  const hide = (): void => {
    delete host.dataset["insert"];
    lines.style.display = "none";
    handle.style.display = "none";
  };

  const showHandle = (at: Pixel, state: "hover" | "drag"): void => {
    host.dataset["insert"] = state;
    handle.style.display = "block";
    handle.style.transform = `translate(${at.x}px, ${at.y}px)`;
  };

  /** Puts the handle at `to`, and on the line for a press that did not move. */
  const drawDrag = ({ from, hit, to }: Extract<Phase, { readonly kind: "dragging" }>): void => {
    const { project } = view();
    const at = distance(from, to) < CLICK_SLOP_PX ? project(hit.anchor) : to;
    showHandle(at, "drag");
    lines.style.display = "block";
    for (const [side, waypoint] of [
      [sides[0], hit.leg.from],
      [sides[1], hit.leg.to],
    ] as const) {
      const end = project(waypoint);
      side.setAttribute("x1", String(end.x));
      side.setAttribute("y1", String(end.y));
      side.setAttribute("x2", String(at.x));
      side.setAttribute("y2", String(at.y));
    }
  };

  /** Ends the press. The trailing mouse events of a drag stay away from the host. */
  const end = (): void => {
    if (phase.kind === "waiting") {
      phase.cancelWait();
      phase = FREE;
    } else if (phase.kind === "dragging") {
      phase = { kind: "ended" };
    }
    hide();
  };

  const drag = (pointerId: number, from: Pixel, hit: LineHit): void => {
    phase = { kind: "dragging", pointerId, from, to: from, hit };
    drawDrag(phase);
  };

  /** Takes each press on the page: a second finger ends the first one also beside the map. */
  const press = (event: PointerEvent): void => {
    const before = phase.kind;
    const isInside = event.target instanceof Node && host.contains(event.target);
    end();
    phase = FREE;
    if (before === "dragging" && isInside) {
      event.stopPropagation();
    }
    // A second finger zooms the map, and only the first finger on the page is primary.
    const isSecond =
      before === "waiting" ||
      before === "dragging" ||
      (event.pointerType !== "mouse" && !event.isPrimary);
    // Control with a click opens the menu of macOS.
    if (isSecond || !isInside || event.button !== 0 || event.ctrlKey) {
      return;
    }
    const { pointerId } = event;
    const from = pixelOf(event);
    if (event.pointerType === "mouse") {
      const hit = hitAt(from, REACH.pointer);
      if (hit !== null) {
        event.stopPropagation();
        drag(pointerId, from, hit);
      }
      return;
    }
    if (hitAt(from, REACH.touch) !== null) {
      phase = {
        kind: "waiting",
        pointerId,
        from,
        cancelWait: afterMillis(TOUCH_HOLD_MS, () => {
          // The camera can move in the wait.
          const hit = hitAt(from, REACH.touch);
          phase = FREE;
          if (hit !== null) {
            onTake();
            drag(pointerId, from, hit);
          }
        }),
      };
    }
  };

  const hover = (event: PointerEvent): void => {
    if (event.pointerType !== "mouse") {
      return;
    }
    const hit = event.buttons === 0 ? hitAt(pixelOf(event), REACH.pointer) : null;
    if (hit === null) {
      hide();
    } else {
      showHandle(hit.at, "hover");
    }
  };

  const move = (event: PointerEvent): void => {
    if (phase.kind === "waiting" && phase.pointerId === event.pointerId) {
      if (distance(phase.from, pixelOf(event)) > TOUCH_SLOP_PX) {
        end();
      }
    } else if (phase.kind === "dragging" && phase.pointerId === event.pointerId) {
      event.stopPropagation();
      // The browser gives no release for a button that goes up outside its window.
      if (event.pointerType === "mouse" && event.buttons === 0) {
        end();
        return;
      }
      phase = { ...phase, to: pixelOf(event) };
      drawDrag(phase);
    }
  };

  const release = (event: PointerEvent): void => {
    if (phase.kind === "waiting" && phase.pointerId === event.pointerId) {
      end();
    } else if (phase.kind === "dragging" && phase.pointerId === event.pointerId) {
      event.stopPropagation();
      const { from, hit } = phase;
      const to = pixelOf(event);
      end();
      const { lat, lon } = distance(from, to) < CLICK_SLOP_PX ? hit.anchor : view().unproject(to);
      onInsert({ lon, lat, anchorLon: hit.anchor.lon, anchorLat: hit.anchor.lat });
    }
  };

  const cancel = (event: PointerEvent): void => {
    if (
      (phase.kind === "waiting" || phase.kind === "dragging") &&
      phase.pointerId === event.pointerId
    ) {
      end();
    }
  };

  const leave = (): void => {
    if (phase.kind !== "dragging") {
      hide();
    }
  };

  const escape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && (phase.kind === "waiting" || phase.kind === "dragging")) {
      event.preventDefault();
      event.stopPropagation();
      end();
    }
  };

  /** Keeps the mouse press and the click of a drag from the map. */
  const holdPress = (event: Event): void => {
    if (phase.kind === "dragging" || phase.kind === "ended") {
      event.stopPropagation();
    }
  };

  /** Keeps the movement of a drag from the pan and from the scrub of the map. */
  const holdMove = (event: Event): void => {
    if (phase.kind === "dragging") {
      event.stopPropagation();
    }
  };

  /** A long press opens a menu on some phones. */
  const holdMenu = (event: Event): void => {
    if (phase.kind === "waiting" || phase.kind === "dragging") {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  window.addEventListener("pointerdown", press, options);
  host.addEventListener(
    "pointermove",
    (event) => {
      if (phase.kind === "free" || phase.kind === "ended") {
        hover(event);
      }
    },
    { signal: listeners.signal },
  );
  host.addEventListener("pointerleave", leave, { signal: listeners.signal });
  host.addEventListener("mousedown", holdPress, options);
  host.addEventListener("click", holdPress, options);
  host.addEventListener("contextmenu", holdMenu, options);
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", cancel, options);
  window.addEventListener("mousemove", holdMove, options);
  // The finger of a drag that ended can still move. The map does not pan with it.
  window.addEventListener("touchmove", holdPress, options);
  window.addEventListener("keydown", escape, options);
  hide();

  return {
    refresh: () => {
      pixels = null;
      const before = legs;
      legs = view().data.legs;
      // The leg of a press can be gone or have another place on a new line.
      if (!sameLegs(before, legs)) {
        end();
      } else if (phase.kind === "dragging") {
        drawDrag(phase);
      } else {
        hide();
      }
    },
    remove: () => {
      end();
      listeners.abort();
      layer.replaceChildren();
    },
  };
};

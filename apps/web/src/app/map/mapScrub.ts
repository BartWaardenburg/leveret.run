/**
 * The scrub of a live map: the puck with its readout at the chosen point, and
 * the point of the track under the pointer. Only the map entry imports it.
 */
import { type Map as MapLibreMap, type MapMouseEvent, Marker } from "maplibre-gl";
import type { MapData } from "./mapData.ts";
import { intoRange, type MapInsets } from "./mapInsets.ts";
import type { MapScrub } from "./protocol.ts";

/** The distance at which the pointer takes a point of the track, in pixels. */
const REACH_PX = 24;

/** The space between the puck and the edge of the view after a pan, in pixels. */
const PAN_MARGIN_PX = 48;

/** The radius of the puck with its halo, in pixels. */
const PUCK_PX = 15;

const PAN_MS = 200;

/** The height above the puck that its readout needs, in pixels. */
const READOUT_ROOM_PX = 72;

/** The space between the readout and a side of the map, in pixels. */
const READOUT_EDGE_PX = 8;

type Track = MapData["track"];

/** The size of the map and the parts of it that are covered. */
interface ScrubView {
  readonly expanded: boolean;
  readonly insets: MapInsets;
}

/** The scrub of one live map. */
export interface MapScrubber {
  readonly setTrack: (track: Track) => void;
  /** Releases a held point and clears the channel. */
  readonly clear: () => void;
  readonly remove: () => void;
}

interface Puck {
  readonly node: HTMLElement;
  readonly readout: HTMLElement;
  readonly head: HTMLElement;
  readonly detail: HTMLElement;
}

const child = (parent: HTMLElement, className: string): HTMLElement => {
  const node = document.createElement("div");
  node.className = className;
  parent.appendChild(node);
  return node;
};

const makePuck = (): Puck => {
  const node = document.createElement("div");
  node.className = "rr-map-puck";
  node.setAttribute("aria-hidden", "true");
  const readout = child(node, "rr-map-readout");
  return {
    node,
    readout,
    head: child(readout, "rr-map-readout-head"),
    detail: child(readout, "rr-map-readout-detail"),
  };
};

/** Pans the expanded map when the puck is outside the part of the view that nothing covers. */
const keepInView = (
  map: MapLibreMap,
  { x, y }: { readonly x: number; readonly y: number },
  { bottom, right, top }: MapInsets,
  animate: boolean,
): void => {
  const { clientHeight, clientWidth } = map.getContainer();
  /** The move that keeps the puck `margin` pixels from each edge of the free part. */
  const moveFor = (margin: number) => ({
    dx: intoRange(x, margin, clientWidth - right - margin),
    dy: intoRange(y, top + margin, clientHeight - bottom - margin),
  });
  const outside = moveFor(PUCK_PX);
  // A window without a free part has the puck in its middle, so a move of less than one pixel ends the pans.
  if ((Math.abs(outside.dx) < 1 && Math.abs(outside.dy) < 1) || map.isMoving()) {
    return;
  }
  const { dx, dy } = moveFor(PAN_MARGIN_PX);
  map.easeTo({
    center: map.unproject([clientWidth / 2 + dx, clientHeight / 2 + dy]),
    duration: animate ? PAN_MS : 0,
  });
};

/** Puts the readout under the puck near the lens panel or the top edge, and moves it away from the sides and the buttons. */
const placeReadout = (
  map: MapLibreMap,
  puck: Puck,
  { x, y }: { readonly x: number; readonly y: number },
  { right, top }: MapInsets,
): void => {
  puck.node.dataset["side"] = y < top + READOUT_ROOM_PX ? "below" : "above";
  const half = puck.readout.offsetWidth / 2 + READOUT_EDGE_PX;
  const width = map.getContainer().clientWidth - right;
  const shift = width < half * 2 ? 0 : -intoRange(x, half, width - half);
  puck.readout.style.setProperty("--rr-readout-shift", `${Math.round(shift)}px`);
};

/**
 * Starts the scrub of a map. A click on the track holds its point until a
 * chart or the keys choose another one. A map that edits a route uses its
 * clicks for waypoints, so `pins` is off there.
 */
export const startScrub = (
  map: MapLibreMap,
  scrub: MapScrub,
  {
    animate,
    pins,
    view,
  }: {
    readonly animate: boolean;
    readonly pins: boolean;
    readonly view: () => ScrubView;
  },
): MapScrubber => {
  const { channel } = scrub;
  const puck = makePuck();
  const marker = new Marker({ element: puck.node });
  let track: Track = [];
  /** The x and the y of each track point on the screen, or `null` after a move of the camera. */
  let places: Float64Array | null = null;
  let isShown = false;
  let isPinned = false;

  const project = (): Float64Array => {
    if (places === null) {
      places = new Float64Array(track.length * 2);
      for (const [index, { lat, lon }] of track.entries()) {
        const { x, y } = map.project([lon, lat]);
        places[index * 2] = x;
        places[index * 2 + 1] = y;
      }
    }
    return places;
  };

  const hide = (): void => {
    if (isShown) {
      marker.remove();
      isShown = false;
    }
  };

  const draw = (): void => {
    const point = channel.current();
    if (point !== null && point.source !== "map") {
      isPinned = false;
    }
    const place =
      point === null
        ? undefined
        : track[scrub.nearestSorted(track.length, (at) => track[at]?.index ?? 0, point.index)];
    if (point === null || place === undefined) {
      hide();
      return;
    }
    const { detail, head } = scrub.readout(channel.describe(point.index));
    puck.head.textContent = head;
    puck.detail.textContent = detail;
    puck.readout.hidden = head === "" && detail === "";
    marker.setLngLat([place.lon, place.lat]);
    if (!isShown) {
      marker.addTo(map);
      isShown = true;
    }
    const at = map.project([place.lon, place.lat]);
    const { expanded, insets } = view();
    placeReadout(map, puck, at, insets);
    if (expanded && point.source !== "map") {
      keepInView(map, at, insets, animate);
    }
  };

  const pointUnder = ({ point }: MapMouseEvent): number | null => {
    const nearest = scrub.nearestPlace(project(), point.x, point.y, REACH_PX);
    return track[nearest]?.index ?? null;
  };

  const publish = (index: number | null): void =>
    channel.publish(index === null ? null : { index, source: "map" });

  const follow = (event: MapMouseEvent): void => {
    if (!isPinned && !map.isMoving()) {
      publish(pointUnder(event));
    }
  };

  const pin = (event: MapMouseEvent): void => {
    const index = pointUnder(event);
    isPinned = index !== null;
    publish(index);
  };

  const leave = (): void => {
    if (!isPinned) {
      publish(null);
    }
  };

  const settle = (): void => {
    places = null;
    draw();
  };

  const host = map.getContainer();
  map.on("mousemove", follow);
  map.on("moveend", settle);
  if (pins) {
    map.on("click", pin);
  }
  host.addEventListener("mouseleave", leave);
  const unsubscribe = channel.subscribe(draw);

  return {
    setTrack: (next) => {
      track = next;
      settle();
    },
    clear: () => {
      isPinned = false;
      channel.publish(null);
    },
    remove: () => {
      unsubscribe();
      host.removeEventListener("mouseleave", leave);
      hide();
    },
  };
};

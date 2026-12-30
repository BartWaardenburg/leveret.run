/**
 * The map of one host element: the MapLibre map, its route source, its
 * markers, and its lifecycle. Only the map entry `src/map.ts` imports this
 * module, so the client bundle holds no MapLibre code.
 */
import { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import type { MapOptions as MapLibreOptions, MapSourceDataEvent } from "maplibre-gl";
import type { MapData } from "./mapData.ts";
import type { LineDrag } from "./lineDrag.ts";
import { insetsOf, type MapInsets, NO_INSETS } from "./mapInsets.ts";
import { type MapScrubber, startScrub } from "./mapScrub.ts";
import { pageGestures } from "./pageGestures.ts";
import type {
  LeveretMap,
  LeveretMapModule,
  MapEvent,
  MapImage,
  MapOptions,
  MapStyle,
  MapWaypoint,
} from "./protocol.ts";

/** The padding around the data when the map fits it, in pixels. */
const FIT_PADDING = 24;

/** The smallest height that a fit leaves for the data. MapLibre throws when the padding covers the map. */
const MIN_FIT_PX = 48;

/** The highest zoom of a fit, so a short route keeps its surroundings. */
const FIT_MAX_ZOOM = 16;

/** The highest zoom of the map. The tiles stop at 15, and MapLibre scales them above. */
const MAX_ZOOM = 18;

/** The centre of the view without data: the Netherlands. */
const DEFAULT_CENTER: [number, number] = [5.3, 52.2];

/** The zoom of the view without data. */
const DEFAULT_ZOOM = 6;

/** A card map starts this far before it scrolls into the viewport. */
const CARD_MARGIN = "200px";

/** The circumference of the earth at the equator, in metres. */
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/** The size of a MapLibre tile, in pixels. */
const TILE_SIZE = 512;

/** The fade of new labels and tiles, in milliseconds. */
const FADE_MS = 300;

/** The flight of the camera to a chosen place, in milliseconds. */
const MOVE_MS = 1200;

const ROUTE_SOURCE = "leveret-route";

/** The source of the map tiles in the Leveret Heath style. */
const TILE_SOURCE = "leveret";

type Emit = (event: MapEvent) => void;

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The answer of the WebGL probe, or `null` before the first map of the page. */
let webGlSupport: boolean | null = null;

/**
 * Tells if the browser can draw a map: MapLibre needs WebGL 2. The first map
 * that the page creates runs the probe, and the page keeps the answer. The
 * probe frees its context, so a page with many card maps holds no extra
 * WebGL context.
 */
const hasWebGl = (): boolean => {
  if (webGlSupport === null) {
    const context = document.createElement("canvas").getContext("webgl2");
    webGlSupport = context !== null;
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return webGlSupport;
};

/** The GeoJSON types of MapLibre, read from `setData` so the app needs no GeoJSON package. */
type FeatureCollection = Extract<
  Parameters<GeoJSONSource["setData"]>[0],
  { readonly type: "FeatureCollection" }
>;
type Feature = FeatureCollection["features"][number];

/** The route lines as GeoJSON features with their `role`, `tone` and `color`. */
const routeFeatures = (data: MapData): FeatureCollection => {
  const features: Array<Feature> = [];
  for (const line of data.lines) {
    const coordinates: Array<[number, number]> = [];
    for (const [lon, lat] of line.coordinates) {
      coordinates.push([lon, lat]);
    }
    features.push({
      type: "Feature",
      properties: {
        role: line.role,
        tone: line.tone,
        ...(line.color === undefined ? {} : { color: line.color }),
      },
      geometry: { type: "LineString", coordinates },
    });
  }
  return { type: "FeatureCollection", features };
};

const element = (className: string, kind: string, text = ""): HTMLElement => {
  const node = document.createElement("div");
  node.className = className;
  node.dataset["kind"] = kind;
  node.textContent = text;
  return node;
};

/** The first view: the data bounds, or the Netherlands without data. */
const initialView = (data: MapData): Partial<MapLibreOptions> =>
  data.bounds === null
    ? { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM }
    : {
        bounds: [
          [data.bounds[0], data.bounds[1]],
          [data.bounds[2], data.bounds[3]],
        ],
        fitBoundsOptions: { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM },
      };

/** The MapLibre options of one map. A map that takes gestures also takes the arrow keys. */
const mapLibreOptions = (
  host: HTMLElement,
  options: MapOptions,
  style: MapStyle,
  data: MapData,
  animate: boolean,
): MapLibreOptions => ({
  container: host,
  style,
  attributionControl: false,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false,
  keyboard: options.interactive !== "none",
  maxZoom: MAX_ZOOM,
  interactive: options.interactive !== "none",
  cooperativeGestures: options.interactive === "view",
  fadeDuration: animate ? FADE_MS : 0,
  locale: {
    "CooperativeGesturesHandler.WindowsHelpText": options.gestureText.desktop,
    "CooperativeGesturesHandler.MacHelpText": options.gestureText.desktop,
    "CooperativeGesturesHandler.MobileHelpText": options.gestureText.touch,
  },
  ...initialView(data),
});

/** Reports the camera: its centre, and the ground distance of one pixel there. */
const reportCamera = (target: MapLibreMap, emit: Emit): void => {
  const center = target.getCenter();
  const latitude = (center.lat * Math.PI) / 180;
  emit({
    type: "moved",
    metresPerPixel:
      (EARTH_CIRCUMFERENCE_M * Math.cos(latitude)) / (TILE_SIZE * 2 ** target.getZoom()),
    center: { lon: center.lng, lat: center.lat },
  });
};

interface FitOptions {
  readonly animate: boolean;
  readonly covered: MapInsets;
  /** The edge that a low map keeps free first: the search field of a builder, or the dock of a review. */
  readonly first: "top" | "bottom";
}

const fitTo = (
  target: MapLibreMap,
  data: MapData,
  { animate, covered, first }: FitOptions,
): void => {
  if (data.bounds !== null) {
    const [west, south, east, north] = data.bounds;
    const room = target.getContainer().clientHeight - FIT_PADDING * 2 - MIN_FIT_PX;
    const within = (inset: number, free: number): number => Math.max(0, Math.min(inset, free));
    const top = within(covered.top, first === "top" ? room : room - within(covered.bottom, room));
    const bottom = within(covered.bottom, first === "top" ? room - top : room);
    target.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      {
        padding: {
          top: FIT_PADDING + top,
          left: FIT_PADDING,
          right: FIT_PADDING + covered.right,
          bottom: FIT_PADDING + bottom,
        },
        maxZoom: FIT_MAX_ZOOM,
        animate,
      },
    );
  }
};

/** Tells if a part of the data is outside the view. */
const isOutside = (target: MapLibreMap, data: MapData): boolean => {
  if (data.bounds === null) {
    return false;
  }
  const [west, south, east, north] = data.bounds;
  const { clientHeight, clientWidth } = target.getContainer();
  const start = target.project([west, north]);
  const end = target.project([east, south]);
  return start.x < 0 || start.y < 0 || end.x > clientWidth || end.y > clientHeight;
};

/** Starts the line drag of a map. Its layer is under the marks and over the canvas. */
const startMapDrag = (
  target: MapLibreMap,
  { afterMillis, lineDrag, scrub }: MapOptions,
  data: () => MapData,
  emit: Emit,
): LineDrag => {
  const layer = document.createElement("div");
  layer.className = "rr-insert";
  target.getCanvas().insertAdjacentElement("afterend", layer);
  const drag = lineDrag({
    host: target.getContainer(),
    layer,
    view: () => ({
      data: data(),
      project: ({ lat, lon }) => target.project([lon, lat]),
      unproject: ({ x, y }) => {
        const { lat, lng } = target.unproject([x, y]);
        return { lon: lng, lat };
      },
    }),
    afterMillis,
    onTake: () => undefined,
    onInsert: (insert) => {
      // The point of the hover before the drag has another place on the new line.
      scrub?.channel.publish(null);
      emit({ type: "waypointInserted", ...insert });
    },
  });
  target.on("move", drag.refresh);
  return drag;
};

/** A waypoint pin: a click selects it, and in `edit` a drag moves it. */
const waypointMarker = (
  target: MapLibreMap,
  waypoint: MapWaypoint,
  draggable: boolean,
  emit: Emit,
): Marker => {
  const node = element("rr-map-mark", "waypoint");
  node.dataset["selected"] = waypoint.selected ? "true" : "false";
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    emit({ type: "waypointSelected", id: waypoint.id });
  });
  const marker = new Marker({ element: node, draggable })
    .setLngLat([waypoint.lon, waypoint.lat])
    .addTo(target);
  marker.on("dragend", () => {
    const position = marker.getLngLat();
    emit({ type: "waypointMoved", id: waypoint.id, lon: position.lng, lat: position.lat });
  });
  return marker;
};

/**
 * Writes the lines to the route source. Tells if the source exists: it does
 * not exist while a new style loads.
 */
const writeRoute = (target: MapLibreMap, data: MapData): boolean => {
  const source = target.getSource(ROUTE_SOURCE);
  if (source instanceof GeoJSONSource) {
    void source.setData(routeFeatures(data));
    return true;
  }
  return false;
};

/** A mark of the data with its DOM marker. */
interface PlacedMark {
  readonly mark: MapData["marks"][number];
  readonly marker: Marker;
}

/** Adds the white pixels of a distance field image, which the style then colours. */
const addDistanceField = (target: MapLibreMap, { id, size, alpha }: MapImage): void => {
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const [index, value] of alpha.entries()) {
    data[index * 4 + 3] = value;
  }
  target.addImage(id, { width: size, height: size, data }, { sdf: true });
};

/** Hides each mark that does not show at this zoom, and keeps the start and the finish apart. */
const arrangeMarks = (
  target: MapLibreMap,
  data: MapData,
  placed: ReadonlyArray<PlacedMark>,
  { markPlaces }: MapOptions,
): void => {
  const offsets = new Map<PlacedMark["mark"], [number, number]>();
  for (const { mark, offset } of markPlaces(data.marks, ({ lon, lat }) =>
    target.project([lon, lat]),
  )) {
    offsets.set(mark, [offset.x, offset.y]);
  }
  for (const { mark, marker } of placed) {
    marker.getElement().style.visibility = offsets.has(mark) ? "visible" : "hidden";
    marker.setOffset(offsets.get(mark) ?? [0, 0]);
  }
};

/** Adds the DOM markers of the marks. */
const placeMarks = (target: MapLibreMap, data: MapData): ReadonlyArray<PlacedMark> => {
  const placed: Array<PlacedMark> = [];
  for (const mark of data.marks) {
    const marker = new Marker({ element: element("rr-map-mark", mark.kind, mark.label) })
      .setLngLat([mark.lon, mark.lat])
      .addTo(target);
    placed.push({ mark, marker });
  }
  return placed;
};

/** Adds the DOM markers of the waypoints. */
const placeWaypoints = (
  target: MapLibreMap,
  data: MapData,
  draggable: boolean,
  emit: Emit,
): ReadonlyArray<Marker> => {
  const markers: Array<Marker> = [];
  for (const waypoint of data.waypoints) {
    markers.push(waypointMarker(target, waypoint, draggable, emit));
  }
  return markers;
};

/** The state of the map tile of a source event, or `null`. The route lines have tiles of their own. */
const basemapTileState = (event: MapSourceDataEvent): "loaded" | "failed" | null => {
  if (event.sourceId !== TILE_SOURCE || event.tile === undefined) {
    return null;
  }
  // MapLibre gives no `error` event for a vector tile with status 404. The tile
  // is then `loaded` without a feature index, which each tile with an answer
  // has: the API answers an empty part of the map with status 204.
  return event.tile.state === "errored" || !event.tile.latestFeatureIndex ? "failed" : "loaded";
};

const removeMarkers = (markers: ReadonlyArray<Marker>): void => {
  for (const marker of markers) {
    marker.remove();
  }
};

/** Calls `create` when the host nears the viewport and `destroy` when it leaves. */
const watchViewport = (
  host: HTMLElement,
  create: () => void,
  destroy: () => void,
): IntersectionObserver => {
  const viewport = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        (entry.isIntersecting ? create : destroy)();
      }
    },
    { rootMargin: CARD_MARGIN },
  );
  viewport.observe(host);
  return viewport;
};

interface Lifecycle {
  readonly create: () => void;
  readonly destroy: () => void;
}

/**
 * Creates the map now, or for a card when it nears the viewport. Returns the
 * viewport observer of a card.
 */
const start = (
  host: HTMLElement,
  options: MapOptions,
  lifecycle: Lifecycle,
): IntersectionObserver | null => {
  if (options.interactive === "none" && typeof IntersectionObserver === "function") {
    return watchViewport(host, lifecycle.create, lifecycle.destroy);
  }
  lifecycle.create();
  return null;
};

/**
 * One map on `host`. `MapCanvas` reads this export after it loads `/map.js`.
 * A map of a card (`none`) exists only while the card is near the viewport,
 * so a long list of cards holds few WebGL contexts.
 */
export const mountLeveretMap: LeveretMapModule["mountLeveretMap"] = (
  host: HTMLElement,
  options: MapOptions,
  initial: MapData,
  emit: Emit,
): LeveretMap => {
  let data = initial;
  let style: MapStyle = options.style;
  let map: MapLibreMap | null = null;
  let marks: ReadonlyArray<PlacedMark> = [];
  let waypoints: ReadonlyArray<Marker> = [];
  let failed = false;
  let ready = false;
  // The route source did not exist at the last write, so the next style event writes `data`.
  let pending = false;
  // The runner moved the camera, so a new size of the box keeps the view.
  let moved = false;
  let expanded = false;
  // The camera of the inline map while the map fills the page, when the runner moved it.
  let inlineView: { readonly center: [number, number]; readonly zoom: number } | null = null;
  let scrubber: MapScrubber | null = null;
  let lineDrag: LineDrag | null = null;
  let gestures: ReturnType<typeof pageGestures> | null = null;
  let cancelLimit = (): void => undefined;
  const animate = !prefersReducedMotion();
  const editable = options.interactive === "edit";

  const fail = (reason: string): void => {
    if (!failed) {
      failed = true;
      emit({ type: "failed", reason });
    }
  };

  const clearMarkers = (): void => {
    for (const { marker } of marks) {
      marker.remove();
    }
    removeMarkers(waypoints);
    marks = [];
    waypoints = [];
  };

  /**
   * Writes `data` to the map. A route source that is busy with an earlier
   * write takes the new data too, so the last write wins. Without a route
   * source, the write waits for the next style event.
   */
  const redraw = (target: MapLibreMap): void => {
    pending = !writeRoute(target, data);
    clearMarkers();
    marks = placeMarks(target, data);
    waypoints = placeWaypoints(target, data, editable, emit);
    scrubber?.setTrack(data.track);
    lineDrag?.refresh();
    arrangeMarks(target, data, marks, options);
  };

  /** Marks a camera that the runner chose. */
  const leaveView = (): void => {
    moved = true;
    if (!expanded) {
      inlineView = null;
    }
  };

  const first = editable ? "top" : "bottom";

  /** What a fit keeps free. An inline review map is too low to keep the route out of its lens panel. */
  const covered = (): MapInsets =>
    editable
      ? options.builderInsets(host.clientWidth)
      : expanded
        ? insetsOf(editable, true)
        : NO_INSETS;

  /** Fits the camera to the size of the box, or keeps the view that the runner chose. */
  const settle = (target: MapLibreMap): void => {
    target.resize();
    if (inlineView !== null && !expanded) {
      target.jumpTo(inlineView);
    } else if (!moved) {
      fitTo(target, data, { animate: false, covered: covered(), first });
    }
  };

  const replay = (target: MapLibreMap): void => {
    if (pending) {
      pending = !writeRoute(target, data);
    }
  };

  const create = (): void => {
    if (map !== null || failed) {
      return;
    }
    if (!hasWebGl()) {
      fail("This browser cannot draw maps.");
      return;
    }
    const target = new MapLibreMap(mapLibreOptions(host, options, style, data, animate));
    target.touchZoomRotate.disableRotation();
    let tileFailed = false;
    let tileLoaded = false;
    const giveUp = (reason: string): void => {
      fail(reason);
      queueMicrotask(destroy);
    };
    const becomeReady = (): void => {
      if (ready || failed) {
        return;
      }
      cancelLimit();
      replay(target);
      ready = true;
      emit({ type: "ready" });
      reportCamera(target, emit);
    };
    // The `load` event waits for each tile. A tile that gets no answer holds it
    // back, so the limit shows the map with the tiles that did load.
    cancelLimit = options.afterTileLimit(() => {
      if (tileLoaded) {
        becomeReady();
      } else {
        giveUp("No map tile loaded.");
      }
    });
    target.on("sourcedata", (event) => {
      const state = basemapTileState(event);
      tileLoaded ||= state === "loaded";
      tileFailed ||= state === "failed";
    });
    // One tile that fails leaves a hole and keeps the map. Each other error
    // before the map is ready is an error of the style or of WebGL. It removes
    // the map, so the fallback is not under a canvas.
    target.on("error", (event) => {
      if ("tile" in event) {
        tileFailed = true;
      } else if (!ready) {
        giveUp(event.error.message);
      }
    });
    // MapLibre asks for a missing image before it lays out a tile. The
    // `styleimagemissing` event comes after that, with a warning on the console.
    target.setMissingStyleImageResolver((id) => {
      if (id === options.chevron.id) {
        addDistanceField(target, options.chevron);
      }
    });
    target.on("style.load", () => redraw(target));
    target.on("styledata", () => replay(target));
    target.on("load", () => {
      if (tileFailed && !tileLoaded) {
        giveUp("No map tile loaded.");
      } else {
        becomeReady();
      }
    });
    target.on("movestart", (event) => {
      if (event.originalEvent !== undefined) {
        leaveView();
      }
    });
    target.on("zoom", () => arrangeMarks(target, data, marks, options));
    target.on("moveend", () => reportCamera(target, emit));
    if (editable) {
      target.on("click", (event) =>
        emit({ type: "clicked", lon: event.lngLat.lng, lat: event.lngLat.lat }),
      );
      lineDrag = startMapDrag(target, options, () => data, emit);
    }
    if (options.scrub !== null) {
      scrubber = startScrub(target, options.scrub, {
        animate,
        pins: !editable,
        view: () => ({ expanded, insets: insetsOf(editable, expanded) }),
      });
    }
    gestures = pageGestures(target, host, options.afterMillis);
    map = target;
  };

  const destroy = (): void => {
    cancelLimit();
    clearMarkers();
    ready = false;
    scrubber?.remove();
    scrubber = null;
    lineDrag?.remove();
    lineDrag = null;
    gestures?.remove();
    gestures = null;
    map?.remove();
    map = null;
  };

  // The box of a review map grows on a narrow screen when the map is ready.
  const resizer = new ResizeObserver(() => {
    if (map !== null) {
      settle(map);
    }
  });
  resizer.observe(host);

  const viewport = start(host, options, { create, destroy });

  const fit = (): void => {
    leaveView();
    moved = false;
    if (map !== null) {
      fitTo(map, data, { animate, covered: covered(), first });
    }
  };

  return {
    setData: (next) => {
      data = next;
      if (map !== null) {
        redraw(map);
      }
    },
    setStyle: (next) => {
      style = next;
      map?.setStyle(next);
    },
    fit,
    fitOutside: () => {
      if (map !== null && isOutside(map, data)) {
        fit();
      }
    },
    setExpanded: (next) => {
      if (map === null || next === expanded) {
        return;
      }
      if (next) {
        const { lat, lng } = map.getCenter();
        inlineView = moved ? { center: [lng, lat], zoom: map.getZoom() } : null;
      } else {
        scrubber?.clear();
      }
      gestures?.setShared(!next);
      expanded = next;
      moved = !next && inlineView !== null;
      settle(map);
    },
    zoomBy: (delta) => {
      leaveView();
      map?.zoomTo(map.getZoom() + delta, { animate });
    },
    panBy: (x, y) => {
      leaveView();
      map?.panBy([x, y], { animate });
    },
    moveTo: (lon, lat, zoom) => {
      leaveView();
      const view = { center: [lon, lat] satisfies [number, number], zoom };
      if (animate) {
        map?.flyTo({ ...view, duration: MOVE_MS });
      } else {
        map?.jumpTo(view);
      }
    },
    remove: () => {
      resizer.disconnect();
      viewport?.disconnect();
      destroy();
    },
  };
};

/**
 * The map entry: the browser loads `/map.js` only when a page shows a map
 * with tiles. It is the one module that imports MapLibre, and it imports no
 * Effect code, so the client bundle and the server bundle hold no MapLibre
 * code (docs/architecture/decisions/0007-maps-and-routes.md).
 *
 * The page talks to it through `app/map/protocol.ts`: `MapCanvas` calls
 * `mountLeveretMap` with a host element and gets the map events back.
 */
import { GeoJSONSource, Map as MapLibreMap, Marker, setWorkerUrl } from "maplibre-gl";
import type { MapOptions as MapLibreOptions } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { MapData } from "./app/map/mapData.ts";
import type {
  LeveretMap,
  LeveretMapModule,
  MapEvent,
  MapOptions,
  MapStyle,
  MapWaypoint,
} from "./app/map/protocol.ts";

setWorkerUrl(workerUrl);

/** The padding around the data when the map fits it, in pixels. */
const FIT_PADDING = 24;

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

const ROUTE_SOURCE = "leveret-route";

type Emit = (event: MapEvent) => void;

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Tells if the browser can draw a map: MapLibre needs WebGL 2. */
const hasWebGl = (): boolean => document.createElement("canvas").getContext("webgl2") !== null;

/** The GeoJSON types of MapLibre, read from `setData` so the app needs no GeoJSON package. */
type FeatureCollection = Extract<
  Parameters<GeoJSONSource["setData"]>[0],
  { readonly type: "FeatureCollection" }
>;
type Feature = FeatureCollection["features"][number];

/** The route lines as GeoJSON features with their `role` and `tone`. */
const routeFeatures = (data: MapData): FeatureCollection => {
  const features: Array<Feature> = [];
  for (const line of data.lines) {
    const coordinates: Array<[number, number]> = [];
    for (const [lon, lat] of line.coordinates) {
      coordinates.push([lon, lat]);
    }
    features.push({
      type: "Feature",
      properties: { role: line.role, tone: line.tone },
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

/** The MapLibre options of one map. Only `edit` takes the keyboard. */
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
  keyboard: options.interactive === "edit",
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

/** Reports the ground distance of one pixel at the map centre. */
const reportScale = (target: MapLibreMap, emit: Emit): void => {
  const latitude = (target.getCenter().lat * Math.PI) / 180;
  emit({
    type: "moved",
    metresPerPixel:
      (EARTH_CIRCUMFERENCE_M * Math.cos(latitude)) / (TILE_SIZE * 2 ** target.getZoom()),
  });
};

const fitTo = (target: MapLibreMap, data: MapData): void => {
  if (data.bounds !== null) {
    const [west, south, east, north] = data.bounds;
    target.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, animate: false },
    );
  }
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

/** Writes the route source and returns the new DOM markers. */
const draw = (
  target: MapLibreMap,
  data: MapData,
  draggable: boolean,
  emit: Emit,
): Array<Marker> => {
  const source = target.getSource(ROUTE_SOURCE);
  if (source instanceof GeoJSONSource) {
    void source.setData(routeFeatures(data));
  }
  const markers: Array<Marker> = [];
  for (const mark of data.marks) {
    markers.push(
      new Marker({ element: element("rr-map-mark", mark.kind, mark.label) })
        .setLngLat([mark.lon, mark.lat])
        .addTo(target),
    );
  }
  for (const waypoint of data.waypoints) {
    markers.push(waypointMarker(target, waypoint, draggable, emit));
  }
  return markers;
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
  readonly fail: (reason: string) => void;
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
  if (!hasWebGl()) {
    lifecycle.fail("This browser cannot draw maps.");
    return null;
  }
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
  let markers: ReadonlyArray<Marker> = [];
  let failed = false;
  let ready = false;
  // The runner moved the camera, so a new size of the box keeps the view.
  let moved = false;
  const animate = !prefersReducedMotion();
  const editable = options.interactive === "edit";

  const fail = (reason: string): void => {
    if (!failed) {
      failed = true;
      emit({ type: "failed", reason });
    }
  };

  const redraw = (target: MapLibreMap): void => {
    removeMarkers(markers);
    markers = draw(target, data, editable, emit);
  };

  const create = (): void => {
    if (map !== null || failed) {
      return;
    }
    const target = new MapLibreMap(mapLibreOptions(host, options, style, data, animate));
    target.touchZoomRotate.disableRotation();
    // One tile that fails on a ready map leaves a hole and keeps the map. An
    // error before that removes the map, so the fallback is not under a canvas.
    target.on("error", (event) => {
      if (!ready) {
        fail(event.error.message);
        queueMicrotask(destroy);
      }
    });
    target.on("style.load", () => redraw(target));
    target.on("load", () => {
      ready = true;
      emit({ type: "ready" });
      reportScale(target, emit);
    });
    target.on("movestart", (event) => {
      moved ||= event.originalEvent !== undefined;
    });
    target.on("moveend", () => reportScale(target, emit));
    if (editable) {
      target.on("click", (event) =>
        emit({ type: "clicked", lon: event.lngLat.lng, lat: event.lngLat.lat }),
      );
    }
    map = target;
  };

  const destroy = (): void => {
    removeMarkers(markers);
    markers = [];
    ready = false;
    map?.remove();
    map = null;
  };

  // The box of a review map grows on a narrow screen when the map is ready.
  const resizer = new ResizeObserver(() => {
    map?.resize();
    if (map !== null && !moved) {
      fitTo(map, data);
    }
  });
  resizer.observe(host);

  const viewport = start(host, options, { create, destroy, fail });

  return {
    setData: (next) => {
      data = next;
      if (map?.isStyleLoaded() === true) {
        redraw(map);
      }
    },
    setStyle: (next) => {
      style = next;
      map?.setStyle(next);
    },
    fit: () => {
      moved = false;
      if (map !== null) {
        fitTo(map, data);
      }
    },
    zoomBy: (delta) => {
      moved = true;
      map?.zoomTo(map.getZoom() + delta, { animate });
    },
    remove: () => {
      resizer.disconnect();
      viewport?.disconnect();
      destroy();
    },
  };
};

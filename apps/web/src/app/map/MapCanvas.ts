/**
 * A MapLibre map over a fallback SVG. The page renders the fallback on the
 * server, and the browser loads the map entry `/map.js` only when the API
 * serves tiles. The fallback stays when the API has no tiles, when the
 * browser has no WebGL 2, and in the test host.
 */
import type { MapManifest } from "@leveret/contract/Maps";
import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import { MAP_ATTRIBUTION, MAP_ATTRIBUTION_URL, leveretMapStyle } from "@leveret/tokens/mapStyle";
import { MAP_CHEVRON_IMAGE, MAP_CHEVRON_SIZE, mapChevronAlpha } from "@leveret/tokens/mapChevron";
import { MAP_ROUTE_SOURCE } from "@leveret/tokens/mapRouteLayers";
import { MAP_ROUTE_WIDTHS, mapRouteThemes } from "@leveret/tokens/mapTheme";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMapManifest } from "../leveret.ts";
import { mapScale, zoomButtons } from "./mapControls.ts";
import { MapData } from "./mapData.ts";
import { endOffsets, shownMarks } from "./shownMarks.ts";
import type { LeveretMap, LeveretMapModule, MapEvent, MapStyle } from "./protocol.ts";

/** The URL of the map entry. `vite.config.ts` writes the entry under this name. */
export const MAP_SCRIPT = "/map.js";

/** The tile path of the API through the `/api` proxy of the web Worker. */
const API_TILES = "/api/tiles/{z}/{x}/{y}.mvt";

/** The glyph path of the API through the `/api` proxy of the web Worker. */
const API_GLYPHS = "/api/tiles/fonts/{fontstack}/{range}.pbf";

/** The text of the note that a one-finger drag or a plain wheel shows on a `view` map. */
const GESTURE_TEXT = {
  desktop: "Use Ctrl and scroll to zoom the map",
  touch: "Use two fingers to move the map",
};

/** The time that a new map waits for its tiles. The map then shows the tiles that loaded, or the fallback stays. */
const TILE_LIMIT = "10 seconds";

const MapInteraction = Schema.Literals(["none", "view", "edit"]);

const MapFrame = Schema.Literals(["review", "card", "builder"]);

const MapState = Schema.Literals(["static", "live", "failed"]);

/** The map entry did not load, or it did not export `mountLeveretMap`. */
class MapLoadFailed extends Schema.TaggedError<MapLoadFailed>()("@leveret/web/MapLoadFailed", {}) {}

/** Tells if a loaded module is the map entry. */
const isLeveretMapModule = (value: unknown): value is LeveretMapModule =>
  Predicate.hasProperty(value, "mountLeveretMap") && Predicate.isFunction(value.mountLeveretMap);

/** The map entry, loaded once per page by the module cache of the browser. */
const loadMapModule: Effect.Effect<LeveretMapModule, MapLoadFailed> = Effect.tryPromise({
  // `/map.js` is a URL of the browser, not a module of this package. No bundler follows it.
  // fallow-ignore-next-line unresolved-import
  try: (): Promise<unknown> => import(/* @vite-ignore */ MAP_SCRIPT),
  catch: () => new MapLoadFailed(),
}).pipe(Effect.filterOrFail(isLeveretMapModule, () => new MapLoadFailed()));

const MountArgs = Schema.Struct({
  data: MapData,
  tiles: Schema.NullOr(Schema.String),
  glyphs: Schema.NullOr(Schema.String),
  interactive: MapInteraction,
  zoomSeq: Schema.Int,
  zoomDelta: Schema.Finite,
  panSeq: Schema.Int,
  panX: Schema.Finite,
  panY: Schema.Finite,
});
type MountArgs = typeof MountArgs.Type;

/** An absolute URL of a path on this origin. MapLibre needs absolute tile URLs. */
const absolute = (template: string | null): string | null =>
  template === null || !Str.startsWith("/")(template) ? template : `${location.origin}${template}`;

/** The layer of a planned route: a pale line under the run. */
const PLANNED_LAYER: MapStyle["layers"][number] = {
  id: "route_planned",
  type: "line",
  source: MAP_ROUTE_SOURCE,
  filter: ["==", ["get", "role"], "planned"],
  layout: { "line-cap": "round", "line-join": "round" },
  paint: {
    "line-color": mapRouteThemes.light.planned.color,
    "line-opacity": mapRouteThemes.light.planned.opacity,
    "line-width": MAP_ROUTE_WIDTHS.planned,
  },
};

/** The first layer of a run on the map. The planned route goes under it. */
const FIRST_RUN_LAYER = "route_highlight";

/** The Leveret Heath style for the web, with the tiles and glyphs of the args. */
const styleOf = (args: MountArgs): MapStyle => {
  const style = leveretMapStyle({
    theme: "light",
    tiles: absolute(args.tiles),
    glyphs: absolute(args.glyphs),
  });
  return {
    ...style,
    layers: Arr.flatMap(style.layers, (layer) =>
      layer.id === FIRST_RUN_LAYER ? [PLANNED_LAYER, layer] : [layer],
    ),
  };
};

const sameData = Schema.toEquivalence(MapData);

/** Gives each new value of the args to the map: the data, the style, a zoom step or a pan. */
const follow = (
  map: LeveretMap,
  initial: MountArgs,
  changes: Stream.Stream<MountArgs>,
): Effect.Effect<void> => {
  let previous = initial;
  return Stream.runForEach(changes, (next) =>
    Effect.sync(() => {
      if (!sameData(previous.data, next.data)) {
        map.setData(next.data);
      }
      if (previous.tiles !== next.tiles || previous.glyphs !== next.glyphs) {
        map.setStyle(styleOf(next));
      }
      if (previous.zoomSeq !== next.zoomSeq) {
        map.zoomBy(next.zoomDelta);
      }
      if (previous.panSeq !== next.panSeq) {
        map.panBy(next.panX, next.panY);
      }
      previous = next;
    }),
  );
};

/**
 * Mounts the map on the host: loads `/map.js`, creates the map, follows the
 * args, and sends each map event. The Scope of the element removes the map.
 */
export const LeveretMapMount = Mount.makeStream(
  "LeveretMap",
  { args: MountArgs },
  (host: HTMLElement, args, changes) =>
    Stream.callback<MapEvent>((queue) =>
      loadMapModule.pipe(
        Effect.flatMap((module) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              module.mountLeveretMap(
                host,
                {
                  style: styleOf(args),
                  chevron: {
                    id: MAP_CHEVRON_IMAGE,
                    size: MAP_CHEVRON_SIZE,
                    alpha: mapChevronAlpha,
                  },
                  interactive: args.interactive,
                  gestureText: GESTURE_TEXT,
                  afterTileLimit: (run) =>
                    Effect.runCallback(Effect.andThen(Effect.sleep(TILE_LIMIT), Effect.sync(run))),
                  shownMarks,
                  endOffsets,
                },
                args.data,
                (event) => {
                  Queue.offerUnsafe(queue, event);
                },
              ),
            ),
            (map) => Effect.sync(() => map.remove()),
          ),
        ),
        Effect.flatMap((map) => Effect.forkScoped(follow(map, args, changes))),
        Effect.catchTag("@leveret/web/MapLoadFailed", () =>
          Effect.sync(() => {
            Queue.offerUnsafe(queue, { type: "failed", reason: "The map did not load." });
          }),
        ),
      ),
    ),
);

const MapCanvasMessage = UiSchema.TaggedEnum({
  Readied: {},
  Failed: {},
  Moved: { metresPerPixel: Schema.Finite, lon: Schema.Finite, lat: Schema.Finite },
  Clicked: { lon: Schema.Finite, lat: Schema.Finite },
  MovedWaypoint: { id: Schema.String, lon: Schema.Finite, lat: Schema.Finite },
  SelectedWaypoint: { id: Schema.String },
  ClickedZoom: { delta: Schema.Finite },
});

/** What the map tells its parent. A route builder reads them; a review map ignores them. */
const MapCanvasEvents = UiSchema.TaggedEnum({
  /** The live map cannot start, so the fallback stays. */
  MapFailed: {},
  /** The camera stopped at a new centre. */
  CameraMoved: { lon: Schema.Finite, lat: Schema.Finite },
  Clicked: { lon: Schema.Finite, lat: Schema.Finite },
  WaypointMoved: { id: Schema.String, lon: Schema.Finite, lat: Schema.Finite },
  WaypointSelected: { id: Schema.String },
});

/** The message of each map event. */
const messageOf = (event: MapEvent): typeof MapCanvasMessage.Type => {
  switch (event.type) {
    case "ready":
      return MapCanvasMessage.Readied();
    case "failed":
      return MapCanvasMessage.Failed();
    case "moved":
      return MapCanvasMessage.Moved({
        metresPerPixel: event.metresPerPixel,
        lon: event.center.lon,
        lat: event.center.lat,
      });
    case "clicked":
      return MapCanvasMessage.Clicked({ lon: event.lon, lat: event.lat });
    case "waypointMoved":
      return MapCanvasMessage.MovedWaypoint({ id: event.id, lon: event.lon, lat: event.lat });
    case "waypointSelected":
      return MapCanvasMessage.SelectedWaypoint({ id: event.id });
  }
};

/** Tells if the answer for the manifest says that the page gets no tiles. */
export const hasNoTiles = (manifest: AsyncResult.AsyncResult<MapManifest, unknown>): boolean =>
  AsyncResult.isFailure(manifest) || (AsyncResult.isSuccess(manifest) && !manifest.value.available);

/** The tile and glyph templates of a manifest, or `null` for each without tiles. */
const sources = (
  manifest: MapManifest | null,
): { readonly tiles: string | null; readonly glyphs: string | null } =>
  manifest === null || !manifest.available
    ? { tiles: null, glyphs: null }
    : {
        tiles: manifest.tileUrlTemplate ?? API_TILES,
        glyphs: manifest.labels ? API_GLYPHS : null,
      };

/** A pan of the camera in pixels. A new `seq` moves the camera by `x` east and `y` south. */
const MapPan = Schema.Struct({ seq: Schema.Int, x: Schema.Finite, y: Schema.Finite });

/** The pan fields of the mount args. A map without a `pan` prop never pans. */
const panArgs = (
  pan: typeof MapPan.Type | undefined,
): Pick<MountArgs, "panSeq" | "panX" | "panY"> =>
  pan === undefined
    ? { panSeq: 0, panX: 0, panY: 0 }
    : { panSeq: pan.seq, panX: pan.x, panY: pan.y };

/**
 * A map with a fallback. The caller passes the SVG map of today as the
 * `fallback` slot. When the API serves tiles, the browser mounts MapLibre over
 * it, and the live state hides the fallback. `frame` sets the size rules,
 * `interactive` sets the gestures and the zoom buttons, and `pan` lets a
 * parent move the camera from its own keyboard handler.
 */
export const MapCanvas = Html.component({
  name: "MapCanvas",
  props: Schema.Struct({
    data: MapData,
    interactive: MapInteraction,
    label: Schema.String,
    frame: MapFrame,
    /** The unit of the scale bar. */
    distanceUnit: DistanceUnitSchema,
    pan: Schema.optionalKey(MapPan),
  }),
  model: Schema.Struct({
    state: MapState,
    metresPerPixel: Schema.NullOr(Schema.Finite),
    zoomSeq: Schema.Int,
    zoomDelta: Schema.Finite,
  }),
  message: MapCanvasMessage,
  events: MapCanvasEvents,
  slots: ["fallback"],
  queries: { manifest: { query: GetMapManifest, args: () => ({}) } },
})
  .make({
    init: () => ({ state: "static", metresPerPixel: null, zoomSeq: 0, zoomDelta: 0 }),
    update: {
      Readied: ($) => $.evolve({ state: "live" }),
      Failed: ($) => $.evolve({ state: "failed" }).emit(MapCanvasEvents.MapFailed()),
      Moved: ($, { metresPerPixel, lon, lat }) =>
        $.evolve({ metresPerPixel }).emit(MapCanvasEvents.CameraMoved({ lon, lat })),
      Clicked: ($, point) => $.evolve({}).emit(MapCanvasEvents.Clicked(point)),
      MovedWaypoint: ($, waypoint) => $.evolve({}).emit(MapCanvasEvents.WaypointMoved(waypoint)),
      SelectedWaypoint: ($, { id }) => $.evolve({}).emit(MapCanvasEvents.WaypointSelected({ id })),
      ClickedZoom: ($, { delta }) => $.evolve({ zoomSeq: $.model.zoomSeq + 1, zoomDelta: delta }),
    },
    view: (h, model) => {
      const manifest = AsyncResult.isSuccess(h.queries.manifest) ? h.queries.manifest.value : null;
      const { tiles, glyphs } = sources(manifest);
      const live = model.state === "live";
      return h.div
        .class("rr-map")
        .attrs({ "data-frame": h.props.frame, "data-state": model.state })
        .children(
          h.div.class("rr-map-fallback").children(h.slots.fallback),
          tiles === null
            ? null
            : h.div
                .key("canvas")
                .class("rr-map-canvas")
                .attrs({ role: "region", "aria-label": h.props.label })
                .onMount(
                  LeveretMapMount({
                    data: h.props.data,
                    tiles,
                    glyphs,
                    interactive: h.props.interactive,
                    zoomSeq: model.zoomSeq,
                    zoomDelta: model.zoomDelta,
                    ...panArgs(h.props.pan),
                  }).pipe(Mount.map(messageOf)),
                ),
          live && h.props.interactive !== "none"
            ? zoomButtons(h, (delta) => MapCanvasMessage.ClickedZoom({ delta }))
            : null,
          live && model.metresPerPixel !== null
            ? mapScale(h, model.metresPerPixel, h.props.distanceUnit)
            : null,
          live
            ? h.a
                .class("rr-map-attribution")
                .attrs({ href: MAP_ATTRIBUTION_URL, target: "_blank", rel: "noopener" })
                .children(MAP_ATTRIBUTION)
            : null,
        );
    },
  })
  .pipe(Component.provide(GetMapManifest.layer));

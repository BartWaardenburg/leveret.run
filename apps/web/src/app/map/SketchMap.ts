/**
 * The map of the route builder without map tiles: a grid with the drawn line,
 * the marks and the waypoints. A click or a tap gives a place, a drag moves a
 * waypoint or the view or adds a waypoint on the line, and the zoom buttons
 * change the scale. The parent holds the view, so the map does not move when
 * the route grows.
 */
import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import type { GeoPoint } from "@leveret/models/Route";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { afterMillis } from "./afterMillis.ts";
import { type LineInsert, type LineDragView, startLineDrag } from "./lineDrag.ts";
import { mapButton, mapScale, zoomButtons } from "./mapControls.ts";
import { SketchPuck } from "./sketchPuck.ts";
import { MapData } from "./mapData.ts";
import { markPlaces } from "./shownMarks.ts";

/** What the sketch shows: the place at its centre, and the ground distance of one pixel. */
export const SketchView = Schema.Struct({
  lat: Schema.Finite,
  lon: Schema.Finite,
  metresPerPixel: Schema.Finite,
});
export type SketchView = typeof SketchView.Type;

/** The metres of one degree of latitude. */
const METRES_PER_DEGREE = 111_195;

/** The scale of a view on one place. */
const PLACE_METRES_PER_PIXEL = 5;

/** The finest and the coarsest scale of the zoom buttons. */
const SCALE_LIMITS = { min: 0.25, max: 640 };

/** The box that a fit fills, in pixels. It is free of the tools on a phone. */
const FIT_BOX = { width: 280, height: 200 };

/** The movement of a pointer that a click allows, in pixels. */
const CLICK_SLOP = 4;

/** The distance at which a press takes a waypoint, in pixels: a finger covers more than a mouse. */
const REACH = { mouse: 14, touch: 22 };

/** The space between two grid lines, in pixels. */
const GRID_PX = 80;

const Offset = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
type Offset = typeof Offset.Type;

const degreesPerPixel = (view: SketchView): { readonly lat: number; readonly lon: number } => ({
  lat: view.metresPerPixel / METRES_PER_DEGREE,
  lon: view.metresPerPixel / (METRES_PER_DEGREE * Math.cos((view.lat * Math.PI) / 180)),
});

/** The pixels of a place from the centre of the view: `x` to the east, `y` to the south. */
const toPixels = (view: SketchView, { lat, lon }: GeoPoint): Offset => {
  const step = degreesPerPixel(view);
  return { x: (lon - view.lon) / step.lon, y: (view.lat - lat) / step.lat };
};

/** The place at a number of pixels from the centre of the view. */
const toPlace = (view: SketchView, { x, y }: Offset): GeoPoint => {
  const step = degreesPerPixel(view);
  return { lat: view.lat - y * step.lat, lon: view.lon + x * step.lon };
};

/** The view after its centre moves by pixels: `x` to the east, `y` to the south. */
export const panSketch = (view: SketchView, x: number, y: number): SketchView => ({
  ...view,
  ...toPlace(view, { x, y }),
});

/** The view on one place. */
export const sketchAt = ({ lat, lon }: GeoPoint): SketchView => ({
  lat,
  lon,
  metresPerPixel: PLACE_METRES_PER_PIXEL,
});

/** The view that holds the bounds: west, south, east and north. */
export const fitSketch = ([west, south, east, north]: NonNullable<
  MapData["bounds"]
>): SketchView => {
  const view = sketchAt({ lat: (south + north) / 2, lon: (west + east) / 2 });
  const corner = toPixels(view, { lat: south, lon: east });
  const share = Math.max((2 * corner.x) / FIT_BOX.width, (2 * corner.y) / FIT_BOX.height);
  return share > 0 ? { ...view, metresPerPixel: view.metresPerPixel * share } : view;
};

/** Tells if a view of `size` pixels shows the bounds as a whole. */
export const sketchShows = (
  view: SketchView,
  [west, south, east, north]: NonNullable<MapData["bounds"]>,
  size: { readonly width: number; readonly height: number },
): boolean => {
  const start = toPixels(view, { lat: north, lon: west });
  const end = toPixels(view, { lat: south, lon: east });
  return (
    Math.max(-start.x, end.x) <= size.width / 2 && Math.max(-start.y, end.y) <= size.height / 2
  );
};

const zoomSketch = (view: SketchView, delta: number): SketchView => ({
  ...view,
  metresPerPixel: Math.min(
    SCALE_LIMITS.max,
    Math.max(SCALE_LIMITS.min, view.metresPerPixel / 2 ** delta),
  ),
});

/**
 * A press on the sketch. `centre` is the centre of the sketch in the
 * viewport, `null` until the page measures it. `waypointId` is the waypoint
 * under the press. `to` follows the pointer, and `moved` tells a drag from a
 * click.
 */
const Press = Schema.Struct({
  pointerId: Schema.Int,
  reach: Schema.Finite,
  from: Offset,
  to: Offset,
  centre: Schema.NullOr(Offset),
  waypointId: Schema.NullOr(Schema.String),
  moved: Schema.Boolean,
});
type Press = typeof Press.Type;

/** A new waypoint, and the position on the line where its drag started. */
const InsertedPlace = {
  lon: Schema.Finite,
  lat: Schema.Finite,
  anchorLon: Schema.Finite,
  anchorLat: Schema.Finite,
};

const SketchMessage = UiSchema.TaggedEnum({
  Pressed: { pointerId: Schema.Int, reach: Schema.Finite, at: Offset },
  Measured: { pointerId: Schema.Int, centre: Schema.NullOr(Offset) },
  MovedPointer: { pointerId: Schema.Int, at: Offset },
  Released: { pointerId: Schema.Int, at: Offset },
  Cancelled: {},
  ClickedZoom: { delta: Schema.Finite },
  ClickedFit: {},
  InsertedWaypoint: InsertedPlace,
});

/** What the sketch tells the builder. Each event that adds or moves a place holds the view. */
const SketchEvents = UiSchema.TaggedEnum({
  ViewMoved: { view: SketchView },
  Clicked: { view: SketchView, lon: Schema.Finite, lat: Schema.Finite },
  WaypointMoved: {
    view: SketchView,
    id: Schema.String,
    lon: Schema.Finite,
    lat: Schema.Finite,
  },
  WaypointSelected: { id: Schema.String },
  WaypointInserted: { view: SketchView, ...InsertedPlace },
});
export type SketchEvent = typeof SketchEvents.Type;

const LineDragArgs = { data: MapData, view: SketchView };

type SketchDragEvent = { readonly type: "taken" } | ({ readonly type: "inserted" } & LineInsert);

/**
 * The line drag on the ground of the sketch, which is the parent of the layer.
 * `taken` tells that a finger which moved the ground now drags the line.
 */
export const SketchLineDrag = Mount.makeStream(
  "SketchLineDrag",
  { args: LineDragArgs },
  (layer: HTMLElement, args, changes) =>
    Stream.callback<SketchDragEvent>((queue) =>
      Effect.gen(function* () {
        const host = layer.parentElement ?? layer;
        let current = args;
        const view = (): LineDragView => {
          const middle = { x: host.clientWidth / 2, y: host.clientHeight / 2 };
          const { data, view: shown } = current;
          return {
            data,
            project: (place) => {
              const { x, y } = toPixels(shown, place);
              return { x: x + middle.x, y: y + middle.y };
            },
            unproject: (pixel) => toPlace(shown, between(middle, pixel)),
          };
        };
        const drag = yield* Effect.acquireRelease(
          Effect.sync(() =>
            startLineDrag({
              host,
              layer,
              view,
              afterMillis,
              onTake: () => {
                Queue.offerUnsafe(queue, { type: "taken" });
              },
              onInsert: (insert) => {
                Queue.offerUnsafe(queue, { type: "inserted", ...insert });
              },
            }),
          ),
          ({ remove }) => Effect.sync(remove),
        );
        yield* Effect.forkScoped(
          Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              current = next;
              drag.refresh();
            }),
          ),
        );
      }),
    ),
);

const SKETCH_REF = Html.ref("SketchMap", "div");

const between = (from: Offset, to: Offset): Offset => ({ x: to.x - from.x, y: to.y - from.y });

const lengthOf = ({ x, y }: Offset): number => Math.hypot(x, y);

/** The press with its pointer at `at`. */
const follow = (press: Press, at: Offset): Press => ({
  ...press,
  to: at,
  moved: press.moved || lengthOf(between(press.from, at)) >= CLICK_SLOP,
});

/** The waypoint nearest to a pixel of the view and inside the reach, or `null`. */
const waypointAt = (data: MapData, view: SketchView, at: Offset, reach: number): string | null => {
  let nearest: { readonly id: string; readonly away: number } | null = null;
  for (const waypoint of data.waypoints) {
    const away = lengthOf(between(toPixels(view, waypoint), at));
    if (away <= reach && (nearest === null || away < nearest.away)) {
      nearest = { id: waypoint.id, away };
    }
  }
  return nearest === null ? null : nearest.id;
};

/** The view that a drag of the ground shows. A drag of a waypoint keeps the view. */
const shownView = (view: SketchView, press: Press | null): SketchView => {
  if (press === null || !press.moved || press.waypointId !== null) {
    return view;
  }
  const { x, y } = between(press.from, press.to);
  return panSketch(view, -x, -y);
};

/** The waypoints with the dragged one under the pointer. */
const shownWaypoints = (
  data: MapData,
  view: SketchView,
  press: Press | null,
): MapData["waypoints"] =>
  Arr.map(data.waypoints, (waypoint) => {
    if (press === null || !press.moved || press.waypointId !== waypoint.id) {
      return waypoint;
    }
    const start = toPixels(view, waypoint);
    const by = between(press.from, press.to);
    return { ...waypoint, ...toPlace(view, { x: start.x + by.x, y: start.y + by.y }) };
  });

/** What the end of a press tells the builder, or `null` when the page did not measure the sketch. */
const releaseEvent = (data: MapData, view: SketchView, press: Press): SketchEvent | null => {
  if (press.waypointId !== null) {
    const id = press.waypointId;
    const waypoint = Arr.findFirst(shownWaypoints(data, view, press), (item) => item.id === id);
    if (!press.moved || Option.isNone(waypoint)) {
      return SketchEvents.WaypointSelected({ id });
    }
    const { lat, lon } = waypoint.value;
    return SketchEvents.WaypointMoved({ view, id, lat, lon });
  }
  if (press.moved) {
    return SketchEvents.ViewMoved({ view: shownView(view, press) });
  }
  return press.centre === null
    ? null
    : SketchEvents.Clicked({ view, ...toPlace(view, between(press.centre, press.from)) });
};

const px = (value: number): string => String(Math.round(value * 10) / 10);

/** The style that puts an element at a pixel of the view. */
const placed = ({ x, y }: Offset): string =>
  `left: calc(50% + ${px(x)}px); top: calc(50% + ${px(y)}px)`;

/** The style of the grid. The grid moves with the ground, so a drag shows its movement. */
const gridStyle = (view: SketchView): string => {
  const { x, y } = toPixels(view, { lat: 0, lon: 0 });
  const shift = (value: number): string => px((value % GRID_PX) + GRID_PX / 2);
  return `background-size: ${GRID_PX}px ${GRID_PX}px; background-position: calc(50% + ${shift(x)}px) calc(50% + ${shift(y)}px)`;
};

/** The stroke of each line: the edge under it, and the line. */
const LINE_STROKES = {
  line: { color: palette.deepOlive, width: 4 },
  selected: { color: palette.deepHeather, width: 5 },
};

const linePath = (view: SketchView, line: MapData["lines"][number]): string =>
  Arr.join(
    Arr.map(line.coordinates, ([lon, lat], index) => {
      const { x, y } = toPixels(view, { lat, lon });
      return `${index === 0 ? "M" : "L"}${px(x)} ${px(y)}`;
    }),
    "",
  );

const drawnLines = <M>(h: Html.H<M>, view: SketchView, lines: MapData["lines"]) =>
  Arr.flatMap(lines, (line, index) => {
    const d = linePath(view, line);
    const { color, width } = line.role === "selected" ? LINE_STROKES.selected : LINE_STROKES.line;
    const stroke = (key: string, value: string, size: number) =>
      h.path.key(`${key}${index}`).attrs({
        d,
        fill: "none",
        stroke: value,
        "stroke-width": String(size),
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      });
    return [stroke("edge", palette.surface, width + 4), stroke("line", line.color ?? color, width)];
  });

export const SketchMap = Html.component({
  name: "SketchMap",
  props: Schema.Struct({
    data: MapData,
    view: SketchView,
    /** Tells if the sketch takes clicks and drags: only when the live map does not come. */
    active: Schema.Boolean,
    distanceUnit: DistanceUnitSchema,
    scrubKey: Schema.String,
  }),
  model: Schema.Struct({ press: Schema.NullOr(Press) }),
  message: SketchMessage,
  events: SketchEvents,
}).make({
  init: () => ({ press: null }),
  update: {
    // A second finger ends the press: two fingers zoom the page.
    Pressed: ($, { pointerId, reach, at }) =>
      $.model.press !== null && $.model.press.pointerId !== pointerId
        ? $.evolve({ press: () => null })
        : $.evolve({
            press: () => ({
              pointerId,
              reach,
              from: at,
              to: at,
              centre: null,
              waypointId: null,
              moved: false,
            }),
          }).run(
            HtmlCommand.measure(SKETCH_REF, (rect) =>
              SketchMessage.Measured({
                pointerId,
                centre: Option.match(rect, {
                  onNone: () => null,
                  onSome: ({ left, top, width, height }) => ({
                    x: left + width / 2,
                    y: top + height / 2,
                  }),
                }),
              }),
            ),
          ),
    Measured: ($, { pointerId, centre }) => {
      const { press } = $.model;
      return press === null || press.pointerId !== pointerId || centre === null
        ? $.evolve({})
        : $.evolve({
            press: () => ({
              ...press,
              centre,
              waypointId: waypointAt(
                $.props.data,
                $.props.view,
                between(centre, press.from),
                press.reach,
              ),
            }),
          });
    },
    MovedPointer: ($, { pointerId, at }) => {
      const { press } = $.model;
      return press === null || press.pointerId !== pointerId
        ? $.evolve({})
        : $.evolve({ press: () => follow(press, at) });
    },
    Released: ($, { pointerId, at }) => {
      const { press } = $.model;
      if (press === null || press.pointerId !== pointerId) {
        return $.evolve({});
      }
      const event = releaseEvent($.props.data, $.props.view, follow(press, at));
      const next = $.evolve({ press: () => null });
      return event === null ? next : next.emit(event);
    },
    Cancelled: ($) => $.evolve({ press: () => null }),
    InsertedWaypoint: ($, insert) =>
      $.evolve({ press: () => null }).emit(
        SketchEvents.WaypointInserted({ view: $.props.view, ...insert }),
      ),
    ClickedZoom: ($, { delta }) =>
      $.evolve({}).emit(SketchEvents.ViewMoved({ view: zoomSketch($.props.view, delta) })),
    ClickedFit: ($) => {
      const { bounds } = $.props.data;
      return bounds === null
        ? $.evolve({})
        : $.evolve({}).emit(SketchEvents.ViewMoved({ view: fitSketch(bounds) }));
    },
  },
  view: (h, { press }) => {
    const { active, data, distanceUnit } = h.props;
    const view = shownView(h.props.view, press);
    const ground = h.div
      .key("ground")
      .ref(SKETCH_REF)
      .class("rr-sketch-ground")
      .attr("style", gridStyle(view))
      .children(
        h.svg
          .attrs({ width: "100%", height: "100%", "aria-hidden": "true" })
          .children(
            h.svg
              .attrs({ x: "50%", y: "50%", overflow: "visible" })
              .children(drawnLines(h, view, data.lines)),
          ),
        active
          ? h.div
              .key("insert")
              .class("rr-insert")
              .onMount(
                SketchLineDrag({ data, view }).pipe(
                  Mount.map((event) =>
                    event.type === "taken"
                      ? SketchMessage.Cancelled()
                      : SketchMessage.InsertedWaypoint({
                          lon: event.lon,
                          lat: event.lat,
                          anchorLon: event.anchorLon,
                          anchorLat: event.anchorLat,
                        }),
                  ),
                ),
              )
          : null,
        Arr.map(
          markPlaces(data.marks, (mark) => toPixels(view, mark)),
          ({ mark, offset }, index) => {
            const { x, y } = toPixels(view, mark);
            return h.div
              .key(`mark${index}`)
              .class("rr-map-mark")
              .attrs({
                "data-kind": mark.kind,
                style: placed({ x: x + offset.x, y: y + offset.y }),
              })
              .children(mark.label);
          },
        ),
        Arr.map(shownWaypoints(data, view, press), (waypoint) =>
          h.div
            .key(waypoint.id)
            .class("rr-map-mark")
            .attrs({
              "data-kind": "waypoint",
              "data-selected": waypoint.selected ? "true" : "false",
              style: placed(toPixels(view, waypoint)),
            }),
        ),
        active && data.track.length > 0
          ? h.div
              .key("puck")
              .class("rr-sketch-puck")
              .attrs({ "aria-hidden": "true" })
              .onMount(
                SketchPuck({
                  scrubKey: h.props.scrubKey,
                  places: Arr.map(data.track, (point) => toPixels(view, point)),
                }),
              )
          : null,
      );
    return h.div.class("rr-sketch").children(
      active
        ? ground
            .on(
              "pointerdown",
              ({ button, pointerId, pointerType, x, y }) =>
                button === 0
                  ? SketchMessage.Pressed({
                      pointerId,
                      reach: pointerType === "touch" ? REACH.touch : REACH.mouse,
                      at: { x, y },
                    })
                  : undefined,
              { capturePointer: true },
            )
            .on("pointermove", ({ pointerId, x, y }) =>
              press === null ? undefined : SketchMessage.MovedPointer({ pointerId, at: { x, y } }),
            )
            .on("pointerup", ({ pointerId, x, y }) =>
              SketchMessage.Released({ pointerId, at: { x, y } }),
            )
            .on("pointercancel", SketchMessage.Cancelled())
        : ground,
      active
        ? h.div.class("rr-map-controls").children(
            zoomButtons(h, (delta) => SketchMessage.ClickedZoom({ delta })),
            mapButton(h, "Fit route", "fit", SketchMessage.ClickedFit()),
          )
        : null,
      active ? mapScale(h, view.metresPerPixel, distanceUnit) : null,
    );
  },
});

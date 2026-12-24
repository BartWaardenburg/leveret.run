/**
 * The route builder at `/prepare/routes/new`, and at
 * `/prepare/routes/:routeId/edit` for a saved route, as Paper W4-02 and W4-03
 * draw it: the map with the toolbar and the legend, the elevation strip, the
 * inspector, the router state, and the GPX export. The draft and its
 * history live in `builderState.ts`. The builder asks `POST /routes/snap`
 * 250 ms after the last change of a draft with two waypoints or more.
 * Save and Export read only the answer for the current draft.
 */
import { CreateRouteRequest, type RouteListDocument, SavedRoute } from "@leveret/contract/Routes";
import { SnapRouteRequest, SnapRouteResponse } from "@leveret/contract/Routing";
import type { RunDetailDocument } from "@leveret/contract/Runs";
import { cumulativeDistancesM, decodePolyline, type GeoPoint } from "@leveret/models/Route";
import { distanceMarks } from "@leveret/ui/geometry/route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { DownloadGpx } from "../../gpx.ts";
import { focusWhenLost } from "../../focus.ts";
import { afterGuard, unsavedChanges, WaitForGuard } from "../../leaveGuard.ts";
import {
  GetMapManifest,
  GetRouterStatus,
  GetRun,
  GetSettings,
  LeveretClient,
  ListRoutes,
  ListRuns,
  RoutesTag,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import {
  attemptAfter,
  attemptOf,
  isRepeat,
  MakeId,
  NO_ANSWER,
  send,
  writerOf,
} from "../../write.ts";
import { hasNoTiles, MapCanvas } from "../../map/MapCanvas.ts";
import { type MapData, routeMapData } from "../../map/mapData.ts";
import {
  fitSketch,
  panSketch,
  sketchAt,
  type SketchEvent,
  SketchMap,
  SketchView,
} from "../../map/SketchMap.ts";
import { AppRoute } from "../../routes.ts";
import { distanceText, UNIT_HEADS, unitOf } from "../../units.ts";
import { ariaFlag, oldBanner } from "../../view.ts";
import {
  builderInspector,
  type InspectorView,
  isSaving,
  REMOVE_WAYPOINT_REF,
  SAVE_ROUTE_REF,
} from "./BuilderInspector.ts";
import {
  addWaypoint,
  answered,
  BuilderMessage,
  BuilderState,
  clear,
  clickWaypoint,
  type Draft,
  DrawnLine,
  ExportOpener,
  initialBuilder,
  moveWaypoint,
  nudgeWaypoint,
  redo,
  removeWaypoint,
  reorderWaypoint,
  requestWaypoints,
  reverse,
  RouteRequest,
  SaveState,
  selectWaypoint,
  setPreference,
  setSnap,
  snappedShare,
  toggleOutAndBack,
  undo,
  waypointDistancesM,
} from "./builderState.ts";
import { elevationStrip } from "./ElevationStrip.ts";
import { builderRibbon } from "./PrepareRibbon.ts";
import { hasNoDistance, NO_DISTANCE } from "./routeDistance.ts";
import { exportDialog, type RouteExport, routeGpxFile } from "./routeExport.ts";
import {
  contentOf,
  hasTerrain,
  isEarlierSave,
  isRename,
  newerVersion,
  RouteBase,
  RouteContent,
  routeName,
  savesAfter,
  shapeOf,
  versionToLoad,
} from "./routeSave.ts";
import { SHAPE_NAMES } from "./RoutesLibrary.ts";
import { openedRoute } from "./savedRouteDraft.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The wait after the last change of the draft before the snap request. */
const SNAP_DELAY = "250 millis";

/** The pixels of one camera pan with an arrow key, as the MapLibre keyboard step. */
const PAN_PX = 100;

/** The centre of a new map: the Vondelpark in Amsterdam. */
const DEFAULT_CENTRE: GeoPoint = { lat: 52.358, lon: 4.868 };

/** The toolbar Export GPX button, and the one of the router state. */
const EXPORT_REFS = {
  toolbar: Html.ref("BuilderExportToolbar", "button"),
  banner: Html.ref("BuilderExportBanner", "button"),
} satisfies Record<ExportOpener, unknown>;

/** The keyboard host over the map. It takes the focus when no waypoint is left. */
const MAP_HOST_REF = Html.ref("BuilderMapHost", "div");

/** A save of the drawn route. */
const RouteAttempt = attemptOf(CreateRouteRequest);

const BuilderModel = Schema.Struct({
  /** `null` for a new route. */
  base: Schema.NullOr(RouteBase),
  builder: BuilderState,
  request: RouteRequest,
  /** The sequence number of the last snap request. */
  seq: Schema.Int,
  /** The line on the map: the last answer. It stays while a new request is in flight. A failure clears it. */
  line: Schema.NullOr(DrawnLine),
  /** The centre of the live map camera, or `null` before the live map reports one. */
  camera: Schema.NullOr(Schema.Struct({ lat: Schema.Finite, lon: Schema.Finite })),
  /** The view of the sketch map after the runner used it, or `null` before that. */
  sketch: Schema.NullOr(SketchView),
  /** The live map cannot start in this browser. */
  mapFailed: Schema.Boolean,
  /** The last keyboard pan of the camera. A new `seq` moves the live map. */
  pan: Schema.Struct({ seq: Schema.Int, x: Schema.Finite, y: Schema.Finite }),
  name: Schema.String,
  nudging: Schema.NullOr(Schema.String),
  /** The waypoint whose Remove button took the focus last. */
  focusId: Schema.NullOr(Schema.String),
  save: SaveState,
  /** The last save of a new route, until its answer. The server can hold it when no answer arrived. */
  attempt: Schema.NullOr(RouteAttempt),
  /** The control that opened the export dialog, or `null` while it is closed. */
  exportFrom: Schema.NullOr(ExportOpener),
});

type BuilderModel = typeof BuilderModel.Type;

/** The answer that the map and the inspector show, or `null` without one. */
const shownRoute = ({ line }: BuilderModel): SnapRouteResponse | null => line?.route ?? null;

/** Tells if the page shows another route than the one that it opened with or saved last. */
const isChanged = ({ base, builder: { draft }, line, name }: BuilderModel): boolean => {
  if (base === null) {
    return draft.waypoints.length > 0 || Str.trim(name) !== "";
  }
  if (name !== base.route.name || !Equal.equals(draft, base.line.draft)) {
    return true;
  }
  // The router can give another line for the same draft. The line of another draft is an old one.
  return (
    line !== null && Equal.equals(line.draft, draft) && !Equal.equals(line.route, base.line.route)
  );
};

/**
 * Tells if the page asks before the runner leaves it. The server can hold a
 * save without an answer, so the page also asks when the runner took the
 * change back.
 */
const isUnsaved = (model: BuilderModel): boolean => {
  switch (model.save._tag) {
    case "Sending":
    case "Failed":
      return true;
    case "Finished":
      return false;
    default:
      return isChanged(model);
  }
};

/** The heading and the title of the page: a new route, or an edit of a saved route. */
const builderTitle = (base: BuilderModel["base"]): string =>
  base === null ? "New route" : "Edit route";

/** The model of a builder without a route. */
const NEW_ROUTE: BuilderModel = {
  base: null,
  builder: initialBuilder,
  request: RouteRequest.Idle(),
  seq: 0,
  line: null,
  camera: null,
  sketch: null,
  mapFailed: false,
  pan: { seq: 0, x: 0, y: 0 },
  name: "",
  nudging: null,
  focusId: null,
  save: SaveState.Idle(),
  attempt: null,
  exportFrom: null,
};

/** The model of a builder that opens: empty for a new route, or with a saved route as it is stored. */
const openedModel = (saved: SavedRoute | null): BuilderModel => {
  if (saved === null) {
    return NEW_ROUTE;
  }
  const { builder, answer: route } = openedRoute(saved);
  const { name } = saved;
  const line = { draft: builder.draft, route };
  return {
    ...NEW_ROUTE,
    base: { route: saved, line, unanswered: [] },
    builder,
    request: RouteRequest.Ready({ route }),
    line,
    name,
  };
};

/**
 * The model that shows a newer version of the saved route on the same map. The
 * numbers of the requests and of the pans go on, so an answer from before the
 * change never counts for a later draft.
 */
const reloadedModel = (
  { seq, pan, camera, mapFailed }: BuilderModel,
  saved: SavedRoute,
): BuilderModel => ({ ...openedModel(saved), seq, pan, camera, mapFailed });

/** Opens the library, which names the saved route. */
const goToRoutes = (name: string) =>
  AppNavigation.Prepare.push({ search: { saved: name } }).pipe(Command.asNoop);

/** Waits `SNAP_DELAY`, then says that the request with `seq` is due. */
const WaitForSnap = Command.make("leveret/WaitForSnap", { args: { seq: Schema.Int } }, ({ seq }) =>
  Effect.sleep(SNAP_DELAY).pipe(Effect.as(BuilderMessage.SnapDue({ seq }))),
);

/** Sends the waypoints of a draft to `POST /routes/snap`. */
class SnapRoute extends Command.Service<SnapRoute>()("leveret/SnapRoute", {
  args: { writer: Writer, seq: Schema.Int, request: SnapRouteRequest },
  success: BuilderMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, seq, request }) =>
        send(writer, client.routes.snap({ payload: request }), {
          stored: (route) => BuilderMessage.Snapped({ seq, route }),
          refused: (reason) => BuilderMessage.SnapFailed({ seq, reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Saves the drawn route with `POST /routes`. */
class SaveDrawnRoute extends Command.Service<SaveDrawnRoute>()("leveret/SaveDrawnRoute", {
  args: { writer: Writer, attempt: RouteAttempt },
  success: BuilderMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, attempt: { id, content } }) =>
        send(writer, client.routes.create({ payload: { ...content, id } }), {
          stored: ({ route }) => BuilderMessage.Saved({ route }),
          refused: (reason) => BuilderMessage.SaveFailed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Saves a saved route with `PATCH /routes/:routeId`, from the version that the
 * builder started from. An earlier save without an answer can have made a
 * newer version, so a conflict first reads the route again. The save then goes
 * on top of the version of an earlier save, and on top of a rename, whose name
 * it keeps. Another version of another device stays.
 */
class UpdateDrawnRoute extends Command.Service<UpdateDrawnRoute>()("leveret/UpdateDrawnRoute", {
  args: {
    writer: Writer,
    /** The version that the builder started from. */
    route: SavedRoute,
    content: RouteContent,
    /** The earlier saves without an answer. */
    unanswered: Schema.Array(RouteContent),
  },
  success: BuilderMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, route: base, content, unanswered }) => {
        const saveFrom = ({ changeSeq }: SavedRoute, name = content.name) =>
          Effect.map(
            client.routes.update({
              params: { routeId: base.id },
              payload: { ...content, name, baseChangeSeq: changeSeq },
            }),
            ({ route }) => BuilderMessage.Saved({ route }),
          );
        const saveAgain = Effect.gen(function* () {
          const { routes } = yield* client.routes.list();
          const found = Arr.findFirst(routes, ({ id }) => id === base.id);
          if (Option.isNone(found)) {
            return BuilderMessage.LostRoute();
          }
          const newer = found.value;
          if (isEarlierSave(newer, unanswered)) {
            return yield* saveFrom(newer);
          }
          return isRename({ route: base, unanswered }, content.name, newer)
            ? yield* saveFrom(newer, newer.name)
            : BuilderMessage.SaveConflicted({ newer });
        });
        return send(
          writer,
          saveFrom(base).pipe(
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
          ),
          {
            stored: (message) => message,
            missing: () => BuilderMessage.LostRoute(),
            refused: (reason) => BuilderMessage.SaveFailed({ reason }),
          },
        );
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The answer for the current draft, or `null`. Each change of the draft
 * starts a new request, so only a `Ready` request holds the line that the
 * draft gives. The line of an earlier draft and a line without distance
 * never save or export.
 */
const readyRoute = (model: BuilderModel): SnapRouteResponse | null =>
  model.request._tag === "Ready" && !hasNoDistance(model.request.route)
    ? model.request.route
    : null;

/** The snap request of a draft. */
const snapRequest = (draft: Draft): SnapRouteRequest => ({
  waypoints: requestWaypoints(draft),
  preference: draft.preference,
  snapToPaths: draft.snapToPaths,
});

/**
 * The model after a change of the draft, and the sequence number of the
 * snap request that it needs. A draft with fewer than two request
 * waypoints needs no request and shows no route. The draft of the saved
 * route needs no request and shows the stored line.
 */
const afterEdit = (
  model: BuilderModel,
  builder: BuilderState,
): { readonly model: BuilderModel; readonly due: number | null } => {
  if (builder === model.builder) {
    return { model, due: null };
  }
  const seq = model.seq + 1;
  const { base } = model;
  if (base !== null && Equal.equals(builder.draft, base.line.draft)) {
    const { line } = base;
    const request = RouteRequest.Ready({ route: line.route });
    return { model: { ...model, builder, seq, request, line }, due: null };
  }
  return requestWaypoints(builder.draft).length < 2
    ? { model: { ...model, builder, seq, request: RouteRequest.Idle(), line: null }, due: null }
    : { model: { ...model, builder, seq, request: RouteRequest.Pending({ seq }) }, due: seq };
};

/** An update step of the builder. */
type BuilderStep<L> = Component.Step<BuilderModel, BuilderMessage, never, never, L>;

/** The step after a change of the draft: the new model, and the wait for its snap. */
const edit = <L>($: BuilderStep<L>, builder: BuilderState) => {
  const next = afterEdit($.model, builder);
  return next.due === null
    ? $.set(next.model)
    : $.set(next.model).run(WaitForSnap.make({ seq: next.due }));
};

/** The step that moves a waypoint one place earlier or later in the order. */
const shiftWaypoint = <L>($: BuilderStep<L>, id: string, by: number) => {
  const index = Arr.findFirstIndex(
    $.model.builder.draft.waypoints,
    (waypoint) => waypoint.id === id,
  );
  return Option.isNone(index)
    ? $.set($.model)
    : edit($, reorderWaypoint($.model.builder, id, index.value + by));
};

/** The waypoint that takes the place of a removed one: the next, else the one before it. */
const waypointAfter = ({ waypoints }: Draft, id: string): string | null =>
  Option.match(
    Arr.findFirstIndex(waypoints, (waypoint) => waypoint.id === id),
    {
      onNone: () => null,
      onSome: (index) => (waypoints[index + 1] ?? waypoints[index - 1])?.id ?? null,
    },
  );

/** The positions of a list of points as `[lon, lat]`. */
const positions = (points: ReadonlyArray<GeoPoint>): ReadonlyArray<readonly [number, number]> =>
  Arr.map(points, (point) => [point.lon, point.lat]);

/** The west, south, east and north edges of points, or `null` without one. */
const boundsOf = (points: ReadonlyArray<GeoPoint>): MapData["bounds"] =>
  points.length === 0
    ? null
    : [
        Math.min(...Arr.map(points, (point) => point.lon)),
        Math.min(...Arr.map(points, (point) => point.lat)),
        Math.max(...Arr.map(points, (point) => point.lon)),
        Math.max(...Arr.map(points, (point) => point.lat)),
      ];

/** The legs of a line next to the selected waypoint, as `selected` lines. `points` are the points of the line. */
const selectedLines = (
  points: ReadonlyArray<GeoPoint>,
  { draft, route }: DrawnLine,
  selectedId: string | null,
): MapData["lines"] => {
  const index = Arr.findFirstIndex(draft.waypoints, ({ id }) => id === selectedId);
  const legs = Option.isNone(index)
    ? []
    : Arr.filter(
        [route.legs[index.value - 1], route.legs[index.value]],
        (leg) => leg !== undefined,
      );
  return Arr.map(legs, (leg) => ({
    role: "selected" as const,
    tone: "route" as const,
    coordinates: positions(points.slice(leg.startIndex, leg.endIndex + 1)),
  }));
};

/**
 * The map of the builder: the route line, the legs next to the selected
 * waypoint, the start, the finish, a pin at each whole kilometre or mile, and the waypoints.
 */
const builderMapData = (
  { draft, selectedId }: BuilderState,
  line: DrawnLine | null,
  unit: DistanceUnit,
): MapData => {
  const points = line === null ? [] : decodePolyline(line.route.polyline);
  const base = routeMapData(points);
  const pins = Arr.map(
    distanceMarks(
      Arr.map(points, (point) => ({ x: point.lon, y: point.lat })),
      cumulativeDistancesM(points),
      unit,
    ),
    (mark) => ({
      kind: "distance" as const,
      label: String(mark.distance),
      lon: mark.x,
      lat: mark.y,
    }),
  );
  return {
    lines: [...base.lines, ...(line === null ? [] : selectedLines(points, line, selectedId))],
    marks: [...pins, ...base.marks],
    waypoints: Arr.map(draft.waypoints, (waypoint) => ({
      id: waypoint.id,
      lon: waypoint.lon,
      lat: waypoint.lat,
      selected: waypoint.id === selectedId,
    })),
    bounds: base.bounds ?? boundsOf(draft.waypoints),
  };
};

/** The queries that tell where the runner runs. */
interface HomeQueries {
  readonly routes: AsyncResult.AsyncResult<RouteListDocument, unknown>;
  readonly lastRun: AsyncResult.AsyncResult<RunDetailDocument, unknown>;
}

/** The bounds of the last route, else of the last run, or `null` when none has a place. */
const homeBounds = ({ routes, lastRun }: HomeQueries): MapData["bounds"] => {
  const bounds = Arr.findFirst(shownValue(routes)?.routes ?? [], (route) =>
    Option.fromNullishOr(boundsOf(decodePolyline(route.polyline))),
  );
  if (Option.isSome(bounds)) {
    return bounds.value;
  }
  const columns = shownValue(lastRun)?.columns;
  return columns === undefined
    ? null
    : boundsOf(
        Arr.getSomes(
          Arr.zipWith(columns.lat, columns.lon, (lat, lon) =>
            lat === null || lon === null ? Option.none() : Option.some({ lat, lon }),
          ),
        ),
      );
};

/**
 * The view of the sketch map: the view that the runner used, else the drawn
 * data, else the place where the runner runs.
 */
const sketchView = (model: BuilderModel, home: HomeQueries): SketchView => {
  if (model.sketch !== null) {
    return model.sketch;
  }
  const route = shownRoute(model);
  const line = route === null ? [] : decodePolyline(route.polyline);
  const bounds = boundsOf([...line, ...model.builder.draft.waypoints]) ?? homeBounds(home);
  return bounds === null ? sketchAt(DEFAULT_CENTRE) : fitSketch(bounds);
};

/** What the map tells the builder. */
type MapEvent =
  | { readonly _tag: "MapFailed" }
  | { readonly _tag: "CameraMoved"; readonly lon: number; readonly lat: number }
  | { readonly _tag: "Clicked"; readonly lon: number; readonly lat: number }
  | {
      readonly _tag: "WaypointMoved";
      readonly id: string;
      readonly lon: number;
      readonly lat: number;
    }
  | { readonly _tag: "WaypointSelected"; readonly id: string };

/** The builder message of a map event. */
const mapMessage = (event: MapEvent): BuilderMessage => {
  switch (event._tag) {
    case "MapFailed":
      return BuilderMessage.LostMap();
    case "CameraMoved":
      return BuilderMessage.MovedCamera({ lon: event.lon, lat: event.lat });
    case "Clicked":
      return BuilderMessage.ClickedMap({ lon: event.lon, lat: event.lat });
    case "WaypointMoved":
      return BuilderMessage.DraggedWaypoint({ id: event.id, lon: event.lon, lat: event.lat });
    case "WaypointSelected":
      return BuilderMessage.ChoseWaypoint({ id: event.id });
  }
};

/** The builder message of an event of the sketch map. */
const sketchMessage = (event: SketchEvent): BuilderMessage => {
  switch (event._tag) {
    case "ViewMoved":
      return BuilderMessage.MovedSketch({ view: event.view });
    case "Clicked":
      return BuilderMessage.ClickedMap({ lon: event.lon, lat: event.lat, view: event.view });
    case "WaypointMoved":
      return BuilderMessage.DraggedWaypoint({
        id: event.id,
        lon: event.lon,
        lat: event.lat,
        view: event.view,
      });
    case "WaypointSelected":
      return BuilderMessage.ChoseWaypoint({ id: event.id });
  }
};

/** The text of the status region: the state of the route update. */
const statusText = (model: BuilderModel, unit: DistanceUnit): string => {
  switch (model.request._tag) {
    case "Pending":
      return "Updating route";
    case "Failed":
      return model.request.reason;
    case "Ready": {
      const route = model.request.route;
      if (hasNoDistance(route)) {
        return NO_DISTANCE;
      }
      const distance = `Route ${distanceText(route.distanceM, unit)}`;
      return hasTerrain(route)
        ? `${distance}, +${numberText(route.elevationGainM)} m climb`
        : distance;
    }
    case "Idle":
      return "";
  }
};

/** The glyph paths of the toolbar on a 24 by 24 grid. */
const GLYPHS = {
  snap: ["M5 12.5l4.5 4.5L19 7.5"],
  undo: ["M9 14L4 9l5-5", "M4 9h11a5 5 0 0 1 0 10h-3"],
  redo: ["M15 14l5-5-5-5", "M20 9H9a5 5 0 0 0 0 10h3"],
  outAndBack: ["M4 8h14", "M15 5l3 3-3 3", "M20 16H6", "M9 13l-3 3 3 3"],
  reverse: ["M8 4v16", "M5 7l3-3 3 3", "M16 20V4", "M13 17l3 3 3-3"],
  clear: ["M6 6l12 12", "M18 6L6 18"],
  download: ["M12 3v12", "M7 10l5 5 5-5", "M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
} satisfies Record<string, ReadonlyArray<string>>;

/** One toolbar glyph, 16 px, in the current colour. */
const glyph = (h: Html.H<BuilderMessage>, paths: ReadonlyArray<string>) =>
  h.svg.attrs({ viewBox: "0 0 24 24", width: "16", height: "16", "aria-hidden": "true" }).children(
    Arr.map(paths, (d, index) =>
      h.path.key(String(index)).attrs({
        d,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    ),
  );

/** The map toolbar of Paper, with Redo and Clear in the same style. */
const toolbar = (h: Html.H<BuilderMessage>, model: BuilderModel) => {
  const { builder } = model;
  const button = (
    name: string,
    paths: ReadonlyArray<string>,
    message: BuilderMessage,
    options: { readonly pressed?: boolean; readonly disabled?: boolean } = {},
  ) =>
    h.button
      .key(name)
      .attrs({
        type: "button",
        "aria-pressed": options.pressed === undefined ? undefined : ariaFlag(options.pressed),
      })
      .disabled(options.disabled ?? false)
      .on("click", message)
      .children(glyph(h, paths), name);
  return h.div
    .class("rr-builder-toolbar")
    .attrs({ role: "toolbar", "aria-label": "Map tools" })
    .children(
      button("Snap to paths", GLYPHS.snap, BuilderMessage.ToggledSnap(), {
        pressed: builder.draft.snapToPaths,
      }),
      button("Undo", GLYPHS.undo, BuilderMessage.Undid(), { disabled: builder.past.length === 0 }),
      button("Redo", GLYPHS.redo, BuilderMessage.Redid(), {
        disabled: builder.future.length === 0,
      }),
      button("Out & back", GLYPHS.outAndBack, BuilderMessage.ToggledOutAndBack(), {
        pressed: builder.draft.outAndBack,
      }),
      button("Reverse", GLYPHS.reverse, BuilderMessage.Reversed(), {
        disabled: builder.draft.waypoints.length < 2,
      }),
      button("Clear", GLYPHS.clear, BuilderMessage.Cleared(), {
        disabled: builder.draft.waypoints.length === 0,
      }),
      h.button
        .key("export")
        .ref(EXPORT_REFS.toolbar)
        .attrs({ type: "button" })
        .disabled(readyRoute(model) === null)
        .on("click", BuilderMessage.OpenedExport({ opener: "toolbar" }))
        .children(glyph(h, GLYPHS.download), "Export GPX"),
    );
};

/** The map legend of Paper. */
const legend = (h: Html.H<BuilderMessage>, unit: DistanceUnit) =>
  h.div
    .class("rr-builder-legend")
    .attr("aria-hidden", "true")
    .children(
      h.span.class("rr-micro").children("Legend"),
      h.ul(
        h.li.attr("data-kind", "route").children(h.i(), "Snapped route"),
        h.li.attr("data-kind", "selected").children(h.i(), "Selected section"),
        h.li.attr("data-kind", "distance").children(h.i(), `${UNIT_HEADS[unit]} pin`),
        h.li.attr("data-kind", "waypoint").children(h.i(), "Waypoint"),
      ),
    );

/** The router state of Paper W4-03 while the route service does not answer. */
const serviceDownPanel = (h: Html.H<BuilderMessage>, canExport: boolean) =>
  h.div
    .class("rr-card", "rr-builder-down")
    .attr("role", "group")
    .attr("aria-label", "Route service")
    .children(
      h.div
        .class("rr-builder-down-text")
        .children(h.b("Route service unavailable."), h.span("Path snapping paused")),
      h.div.class("rr-builder-down-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button")
          .on("click", BuilderMessage.Retried())
          .children("Retry"),
        h.button
          .ref(EXPORT_REFS.banner)
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .disabled(!canExport)
          .on("click", BuilderMessage.OpenedExport({ opener: "banner" }))
          .children("Export GPX"),
      ),
    );

/** The elevation strip of a route, or its empty frame before the first route. */
const routeElevation = (
  h: Html.H<BuilderMessage>,
  route: SnapRouteResponse | null,
  unit: DistanceUnit,
) =>
  route === null
    ? elevationStrip(h, null, 0, 0, unit)
    : elevationStrip(h, route.elevation, route.elevationGainM, route.elevationLossM, unit);

/** The button that asks for the route again after a request without a good answer. */
const snapRetry = (h: Html.H<BuilderMessage>, request: BuilderModel["request"]) =>
  request._tag === "Failed"
    ? h.div
        .key("snap-retry")
        .class("rr-banner")
        .attr("data-tone", "offline")
        .children(
          h.b("Route not updated"),
          h.button.attr("type", "button").on("click", BuilderMessage.Retried()).children("Retry"),
        )
    : null;

/** The export of the answer for the current draft, or `null` without one. */
const routeExport = (model: BuilderModel): RouteExport | null => {
  const route = readyRoute(model);
  return route === null
    ? null
    : {
        name: routeName(model.name),
        polyline: route.polyline,
        distanceM: route.distanceM,
        elevationGainM: route.elevationGainM,
        controlPoints: Arr.map(model.builder.draft.waypoints, ({ lat, lon }) => ({ lat, lon })),
        elevation: route.elevation,
      };
};

/** The shape and the point count of the inspector, or `null` without a route. */
const shapeText = (model: BuilderModel): string | null => {
  const { draft } = model.builder;
  const count = draft.waypoints.length;
  const route = shownRoute(model);
  if (route === null) {
    return count === 0 ? null : `${count} ${count === 1 ? "point" : "points"}`;
  }
  return `${SHAPE_NAMES[shapeOf({ draft, route })]}, ${count} points`;
};

/**
 * Tells if the route service does not answer: the last answer fell back
 * for that reason, or, before an answer, the router state says so.
 */
const isServiceDown = (
  route: SnapRouteResponse | null,
  router: AsyncResult.AsyncResult<{ readonly state: string }, unknown>,
): boolean =>
  route === null
    ? shownValue(router)?.state === "unavailable"
    : route.fallbackReason === "unavailable";

/**
 * The message of each key on the map host: Enter adds a waypoint at the
 * centre, Delete and Backspace remove the selected one, and the arrow keys
 * move the camera.
 */
const HOST_KEYS: ReadonlyMap<string, BuilderMessage> = new Map<string, BuilderMessage>([
  ["Enter", BuilderMessage.AddedAtCentre()],
  ["Delete", BuilderMessage.RemovedSelected()],
  ["Backspace", BuilderMessage.RemovedSelected()],
  ["ArrowLeft", BuilderMessage.Panned({ x: -PAN_PX, y: 0 })],
  ["ArrowRight", BuilderMessage.Panned({ x: PAN_PX, y: 0 })],
  ["ArrowUp", BuilderMessage.Panned({ x: 0, y: -PAN_PX })],
  ["ArrowDown", BuilderMessage.Panned({ x: 0, y: PAN_PX })],
]);

/** The message of a key on the map host, or `undefined` for a key without one. */
const hostKey = ({ key }: { readonly key: string }): BuilderMessage | undefined =>
  HOST_KEYS.get(key);

/**
 * The map stage: the map, the keyboard host over it, the toolbar, the
 * legend, and the status region of the route update.
 */
const mapStage = (
  h: Html.H<BuilderMessage>,
  model: BuilderModel,
  unit: DistanceUnit,
  view: SketchView,
  mapDown: boolean,
) => {
  const data = builderMapData(model.builder, model.line, unit);
  return h.div.class("rr-builder-stage").children(
    MapCanvas(h, {
      key: "builder-map",
      props: {
        data,
        interactive: "edit",
        label: "Route map",
        frame: "builder",
        distanceUnit: unit,
        pan: model.pan,
      },
      slots: {
        fallback: SketchMap(h, {
          key: "sketch-map",
          props: { data, view, active: mapDown, distanceUnit: unit },
          onEmit: sketchMessage,
        }),
      },
      onEmit: mapMessage,
    }),
    h.div
      .ref(MAP_HOST_REF)
      .class("rr-builder-host")
      .attrs({ tabindex: "0", role: "application", "aria-label": "Route map" })
      .on("keydown", hostKey, { preventDefault: true }),
    h.div
      .class("rr-builder-panels")
      .children(
        toolbar(h, model),
        mapDown
          ? h.p.class("rr-builder-offline").attr("role", "note").children("Map unavailable")
          : null,
        legend(h, unit),
      ),
    h.p
      .class("rr-builder-status")
      .attrs({ role: "status", "data-state": model.request._tag })
      .children(statusText(model, unit)),
  );
};

/** What the inspector shows for the model. */
const inspectorView = (model: BuilderModel, unit: DistanceUnit): InspectorView => {
  const route = shownRoute(model);
  const { draft } = model.builder;
  const distances = waypointDistancesM(draft, model.line);
  return {
    name: model.name,
    unit,
    distanceM: route === null ? null : route.distanceM,
    climb:
      route === null || !hasTerrain(route)
        ? null
        : { gainM: route.elevationGainM, lossM: route.elevationLossM },
    shapeText: shapeText(model),
    preference: draft.preference,
    waypoints: Arr.map(draft.waypoints, (waypoint, index) => ({
      id: waypoint.id,
      distanceM: distances[index] ?? 0,
    })),
    selectedId: model.builder.selectedId,
    nudging: model.nudging,
    focusId: model.focusId,
    canSave: readyRoute(model) !== null,
    blocked:
      model.request._tag === "Ready" && hasNoDistance(model.request.route) ? NO_DISTANCE : null,
    save: model.save,
  };
};

/**
 * The model after the server stored the route. The builder now changes that
 * route. A change that the runner made after the save started is not stored,
 * so the guard asks before the page leaves.
 */
const savedModel = (model: BuilderModel, route: SavedRoute): BuilderModel => {
  const { base, save } = model;
  if (save._tag !== "Sending") {
    return model;
  }
  const { line, name } = save;
  const unanswered = base === null ? [] : savesAfter(base, route);
  const next = {
    ...model,
    // The save can go on top of a rename, so the server can hold another name than the save.
    name: model.name === name ? route.name : model.name,
    base: { route, line, unanswered },
    attempt: null,
    save: SaveState.Idle(),
  };
  return isUnsaved(next) ? next : { ...next, save: SaveState.Finished() };
};

/**
 * The model after a save without a good answer. The server can hold the save, or
 * still get it, so the builder remembers it: a new route with `attempt`, and a
 * change of a saved route with `base`.
 */
const failedModel = (model: BuilderModel, reason: string): BuilderModel => {
  const { base, save } = model;
  const next = {
    ...model,
    attempt: attemptAfter(model.attempt, reason),
    save: SaveState.Failed({ reason }),
  };
  if (base === null || save._tag !== "Sending") {
    return next;
  }
  const unanswered = Arr.union(base.unanswered, [contentOf(base, save.line, save.name)]);
  return { ...next, base: { ...base, unanswered } };
};

/** The model when another device deleted the saved route. A save now makes a new one. */
const goneModel = (model: BuilderModel): BuilderModel => ({
  ...model,
  base: null,
  save: SaveState.Gone(),
});

/**
 * The model after a read of the saved routes. The runner can change the name in
 * the library and go back to the builder, and another device can change the
 * route.
 *
 * - The version of an earlier save changes nothing. The next save goes on top of it.
 * - A new name comes into the page, which keeps the drawing and the steps of Undo.
 * - Another version shows only on a page without a change of the runner.
 */
const readModel = (
  model: BuilderModel,
  routes: AsyncResult.AsyncResult<RouteListDocument, unknown>,
): BuilderModel => {
  const { base, save } = model;
  if (base === null || save._tag !== "Idle") {
    return model;
  }
  const newer = newerVersion(base.route, routes);
  if (newer === null || isEarlierSave(newer, base.unanswered)) {
    return model;
  }
  // The line of the builder is the one of `base`, so the drawing of an earlier save does not count.
  if (isRename({ ...base, unanswered: [] }, model.name, newer)) {
    return { ...model, name: newer.name, base: { ...base, route: newer, unanswered: [] } };
  }
  return isChanged(model) ? model : reloadedModel(model, newer);
};

/** The model without a save that waits for its answer. */
const withoutWait = (model: BuilderModel): BuilderModel => {
  switch (model.save._tag) {
    case "Sending":
      return failedModel(model, NO_ANSWER);
    case "Finished":
      return { ...model, save: SaveState.Idle() };
    default:
      return model;
  }
};

/**
 * The model that the history keeps when the runner leaves the page. No
 * command waits for an answer after Back or Forward, so an open request is a
 * failure that the runner can send again.
 */
const keptBuilder = (model: BuilderModel): BuilderModel => ({
  ...withoutWait(model),
  ...(model.request._tag === "Pending"
    ? { request: RouteRequest.Failed({ reason: NO_ANSWER }), line: null }
    : {}),
});

/**
 * The route builder: the ribbon of the draft, the map with its toolbar,
 * legend and keyboard host, the router state, the elevation strip, the
 * inspector, and the export dialog.
 */
export const RouteBuilder = Html.component({
  name: "RouteBuilder",
  props: Schema.Struct({
    userId: Schema.String,
    shown: Schema.Boolean,
    /** The saved route to change, as it was when the page opened, or `null` for a new route. */
    saved: Schema.NullOr(SavedRoute),
  }),
  model: BuilderModel,
  message: BuilderMessage,
  restore: keptBuilder,
  queries: {
    router: { query: GetRouterStatus, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    manifest: { query: GetMapManifest, args: () => ({}) },
    routes: {
      query: ListRoutes,
      args: userQueryArgs,
      onChange: () => BuilderMessage.ReadRoutes(),
    },
    /** The runs give the place of a runner without a saved route. */
    runs: {
      query: ListRuns,
      args: ({ props, queries }) =>
        shownValue(queries.routes)?.routes.length === 0 ? { userId: props.userId } : undefined,
    },
    lastRun: {
      query: GetRun,
      args: ({ props, queries }) => {
        const [run] = shownValue(queries.runs)?.runs ?? [];
        return run === undefined ? undefined : { userId: props.userId, runId: run.id };
      },
    },
  },
})
  .make({
    init: ($) => $.set(openedModel($.props.saved)),
    head: ({ model }) => [Head.title(builderTitle(model.base))],
    update: {
      LostMap: ($) => $.evolve({ mapFailed: true, camera: null }),
      ClickedMap: ($, { lat, lon, view }) =>
        edit(
          $.evolve({ sketch: (sketch) => view ?? sketch }),
          clickWaypoint($.model.builder, { lat, lon }, $.model.line),
        ),
      DraggedWaypoint: ($, { id, lon, lat, view }) =>
        edit(
          $.evolve({ sketch: (sketch) => view ?? sketch }),
          moveWaypoint($.model.builder, id, { lat, lon }),
        ),
      MovedSketch: ($, { view }) => $.evolve({ sketch: () => view }),
      ChoseWaypoint: ($, { id }) => $.evolve({ builder: selectWaypoint($.model.builder, id) }),
      AddedAtCentre: ($) => {
        const { camera } = $.model;
        if (camera !== null) {
          return edit($, addWaypoint($.model.builder, camera));
        }
        const view = sketchView($.model, $.queries);
        return edit(
          $.evolve({ sketch: () => view }),
          addWaypoint($.model.builder, { lat: view.lat, lon: view.lon }),
        );
      },
      MovedCamera: ($, camera) => $.evolve({ camera }),
      Panned: ($, { x, y }) =>
        $.evolve({
          pan: { seq: $.model.pan.seq + 1, x, y },
          sketch: () => panSketch(sketchView($.model, $.queries), x, y),
        }),
      RemovedSelected: ($) =>
        $.model.builder.selectedId === null
          ? $.evolve({})
          : edit($, removeWaypoint($.model.builder, $.model.builder.selectedId)),
      ToggledSnap: ($) => edit($, setSnap($.model.builder, !$.model.builder.draft.snapToPaths)),
      Undid: ($) => edit($, undo($.model.builder)),
      Redid: ($) => edit($, redo($.model.builder)),
      ToggledOutAndBack: ($) => edit($, toggleOutAndBack($.model.builder)),
      Reversed: ($) => edit($, reverse($.model.builder)),
      Cleared: ($) =>
        edit($, clear($.model.builder)).run(HtmlCommand.focus(MAP_HOST_REF, () => Component.noop)),
      ChosePreference: ($, { preference }) => edit($, setPreference($.model.builder, preference)),
      EditedName: ($, { name }) => $.evolve({ name }),
      MovedEarlier: ($, { id }) => shiftWaypoint($, id, -1),
      MovedLater: ($, { id }) => shiftWaypoint($, id, 1),
      Removed: ($, { id }) => {
        const focusId = waypointAfter($.model.builder.draft, id);
        return edit(
          $.evolve({ nudging: $.model.nudging === id ? null : $.model.nudging, focusId }),
          removeWaypoint($.model.builder, id),
        ).run(
          focusId === null
            ? HtmlCommand.focus(MAP_HOST_REF, () => Component.noop)
            : HtmlCommand.focus(REMOVE_WAYPOINT_REF, () => Component.noop),
        );
      },
      ToggledNudge: ($, { id }) =>
        $.evolve({
          nudging: $.model.nudging === id ? null : id,
          builder: selectWaypoint($.model.builder, id),
        }),
      Nudged: ($, { id, eastM, northM }) =>
        edit($, nudgeWaypoint($.model.builder, id, eastM, northM)),
      LeftNudge: ($) => $.evolve({ nudging: null }),
      SnapDue: ($, { seq }) =>
        $.model.request._tag === "Pending" && $.model.request.seq === seq
          ? $.evolve({}).run(
              SnapRoute.make({
                writer: writerOf($.props.userId),
                seq,
                request: snapRequest($.model.builder.draft),
              }),
            )
          : $.evolve({}),
      Snapped: ($, { seq, route }) => {
        const request = answered($.model.request, seq, RouteRequest.Ready({ route }));
        const { draft } = $.model.builder;
        return request === $.model.request
          ? $.evolve({})
          : $.evolve({ request, line: () => ({ draft, route }) });
      },
      SnapFailed: ($, { seq, reason }) => {
        const request = answered($.model.request, seq, RouteRequest.Failed({ reason }));
        return request === $.model.request ? $.evolve({}) : $.evolve({ request, line: null });
      },
      Retried: ($) => {
        if (requestWaypoints($.model.builder.draft).length < 2) {
          return $.evolve({});
        }
        const seq = $.model.seq + 1;
        return $.evolve({ seq, request: RouteRequest.Pending({ seq }) }).run(
          SnapRoute.make({
            writer: writerOf($.props.userId),
            seq,
            request: snapRequest($.model.builder.draft),
          }),
        );
      },
      ClickedSave: ($) => {
        const route = readyRoute($.model);
        if (route === null || isSaving($.model.save)) {
          return $.evolve({});
        }
        const { attempt, base, name } = $.model;
        const line = { draft: $.model.builder.draft, route };
        const content = contentOf(base, line, name);
        const save = () => SaveState.Sending({ line, name });
        if (base !== null) {
          return $.evolve({ save }).run(
            UpdateDrawnRoute.make({
              writer: writerOf($.props.userId),
              route: base.route,
              content,
              unanswered: base.unanswered,
            }),
          );
        }
        const created = { name: content.name, ...content.drawing };
        return $.evolve({ save }).run(
          isRepeat(attempt, created)
            ? SaveDrawnRoute.make({ writer: writerOf($.props.userId), attempt })
            : MakeId.make().pipe(
                Command.map((id) => BuilderMessage.NamedRoute({ id, content: created })),
              ),
        );
      },
      NamedRoute: ($, attempt) => {
        const { id, content } = attempt;
        return $.evolve({ attempt: () => ({ id, content }) }).run(
          SaveDrawnRoute.make({ writer: writerOf($.props.userId), attempt: { id, content } }),
        );
      },
      Saved: ($, { route }) => {
        const next = savedModel($.model, route);
        const { name } = route;
        return isUnsaved(next)
          ? $.set(next).run(goToRoutes(name))
          : $.set(next).run(afterGuard(() => BuilderMessage.Finished({ name })));
      },
      Finished: ($, { name }) => $.evolve({}).run(goToRoutes(name)),
      SaveFailed: ($, { reason }) =>
        $.set(failedModel($.model, reason)).run(focusWhenLost(SAVE_ROUTE_REF)),
      SaveConflicted: ($, { newer }) =>
        $.evolve({
          save: () => SaveState.Conflicted({ newer }),
          base: (base) => (base === null ? null : { ...base, unanswered: [] }),
        }).run(focusWhenLost(SAVE_ROUTE_REF)),
      LostRoute: ($) => $.set(goneModel($.model)).run(focusWhenLost(SAVE_ROUTE_REF)),
      ReadRoutes: ($) => $.set(readModel($.model, $.queries.routes)),
      Reloaded: ($) => {
        const { save } = $.model;
        if (save._tag !== "Conflicted") {
          return $.evolve({});
        }
        const version = versionToLoad(save.newer, $.queries.routes);
        return $.set(version === null ? goneModel($.model) : reloadedModel($.model, version)).run(
          focusWhenLost(SAVE_ROUTE_REF),
        );
      },
      OpenedExport: ($, { opener }) =>
        readyRoute($.model) === null ? $.evolve({}) : $.evolve({ exportFrom: opener }),
      ClosedExport: ($) =>
        $.model.exportFrom === null
          ? $.evolve({})
          : $.evolve({ exportFrom: null }).run(
              HtmlCommand.focus(EXPORT_REFS[$.model.exportFrom], () => Component.noop),
            ),
      Downloaded: ($) => {
        const exported = routeExport($.model);
        const opener = $.model.exportFrom;
        if (exported === null || opener === null) {
          return $.evolve({ exportFrom: null });
        }
        return $.evolve({ exportFrom: null }).run(
          DownloadGpx.make(routeGpxFile(exported)).pipe(Command.asNoop),
          HtmlCommand.focus(EXPORT_REFS[opener], () => Component.noop),
        );
      },
    },
    subscriptions: ({ props }) => [
      props.shown &&
        HtmlSubscription.shortcuts([
          { key: "z", mod: true, shift: false, message: BuilderMessage.Undid() },
          { key: "z", mod: true, shift: true, message: BuilderMessage.Redid() },
          { key: "Z", mod: true, shift: true, message: BuilderMessage.Redid() },
        ]),
    ],
    view: (h, model) => {
      const route = shownRoute(model);
      const unit = unitOf(h.queries.settings);
      const serviceDown = isServiceDown(route, h.queries.router);
      const share = route === null ? null : snappedShare(route);
      return h.div.class("rr-builder-shell").children(
        builderRibbon(h, {
          name: routeName(model.name),
          waypoints: model.builder.draft.waypoints.length,
          snappedPct: share === null ? null : Math.round(share * 100),
          serviceDown,
        }),
        h.section
          .class("rr-page", "rr-builder")
          .attr("aria-label", builderTitle(model.base))
          .children(
            h.h1.class("rr-visually-hidden").children(builderTitle(model.base)),
            h.div
              .class("rr-builder-main")
              .children(
                oldBanner(h, [h.queries.settings, h.queries.router]),
                mapStage(
                  h,
                  model,
                  unit,
                  sketchView(model, h.queries),
                  model.mapFailed || hasNoTiles(h.queries.manifest),
                ),
                serviceDown
                  ? serviceDownPanel(h, readyRoute(model) !== null)
                  : snapRetry(h, model.request),
                routeElevation(h, route, unit),
              ),
            builderInspector(h, inspectorView(model, unit)),
          ),
        exportDialog(
          h,
          model.exportFrom === null || !h.props.shown ? null : routeExport(model),
          {
            cancel: BuilderMessage.ClosedExport(),
            download: BuilderMessage.Downloaded(),
          },
          unit,
        ),
        unsavedChanges(h, h.props.shown && isUnsaved(model)),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetRouterStatus.layer,
        GetSettings.layer,
        GetMapManifest.layer,
        ListRoutes.layer,
        ListRuns.layer,
        GetRun.layer,
        SnapRoute.layer,
        SaveDrawnRoute.layer,
        UpdateDrawnRoute.layer,
        WaitForGuard.layer,
      ),
    ),
  );

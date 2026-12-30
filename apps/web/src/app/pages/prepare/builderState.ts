/**
 * The state of the route builder: the draft of control waypoints with its
 * undo and redo history, and the state of the snap request. The functions
 * are pure, so a test drives them without a view.
 */
import { CreateRouteRequest, SavedRoute } from "@leveret/contract/Routes";
import {
  MAX_ROUTE_WAYPOINTS,
  type RouteCoordinate,
  RoutePreference,
  SnapRouteResponse,
} from "@leveret/contract/Routing";
import {
  decodePolyline,
  type GeoPoint,
  haversineM,
  nearestSegment,
  offsetPoint,
} from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import { SketchSize, SketchView } from "../../map/SketchMap.ts";
import { UiSchema } from "effect/ui";

/** The most drafts that undo keeps. */
export const HISTORY_LIMIT = 100;

/** A control waypoint of the draft. */
const BuilderWaypoint = Schema.Struct({
  id: Schema.String,
  lat: Schema.Finite,
  lon: Schema.Finite,
});

type BuilderWaypoint = typeof BuilderWaypoint.Type;

/** The route that the runner draws: the control waypoints and the routing options. */
const Draft = Schema.Struct({
  waypoints: Schema.Array(BuilderWaypoint),
  outAndBack: Schema.Boolean,
  snapToPaths: Schema.Boolean,
  preference: RoutePreference,
});

export type Draft = typeof Draft.Type;

/** A line, and the draft that it goes through. Its legs are in the order of the passes of that draft. */
export const DrawnLine = Schema.Struct({ draft: Draft, route: SnapRouteResponse });

export type DrawnLine = typeof DrawnLine.Type;

/** The draft, the drafts that undo and redo restore, and the selected waypoint. */
export const BuilderState = Schema.Struct({
  draft: Draft,
  past: Schema.Array(Draft),
  future: Schema.Array(Draft),
  selectedId: Schema.NullOr(Schema.String),
  /** The number of the next waypoint id. */
  nextId: Schema.Int,
});

export type BuilderState = typeof BuilderState.Type;

/**
 * The snap request of the draft: no request, a request in flight with its
 * sequence number, the answer, or the reason of a failure.
 */
export const RouteRequest = UiSchema.TaggedEnum({
  Idle: {},
  Pending: { seq: Schema.Int },
  Ready: { route: SnapRouteResponse },
  Failed: { reason: Schema.String },
});

type RouteRequest = typeof RouteRequest.Type;

/** A new builder: no waypoints, snapping on, paved paths preferred. */
export const initialBuilder: BuilderState = {
  draft: { waypoints: [], outAndBack: false, snapToPaths: true, preference: "pedestrian" },
  past: [],
  future: [],
  selectedId: null,
  nextId: 1,
};

/**
 * The waypoints in the order in which the route passes them. An out-and-back
 * route adds the same waypoints back to the start, without the last one twice.
 */
export const passesOf = ({ outAndBack, waypoints }: Draft): ReadonlyArray<BuilderWaypoint> =>
  outAndBack && waypoints.length >= 2
    ? [...waypoints, ...Arr.reverse(waypoints).slice(1)]
    : waypoints;

/** The waypoints of the snap request: one for each pass. */
export const requestWaypoints = (draft: Draft): ReadonlyArray<RouteCoordinate> =>
  Arr.map(passesOf(draft), ({ lat, lon }) => ({ lat, lon }));

/** Tells if the API accepts the waypoint count of a draft. */
const withinLimit = (draft: Draft): boolean =>
  requestWaypoints(draft).length <= MAX_ROUTE_WAYPOINTS;

/**
 * Makes `draft` the current draft: the old draft goes on `past`, which keeps
 * the last `HISTORY_LIMIT` drafts, and `future` empties. A draft over the
 * waypoint limit of the API changes nothing.
 */
const change = (state: BuilderState, draft: Draft, selectedId = state.selectedId): BuilderState =>
  withinLimit(draft)
    ? {
        ...state,
        draft,
        past: [...state.past, state.draft].slice(-HISTORY_LIMIT),
        future: [],
        selectedId,
      }
    : state;

/** A new waypoint at a position, rounded to six decimals, with the next id. */
const newWaypoint = (state: BuilderState, point: GeoPoint): BuilderWaypoint => ({
  id: `w${state.nextId}`,
  lat: Math.round(point.lat * 1e6) / 1e6,
  lon: Math.round(point.lon * 1e6) / 1e6,
});

/** Puts a new waypoint at `index` of the draft and selects it. */
const placeWaypoint = (state: BuilderState, index: number, point: GeoPoint): BuilderState => {
  const waypoint = newWaypoint(state, point);
  const waypoints = [...state.draft.waypoints];
  waypoints.splice(index, 0, waypoint);
  const next = change(state, { ...state.draft, waypoints }, waypoint.id);
  return next === state ? state : { ...next, nextId: state.nextId + 1 };
};

/** Adds a waypoint at the end of the draft. */
export const addWaypoint = (state: BuilderState, point: GeoPoint): BuilderState =>
  placeWaypoint(state, state.draft.waypoints.length, point);

/** Adds a waypoint after the waypoint at `afterIndex`. */
export const insertWaypoint = (
  state: BuilderState,
  afterIndex: number,
  point: GeoPoint,
): BuilderState =>
  placeWaypoint(state, Math.max(0, Math.min(state.draft.waypoints.length, afterIndex + 1)), point);

/** Moves one waypoint to a new position, as one history entry. */
export const moveWaypoint = (state: BuilderState, id: string, point: GeoPoint): BuilderState => {
  const known = Arr.some(state.draft.waypoints, (waypoint) => waypoint.id === id);
  if (!known) {
    return state;
  }
  const waypoints = Arr.map(state.draft.waypoints, (waypoint) =>
    waypoint.id === id ? { ...newWaypoint(state, point), id } : waypoint,
  );
  return change(state, { ...state.draft, waypoints }, id);
};

/** Moves one waypoint by metres east and north. */
export const nudgeWaypoint = (
  state: BuilderState,
  id: string,
  eastM: number,
  northM: number,
): BuilderState => {
  const waypoint = Arr.findFirst(state.draft.waypoints, (candidate) => candidate.id === id);
  return waypoint._tag === "None"
    ? state
    : moveWaypoint(state, id, offsetPoint(waypoint.value, eastM, northM));
};

/** Removes one waypoint. The selection clears when it held that waypoint. */
export const removeWaypoint = (state: BuilderState, id: string): BuilderState => {
  const waypoints = Arr.filter(state.draft.waypoints, (waypoint) => waypoint.id !== id);
  return waypoints.length === state.draft.waypoints.length
    ? state
    : change(
        state,
        { ...state.draft, waypoints },
        state.selectedId === id ? null : state.selectedId,
      );
};

/** Moves one waypoint to `toIndex` in the order of the draft. */
export const reorderWaypoint = (state: BuilderState, id: string, toIndex: number): BuilderState => {
  const from = Arr.findFirstIndex(state.draft.waypoints, (waypoint) => waypoint.id === id);
  const waypoint = from._tag === "Some" ? state.draft.waypoints[from.value] : undefined;
  const to = Math.max(0, Math.min(state.draft.waypoints.length - 1, toIndex));
  if (from._tag === "None" || waypoint === undefined || from.value === to) {
    return state;
  }
  const waypoints = [...state.draft.waypoints];
  waypoints.splice(from.value, 1);
  waypoints.splice(to, 0, waypoint);
  return change(state, { ...state.draft, waypoints }, id);
};

/** Reverses the order of the waypoints. */
export const reverse = (state: BuilderState): BuilderState =>
  state.draft.waypoints.length < 2
    ? state
    : change(state, { ...state.draft, waypoints: Arr.reverse(state.draft.waypoints) });

/** Turns the way back to the start on or off. */
export const toggleOutAndBack = (state: BuilderState): BuilderState =>
  change(state, { ...state.draft, outAndBack: !state.draft.outAndBack });

/** Turns path snapping on or off. */
export const setSnap = (state: BuilderState, snapToPaths: boolean): BuilderState =>
  state.draft.snapToPaths === snapToPaths ? state : change(state, { ...state.draft, snapToPaths });

/** Sets the paths that the router prefers. */
export const setPreference = (state: BuilderState, preference: RoutePreference): BuilderState =>
  state.draft.preference === preference ? state : change(state, { ...state.draft, preference });

/** Removes every waypoint. The options stay. */
export const clear = (state: BuilderState): BuilderState =>
  state.draft.waypoints.length === 0
    ? state
    : change(state, { ...state.draft, waypoints: [] }, null);

/** Selects one waypoint, or none. A selection is not a history entry. */
export const selectWaypoint = (state: BuilderState, id: string | null): BuilderState => ({
  ...state,
  selectedId:
    id !== null && Arr.some(state.draft.waypoints, (waypoint) => waypoint.id === id) ? id : null,
});

/** Keeps the selection only when the draft still holds that waypoint. */
const keptSelection = (draft: Draft, selectedId: string | null): string | null =>
  selectedId !== null && Arr.some(draft.waypoints, (waypoint) => waypoint.id === selectedId)
    ? selectedId
    : null;

/** Restores the previous draft. */
export const undo = (state: BuilderState): BuilderState => {
  const previous = state.past[state.past.length - 1];
  return previous === undefined
    ? state
    : {
        ...state,
        draft: previous,
        past: state.past.slice(0, -1),
        future: [state.draft, ...state.future],
        selectedId: keptSelection(previous, state.selectedId),
      };
};

/** Restores the draft that the last undo removed. */
export const redo = (state: BuilderState): BuilderState => {
  const [next, ...rest] = state.future;
  return next === undefined
    ? state
    : {
        ...state,
        draft: next,
        past: [...state.past, state.draft].slice(-HISTORY_LIMIT),
        future: rest,
        selectedId: keptSelection(next, state.selectedId),
      };
};

/** The distance in metres within which a click on the line inserts a waypoint. */
const LINE_HIT_M = 20;

/**
 * The two waypoints of the leg that a click hits, or none for a click off the
 * line. A leg of the way back has the same two as the leg of the way there.
 */
const hitLeg = (point: GeoPoint, { draft, route }: DrawnLine): ReadonlyArray<BuilderWaypoint> => {
  const nearest = nearestSegment(point, decodePolyline(route.polyline));
  if (nearest === null || nearest.distanceM > LINE_HIT_M) {
    return [];
  }
  const leg = Arr.findFirstIndex(route.legs, ({ endIndex }) => nearest.index < endIndex);
  return Option.isNone(leg) ? [] : passesOf(draft).slice(leg.value, leg.value + 2);
};

/** The straight distance between two points, or 0 without one of them. */
const gapM = (from: GeoPoint | undefined, to: GeoPoint | undefined): number =>
  from === undefined || to === undefined ? 0 : haversineM(from, to);

/** The metres that the straight way through the waypoints gets longer with a point after `afterIndex`. */
const detourM = (
  waypoints: ReadonlyArray<GeoPoint>,
  afterIndex: number,
  point: GeoPoint,
): number => {
  const from = waypoints[afterIndex];
  const to = waypoints[afterIndex + 1];
  return gapM(from, point) + gapM(point, to) - gapM(from, to);
};

/**
 * The index of the waypoint that a new one follows in a leg of a line. The
 * new one goes between the two waypoints of the leg. The line can be of an
 * earlier draft: when the draft has more waypoints between those two by now,
 * or lost one of them, the shortest detour decides. It also decides without a leg.
 */
const indexInLeg = (
  { waypoints }: Draft,
  leg: ReadonlyArray<BuilderWaypoint>,
  point: GeoPoint,
): number => {
  const ends = Arr.getSomes(
    Arr.map(leg, ({ id }) => Arr.findFirstIndex(waypoints, (waypoint) => waypoint.id === id)),
  );
  const places =
    leg.length > 0 && ends.length === leg.length
      ? Arr.range(Math.min(...ends), Math.max(...ends) - 1)
      : Arr.range(-1, waypoints.length - 1);
  return Arr.min(
    places,
    Order.mapInput(Order.Number, (index: number) => detourM(waypoints, index, point)),
  );
};

/**
 * Adds a waypoint for a click on the map. A click within `LINE_HIT_M` of a
 * leg of the line on the map puts it in that leg. Another click adds it at the
 * end.
 */
export const clickWaypoint = (
  state: BuilderState,
  point: GeoPoint,
  line: DrawnLine | null,
): BuilderState => {
  const leg = line === null ? [] : hitLeg(point, line);
  return leg.length === 0
    ? addWaypoint(state, point)
    : insertWaypoint(state, indexInLeg(state.draft, leg, point), point);
};

/**
 * Adds a waypoint for a drag of the line. `anchor` is the position on the line
 * where the drag started, and it gives the leg of the new waypoint. A line
 * that changed during the drag can be away from the anchor, or be gone.
 */
export const insertOnLine = (
  state: BuilderState,
  anchor: GeoPoint,
  point: GeoPoint,
  line: DrawnLine | null,
): BuilderState =>
  insertWaypoint(
    state,
    indexInLeg(state.draft, line === null ? [] : hitLeg(anchor, line), anchor),
    point,
  );

/**
 * The request state after an answer. Only the answer of the request in
 * flight counts: an answer with an older sequence number changes nothing.
 */
export const answered = (request: RouteRequest, seq: number, next: RouteRequest): RouteRequest =>
  request._tag === "Pending" && request.seq === seq ? next : request;

/** The control that opened the export dialog, so the focus returns to it. */
export const ExportOpener = Schema.Literals(["inspector", "banner"]);

export type ExportOpener = typeof ExportOpener.Type;

/**
 * The save of the builder.
 *
 * - `Sending`: what the page sent, to tell a later change from it.
 * - `Finished`: the server holds the route, and the page is about to leave.
 * - `Conflicted`: another device changed the saved route first. `newer` is its version.
 * - `Gone`: another device deleted the saved route, so a save makes a new one.
 */
export const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Sending: { line: DrawnLine, name: Schema.String },
  Finished: {},
  Failed: { reason: Schema.String },
  Conflicted: { newer: SavedRoute },
  Gone: {},
});

export type SaveState = typeof SaveState.Type;

/** What the runner and the API do in the route builder. */
export const BuilderMessage = UiSchema.TaggedEnum({
  /** The live map shows in place of the sketch map. */
  ReadiedMap: {},
  /** The live map cannot start, so the sketch map stays. */
  LostMap: {},
  /** `view` is the view of the sketch map, absent for the live map. */
  ClickedMap: {
    lon: Schema.Finite,
    lat: Schema.Finite,
    view: Schema.optionalKey(SketchView),
  },
  DraggedWaypoint: {
    id: Schema.String,
    lon: Schema.Finite,
    lat: Schema.Finite,
    view: Schema.optionalKey(SketchView),
  },
  /** A drag of the line. The anchor is the position on the line where it started. */
  InsertedWaypoint: {
    lon: Schema.Finite,
    lat: Schema.Finite,
    anchorLon: Schema.Finite,
    anchorLat: Schema.Finite,
    view: Schema.optionalKey(SketchView),
  },
  MovedSketch: { view: SketchView },
  ChoseWaypoint: { id: Schema.String },
  AddedAtCentre: {},
  RemovedSelected: {},
  MovedCamera: { lon: Schema.Finite, lat: Schema.Finite },
  /** The place search asks for a move of the camera. */
  ChosePlace: { lon: Schema.Finite, lat: Schema.Finite, zoom: Schema.Finite },
  Panned: { x: Schema.Finite, y: Schema.Finite },
  ToggledSnap: {},
  Undid: {},
  Redid: {},
  ToggledOutAndBack: {},
  Reversed: {},
  /** The size of the sketch map. */
  ResizedSketch: SketchSize.fields,
  ToggledGrade: { on: Schema.Boolean },
  Cleared: {},
  ChosePreference: { preference: RoutePreference },
  EditedName: { name: Schema.String },
  MovedEarlier: { id: Schema.String },
  MovedLater: { id: Schema.String },
  Removed: { id: Schema.String },
  ToggledNudge: { id: Schema.String },
  Nudged: { id: Schema.String, eastM: Schema.Finite, northM: Schema.Finite },
  LeftNudge: {},
  SnapDue: { seq: Schema.Int },
  Snapped: { seq: Schema.Int, route: SnapRouteResponse },
  SnapFailed: { seq: Schema.Int, reason: Schema.String },
  Retried: {},
  ClickedSave: {},
  Saved: { route: SavedRoute },
  Finished: { name: Schema.String },
  /** The identifier is for a route that the page did not send before. */
  NamedRoute: { id: Schema.String, content: CreateRouteRequest },
  SaveFailed: { reason: Schema.String },
  /** Another device changed the route first, to `newer`. */
  SaveConflicted: { newer: SavedRoute },
  /** Another device deleted the route. */
  LostRoute: {},
  /** The page has a new list of the saved routes. */
  ReadRoutes: {},
  /** Shows the saved route again as the other device left it. */
  Reloaded: {},
  OpenedExport: { opener: ExportOpener },
  ClosedExport: {},
  Downloaded: {},
});

export type BuilderMessage = typeof BuilderMessage.Type;

/** The metres of one nudge step, and of one step with Shift. */
const NUDGE_M = { small: 25, large: 100 };

/** The nudge of an arrow key in nudge mode, or `null` for another key. */
export const nudgeFor = (id: string, key: string, shift: boolean): BuilderMessage | null => {
  const step = shift ? NUDGE_M.large : NUDGE_M.small;
  switch (key) {
    case "ArrowUp":
      return BuilderMessage.Nudged({ id, eastM: 0, northM: step });
    case "ArrowDown":
      return BuilderMessage.Nudged({ id, eastM: 0, northM: -step });
    case "ArrowRight":
      return BuilderMessage.Nudged({ id, eastM: step, northM: 0 });
    case "ArrowLeft":
      return BuilderMessage.Nudged({ id, eastM: -step, northM: 0 });
    case "Escape":
      return BuilderMessage.LeftNudge();
    default:
      return null;
  }
};

const isSameWaypoint = (one: BuilderWaypoint, other: BuilderWaypoint | undefined): boolean =>
  one.id === other?.id && one.lat === other.lat && one.lon === other.lon;

/** The metres of the leg of a line between two waypoints, in one of its directions. */
const legDistanceM = (
  { draft: { waypoints }, route }: DrawnLine,
  from: BuilderWaypoint,
  to: BuilderWaypoint,
): Option.Option<number> =>
  Arr.findFirstIndex(waypoints, (waypoint, index) => {
    const next = waypoints[index + 1];
    return (
      (isSameWaypoint(from, waypoint) && isSameWaypoint(to, next)) ||
      (isSameWaypoint(to, waypoint) && isSameWaypoint(from, next))
    );
  }).pipe(Option.flatMapNullishOr((leg) => route.legs[leg]?.distanceM));

/**
 * The distance from the start of each waypoint in metres: the sum of the legs
 * of the line between the same waypoints. The line can be of an earlier draft.
 * Between two waypoints without a leg, the straight distance counts.
 */
export const waypointDistancesM = (
  { waypoints }: Draft,
  line: DrawnLine | null,
): ReadonlyArray<number> => {
  const distances: Array<number> = [];
  let total = 0;
  for (const [index, waypoint] of waypoints.entries()) {
    const previous = waypoints[index - 1];
    if (previous !== undefined) {
      const routed = line === null ? Option.none() : legDistanceM(line, previous, waypoint);
      total += Option.getOrElse(routed, () => haversineM(previous, waypoint));
    }
    distances[index] = total;
  }
  return distances;
};

/** The share of the distance on snapped legs, from 0 to 1, or `null` without a distance. */
export const snappedShare = (route: SnapRouteResponse): number | null => {
  const total = Arr.reduce(route.legs, 0, (sum, leg) => sum + leg.distanceM);
  const snapped = Arr.reduce(route.legs, 0, (sum, leg) =>
    leg.snapped ? sum + leg.distanceM : sum,
  );
  return total > 0 ? snapped / total : null;
};

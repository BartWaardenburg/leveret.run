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
import { type GeoPoint, haversineM, nearestSegment, offsetPoint } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { SketchView } from "../../map/SketchMap.ts";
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
export const Draft = Schema.Struct({
  waypoints: Schema.Array(BuilderWaypoint),
  outAndBack: Schema.Boolean,
  snapToPaths: Schema.Boolean,
  preference: RoutePreference,
});

export type Draft = typeof Draft.Type;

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
 * The waypoints of the snap request. An out-and-back route adds the same
 * waypoints back to the start, without the last one twice.
 */
export const requestWaypoints = (draft: Draft): ReadonlyArray<RouteCoordinate> => {
  const there = Arr.map(draft.waypoints, ({ lat, lon }) => ({ lat, lon }));
  return draft.outAndBack && there.length >= 2 ? [...there, ...Arr.reverse(there).slice(1)] : there;
};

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
 * Adds a waypoint for a click on the map. A click within `LINE_HIT_M` of
 * a leg between two waypoints of the draft inserts the waypoint in that
 * leg. Another click adds it at the end. `line` is the drawn route and
 * `legEnds` the index of the last line point of each leg.
 */
export const clickWaypoint = (
  state: BuilderState,
  point: GeoPoint,
  line: ReadonlyArray<GeoPoint>,
  legEnds: ReadonlyArray<number>,
): BuilderState => {
  const nearest = nearestSegment(point, line);
  if (nearest === null || nearest.distanceM > LINE_HIT_M) {
    return addWaypoint(state, point);
  }
  const leg = Arr.findFirstIndex(legEnds, (end) => nearest.index < end);
  return leg._tag === "Some" && leg.value < state.draft.waypoints.length - 1
    ? insertWaypoint(state, leg.value, point)
    : addWaypoint(state, point);
};

/**
 * The request state after an answer. Only the answer of the request in
 * flight counts: an answer with an older sequence number changes nothing.
 */
export const answered = (request: RouteRequest, seq: number, next: RouteRequest): RouteRequest =>
  request._tag === "Pending" && request.seq === seq ? next : request;

/** The control that opened the export dialog, so the focus returns to it. */
export const ExportOpener = Schema.Literals(["toolbar", "banner"]);

export type ExportOpener = typeof ExportOpener.Type;

/**
 * The save of the builder.
 *
 * - `Sending`: what the page sent, to tell a later change from it.
 * - `Finished`: the server holds the route, and the page is about to leave.
 * - `Conflicted`: another device changed the saved route first.
 * - `Gone`: another device deleted the saved route, so a save makes a new one.
 */
export const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Sending: { draft: Draft, name: Schema.String, route: SnapRouteResponse },
  Finished: {},
  Failed: { reason: Schema.String },
  Conflicted: {},
  Gone: {},
});

export type SaveState = typeof SaveState.Type;

/** What the runner and the API do in the route builder. */
export const BuilderMessage = UiSchema.TaggedEnum({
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
  MovedSketch: { view: SketchView },
  ChoseWaypoint: { id: Schema.String },
  AddedAtCentre: {},
  RemovedSelected: {},
  MovedCamera: { lon: Schema.Finite, lat: Schema.Finite },
  Panned: { x: Schema.Finite, y: Schema.Finite },
  ToggledSnap: {},
  Undid: {},
  Redid: {},
  ToggledOutAndBack: {},
  Reversed: {},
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
  /** Another device changed the route first. */
  SaveConflicted: {},
  /** Another device deleted the route. */
  LostRoute: {},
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

/**
 * The distance from the start of each waypoint in metres. With an answer
 * for the same waypoints, the sum of the routed legs before it. Otherwise
 * the straight distance along the waypoints.
 */
export const waypointDistancesM = (
  waypoints: ReadonlyArray<GeoPoint>,
  route: SnapRouteResponse | null,
): ReadonlyArray<number> => {
  const distances: Array<number> = [];
  let total = 0;
  for (const [index, waypoint] of waypoints.entries()) {
    const previous = waypoints[index - 1];
    const leg = route === null ? undefined : route.legs[index - 1];
    if (previous !== undefined) {
      total += leg === undefined ? haversineM(previous, waypoint) : leg.distanceM;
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

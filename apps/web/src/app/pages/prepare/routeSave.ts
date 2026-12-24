/**
 * What a save of the route builder sends, and what the server holds after it.
 *
 * A save sends the name and the whole drawing. An accepted save then means
 * that the server holds the route that the page shows. The server accepts a
 * name that it already has from each version, so a save of only the name can
 * hide that the server holds another drawing.
 */
import {
  type CreateRouteRequest,
  RouteDrawing,
  type RouteListDocument,
  SavedRoute,
} from "@leveret/contract/Routes";
import type { SnapRouteResponse } from "@leveret/contract/Routing";
import { decodePolyline, routeShape } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import { AsyncResult } from "effect/reactivity";
import { shownValue } from "../../leveret.ts";
import { DrawnLine } from "./builderState.ts";

/** The name of a route that the runner did not name. */
const DEFAULT_NAME = "New route";

/** The name and the drawing that a save sends. */
export const RouteContent = Schema.Struct({ name: Schema.NonEmptyString, drawing: RouteDrawing });

type RouteContent = typeof RouteContent.Type;

/** The saved route that the builder changes, as the server gave it last. */
export const RouteBase = Schema.Struct({
  route: SavedRoute,
  /** The line of the stored drawing. It shows again when the draft comes back to it. */
  line: DrawnLine,
  /** The saves without an answer. The server can hold one of them on top of `route`, or still get it. */
  unanswered: Schema.Array(RouteContent),
});

type RouteBase = typeof RouteBase.Type;

/** The name that the route saves under. */
export const routeName = (name: string): string => {
  const trimmed = Str.trim(name);
  return trimmed === "" ? DEFAULT_NAME : trimmed;
};

/** Tells if a profile holds terrain or file data, so its climb is a real number. */
export const hasTerrain = (route: SnapRouteResponse): boolean =>
  route.elevation.source !== "synthetic";

/** The shape of a drawn line: out and back with the toggle, else the shape of the line. */
export const shapeOf = ({ draft, route }: DrawnLine): CreateRouteRequest["shape"] =>
  draft.outAndBack ? "out_and_back" : routeShape(decodePolyline(route.polyline), route.distanceM);

/** The drawing of a line. A synthetic profile saves an unknown climb. */
const drawingOf = (line: DrawnLine): RouteDrawing => {
  const { draft, route } = line;
  return {
    distanceM: Math.round(route.distanceM),
    elevationGainM: hasTerrain(route) ? Math.round(route.elevationGainM) : null,
    shape: shapeOf(line),
    polyline: route.polyline,
    controlPoints: Arr.map(draft.waypoints, ({ lat, lon }) => ({ lat, lon })),
    watchPolyline: route.watchPolyline,
    elevation: route.elevation,
    preference: draft.preference,
  };
};

/** The drawing of a saved route as the server holds it. */
const storedDrawing = (route: SavedRoute): RouteDrawing =>
  Struct.omit(route, ["id", "name", "changeSeq"]);

/**
 * The content of a save. The line of the saved route sends its drawing as the
 * server holds it, so a save of only the name changes only the name.
 */
export const contentOf = (base: RouteBase | null, line: DrawnLine, name: string): RouteContent => ({
  name: routeName(name),
  drawing:
    base !== null && Equal.equals(line, base.line) ? storedDrawing(base.route) : drawingOf(line),
});

/** Tells if a version of a route has the content of a save. */
const holdsContent = (route: SavedRoute, { name, drawing }: RouteContent): boolean =>
  Equal.equals({ ...route, ...drawing, name }, route);

/** Tells if a version of a route has the content of an earlier save without an answer. */
export const isEarlierSave = (route: SavedRoute, unanswered: RouteBase["unanswered"]): boolean =>
  Arr.some(unanswered, (save) => holdsContent(route, save));

/**
 * Tells if a newer version has only another name than `route`, or than an
 * earlier save. The runner gave the route that name in the library or on
 * another device. A name that the runner typed in the builder competes with it,
 * unless the two are the same.
 */
export const isRename = (
  { route, unanswered }: Pick<RouteBase, "route" | "unanswered">,
  name: string,
  newer: SavedRoute,
): boolean =>
  Arr.contains([route.name, newer.name], routeName(name)) &&
  Arr.some([storedDrawing(route), ...Arr.map(unanswered, ({ drawing }) => drawing)], (drawing) =>
    holdsContent(newer, { name: newer.name, drawing }),
  );

/**
 * The saves that the server can still get after it gave `route` for a save. It
 * takes a save only on the version that the save started from, so a new version
 * ends all earlier saves. The version is not new when `base` has it, or when an
 * earlier save has its content.
 */
export const savesAfter = (
  { route: { changeSeq }, unanswered }: RouteBase,
  route: SavedRoute,
): RouteBase["unanswered"] =>
  route.changeSeq === changeSeq || isEarlierSave(route, unanswered) ? unanswered : [];

/** The version of a route in the list when it is newer than `route`, else `null`. */
export const newerVersion = (
  route: SavedRoute,
  list: AsyncResult.AsyncResult<RouteListDocument, unknown>,
): SavedRoute | null =>
  Option.getOrNull(
    Arr.findFirst(
      shownValue(list)?.routes ?? [],
      ({ id, changeSeq }) => id === route.id && changeSeq > route.changeSeq,
    ),
  );

/**
 * The version of a route that shows after a conflict: `newer`, which the
 * conflict gave, or a later one of the list. The list can still be from before
 * the conflict. `null` when a list from after it has the route no more.
 */
export const versionToLoad = (
  newer: SavedRoute,
  list: AsyncResult.AsyncResult<RouteListDocument, unknown>,
): SavedRoute | null => {
  const listed = Arr.findFirst(shownValue(list)?.routes ?? [], ({ id }) => id === newer.id);
  if (Option.isSome(listed)) {
    return listed.value.changeSeq > newer.changeSeq ? listed.value : newer;
  }
  return AsyncResult.isSuccess(list) && !list.waiting ? null : newer;
};

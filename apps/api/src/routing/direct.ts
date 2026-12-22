/**
 * The direct router: a straight leg between two waypoints. The routing
 * service uses it without a Valhalla service, when the runner turns path
 * snapping off, and for a leg that Valhalla cannot route.
 */
import { directRoute, type GeoPoint } from "@leveret/models/Route";
import * as Arr from "effect/Array";

/** One leg of a route before the legs are joined. */
export interface LegLine {
  /** The points of the leg, with both waypoints. */
  readonly points: ReadonlyArray<GeoPoint>;
  /** The router snapped the leg to paths. */
  readonly snapped: boolean;
  /** The terrain elevation every 30 m along the leg, or `null` when it is not known. */
  readonly elevationM: ReadonlyArray<number> | null;
}

/** The straight leg from `from` to `to`, with a point every 50 m. */
export const directLeg = (from: GeoPoint, to: GeoPoint): LegLine => ({
  points: Arr.map(directRoute([from, to]).points, ({ lat, lon }) => ({ lat, lon })),
  snapped: false,
  elevationM: null,
});

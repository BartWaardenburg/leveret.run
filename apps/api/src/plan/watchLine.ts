/**
 * Shared watch polyline selection and hashing used by both
 * `GET /prepared-runs` and `GET /routes/:routeId/pack`.
 */
import type { InternalError } from "@leveret/contract/Errors";
import { MAX_WATCH_ROUTE_POINTS } from "@leveret/contract/PreparedRunV2";
import { decodePolyline, encodePolyline, simplifyToLimit } from "@leveret/models/Route";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { sha256HexString } from "../auth/crypto.ts";
import { orInternal } from "../errors/internalError.ts";

const WATCH_ROUTE_HASH_LENGTH = 16;

/** Minimal polyline fields needed to derive the watch line. */
interface WatchLineSource {
  readonly polyline: string;
  readonly watchPolyline: string;
}

/**
 * The line that the watch draws, or `null` for a route without a line. The
 * stored watch line serves when it is inside the limit. Else the line comes
 * from the full route, so the tolerance holds for each point of the route.
 */
export const watchLineOf = (route: WatchLineSource): string | null => {
  const watchPoints = decodePolyline(route.watchPolyline);
  if (watchPoints.length > 1 && watchPoints.length <= MAX_WATCH_ROUTE_POINTS) {
    return route.watchPolyline;
  }
  const fullPoints = decodePolyline(route.polyline);
  const points = fullPoints.length > 1 ? fullPoints : watchPoints;
  return points.length > 1
    ? encodePolyline(simplifyToLimit(points, MAX_WATCH_ROUTE_POINTS).points)
    : null;
};

/** The 16-character lowercase hex SHA-256 prefix of a watch polyline. */
export const watchLineHash = (polyline: string): Effect.Effect<string, InternalError> =>
  sha256HexString(polyline).pipe(
    orInternal("plan.watchRoute"),
    Effect.map((hash) => Str.slice(0, WATCH_ROUTE_HASH_LENGTH)(hash)),
  );

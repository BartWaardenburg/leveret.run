/**
 * Shared constants for the `LRP1` watch route pack format and endpoint
 * (docs/architecture/decisions/0007-maps-and-routes.md).
 */

/** The wire format version of the `LRP1` route pack. */
export const ROUTE_PACK_VERSION = 1;

/** The MIME media type served by `GET /routes/:routeId/pack`. */
export const ROUTE_PACK_MEDIA_TYPE = "application/vnd.leveret.route-pack";

/** The hard byte limit of a route pack (384 KiB). */
export const MAX_ROUTE_PACK_BYTES = 393_216;

/** Corridor half-widths in metres tried in order until the pack fits `MAX_ROUTE_PACK_BYTES`. */
export const ROUTE_PACK_BUFFERS_M: ReadonlyArray<number> = [750, 500, 350, 250];

/** The vector tile zoom read by the route pack builder. */
export const ROUTE_PACK_TILE_ZOOM = 14;

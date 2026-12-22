/**
 * The map manifest: what the API knows about the base map tiles
 * (docs/architecture/decisions/0007-maps-and-routes.md). The web and the
 * phone read it before they ask for a tile, so a stack without an archive
 * draws the fallback map and makes zero tile requests.
 */
import * as Schema from "effect/Schema";

/** The version of the map manifest document. */
export const MAP_MANIFEST_VERSION = 1;

const Longitude = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(-180),
  Schema.isLessThanOrEqualTo(180),
);
const Latitude = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(-90),
  Schema.isLessThanOrEqualTo(90),
);
const Zoom = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(30));

/** The area that the tiles cover, in degrees. */
export const MapBounds = Schema.Struct({
  west: Longitude,
  south: Latitude,
  east: Longitude,
  north: Latitude,
}).annotate({ identifier: "MapBounds" });

export type MapBounds = typeof MapBounds.Type;

/** The answer of `GET /map/manifest`. */
export const MapManifest = Schema.Struct({
  version: Schema.Literal(MAP_MANIFEST_VERSION),
  /** Tiles exist: an archive in the `MapTiles` bucket, or another tile host. */
  available: Schema.Boolean,
  /** The glyph ranges of the map labels exist. */
  labels: Schema.Boolean,
  /** The absolute tile URL template of another tile host, or `null` when this API serves the tiles. */
  tileUrlTemplate: Schema.NullOr(Schema.String),
  minZoom: Zoom,
  maxZoom: Zoom,
  bounds: Schema.NullOr(MapBounds),
  /** The identity of the tile set: a new value means new tiles. Empty without tiles. */
  tilesetId: Schema.String,
}).annotate({ identifier: "MapManifest" });

export type MapManifest = typeof MapManifest.Type;

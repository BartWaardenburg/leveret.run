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

/** The minimum trimmed length of a place search query. */
export const MAP_PLACES_MIN_QUERY_LENGTH = 2;

/** The maximum trimmed length of a place search query. */
export const MAP_PLACES_MAX_QUERY_LENGTH = 64;

/** The minimum number of places a search may ask for. */
export const MAP_PLACES_MIN_LIMIT = 1;

/** The maximum number of places a search may ask for. */
export const MAP_PLACES_MAX_LIMIT = 8;

/** The default number of places a search returns when `limit` is omitted. */
export const MAP_PLACES_DEFAULT_LIMIT = 6;

/** The kind of a named place in the search index. */
export const MapPlaceKind = Schema.Literals([
  "city",
  "town",
  "village",
  "neighbourhood",
  "park",
  "forest",
  "heath",
  "water",
]).annotate({ identifier: "MapPlaceKind" });

export type MapPlaceKind = typeof MapPlaceKind.Type;

/** One named place in the map search index and in `GET /map/places`. */
export const MapPlace = Schema.Struct({
  name: Schema.NonEmptyString,
  kind: MapPlaceKind,
  /** The name of the nearest larger place, or empty when none applies. */
  region: Schema.String,
  lon: Longitude,
  lat: Latitude,
  /** Importance rank where lower numbers rank higher. */
  rank: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}).annotate({ identifier: "MapPlace" });

export type MapPlace = typeof MapPlace.Type;

/** The answer of `GET /map/places`. */
export const MapPlacesResponse = Schema.Struct({
  places: Schema.Array(MapPlace),
}).annotate({ identifier: "MapPlacesResponse" });

export type MapPlacesResponse = typeof MapPlacesResponse.Type;

/** Trimmed search query for `GET /map/places`. */
export const MapPlaceQuery = Schema.Trim.check(
  Schema.isMinLength(MAP_PLACES_MIN_QUERY_LENGTH),
  Schema.isMaxLength(MAP_PLACES_MAX_QUERY_LENGTH),
);

/** Optional `<lon>,<lat>` bias coordinate for `GET /map/places`. */
export const MapPlaceNear = Schema.String.check(
  Schema.isPattern(/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/u),
);

/** Optional result count limit for `GET /map/places`. */
export const MapPlacesLimit = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(MAP_PLACES_MIN_LIMIT),
  Schema.isLessThanOrEqualTo(MAP_PLACES_MAX_LIMIT),
);

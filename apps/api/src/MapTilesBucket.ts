import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * R2 bucket holding the PMTiles archive of the base map under `PMTILES_KEY`
 * and the glyph ranges of the map labels under `fonts/<fontstack>/<range>.pbf`.
 * An empty bucket is a normal state: the map manifest then reports no tiles.
 */
const MapTilesBucket = Cloudflare.R2.Bucket("MapTiles");

/** Binds the `MapTiles` R2 bucket to a Worker for read access. */
export const bindMapTilesBucket = Cloudflare.R2.ReadBucket(MapTilesBucket);

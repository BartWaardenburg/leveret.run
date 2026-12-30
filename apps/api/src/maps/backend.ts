/**
 * The tile backend of the API: the map manifest, the tiles of the PMTiles
 * archive and the glyph ranges of the labels, all from the `MapTiles` bucket.
 */
import type { InternalError } from "@leveret/contract/Errors";
import { MAP_MANIFEST_VERSION, type MapManifest } from "@leveret/contract/Maps";
import { MAP_FONTS, MAP_MAX_TILE_ZOOM } from "@leveret/tokens/mapStyle";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { sha256HexString } from "../auth/crypto.ts";
import { orInternal } from "../errors/internalError.ts";
import type { TileBackend, TileBytes } from "../http/tileRoutes.ts";
import type { MapTilesConfig } from "./config.ts";
import { makePlacesIndex } from "./placesIndex.ts";
import { makeTileArchive, type TileArchiveError } from "./TileArchive.ts";

/**
 * The read access to the `MapTiles` bucket that the backend needs. `get`
 * reads a whole object, or `length` bytes at `offset` of it.
 */
export interface MapTilesStore {
  readonly head: (key: string) => Effect.Effect<{ readonly etag: string } | null, TileArchiveError>;
  readonly get: (
    key: string,
    range: { readonly offset: number; readonly length: number } | null,
  ) => Effect.Effect<TileBytes | null, TileArchiveError>;
}

/** The R2 key of one glyph range of one font stack. */
const glyphKey = (fontstack: string, range: string): string => `fonts/${fontstack}/${range}.pbf`;

/** The glyph range whose presence turns the labels on. */
const LABEL_PROBE_KEY = glyphKey(MAP_FONTS.regular, "0-255");

/** The length of the tileset id of another tile host, in hex digits. */
const URL_TILESET_ID_LENGTH = 16;

const absentManifest = (labels: boolean): MapManifest => ({
  version: MAP_MANIFEST_VERSION,
  available: false,
  labels,
  tileUrlTemplate: null,
  minZoom: 0,
  maxZoom: MAP_MAX_TILE_ZOOM,
  bounds: null,
  tilesetId: "",
});

/**
 * The tile backend of the API. With `MAP_TILES_URL`, the manifest points
 * the clients to that host, and this API serves no tile.
 */
export const makeTileBackend = (store: MapTilesStore, config: MapTilesConfig): TileBackend => {
  const archive = makeTileArchive(
    {
      readRange: (offset, length) => store.get(config.archiveKey, { offset, length }),
      readEtag: Effect.suspend(() => store.head(config.archiveKey)).pipe(
        Effect.map((object) => (object === null ? null : object.etag)),
      ),
    },
    config.archiveKey,
  );

  const placesIndex = makePlacesIndex(store);

  const orManifestError = orInternal("maps.manifest");
  const manifest: Effect.Effect<MapManifest, InternalError> = Effect.gen(function* () {
    const labels = (yield* orManifestError(store.head(LABEL_PROBE_KEY))) !== null;
    if (config.tilesUrl !== null) {
      const hash = yield* orManifestError(sha256HexString(config.tilesUrl));
      return {
        version: MAP_MANIFEST_VERSION,
        available: true,
        labels,
        tileUrlTemplate: config.tilesUrl,
        minZoom: 0,
        maxZoom: MAP_MAX_TILE_ZOOM,
        bounds: null,
        tilesetId: `url-${Str.slice(0, URL_TILESET_ID_LENGTH)(hash)}`,
      };
    }
    const object = yield* orManifestError(store.head(config.archiveKey));
    if (object === null) {
      return absentManifest(labels);
    }
    const summary = yield* orManifestError(archive.summary(object.etag));
    return summary === null
      ? absentManifest(labels)
      : {
          version: MAP_MANIFEST_VERSION,
          available: true,
          labels,
          tileUrlTemplate: null,
          minZoom: summary.minZoom,
          maxZoom: summary.maxZoom,
          bounds: summary.bounds,
          tilesetId: summary.etag,
        };
  });

  return {
    manifest,
    tile: (z, x, y) =>
      config.tilesUrl !== null
        ? Effect.succeed(null)
        : archive.tile(z, x, y).pipe(
            Effect.map((stored) =>
              stored === null
                ? null
                : { bytes: stored.bytes, etag: `${stored.etag}-${z}-${x}-${y}` },
            ),
            orInternal("maps.tile"),
          ),
    glyphs: (fontstack, range) =>
      store.get(glyphKey(fontstack, range), null).pipe(orInternal("maps.glyphs")),
    places: placesIndex.search,
  };
};

/** The backend of an API without a bucket: no tiles, no labels. */
export const noMapTiles: TileBackend = {
  manifest: Effect.succeed(absentManifest(false)),
  tile: () => Effect.succeed(null),
  glyphs: () => Effect.succeed(null),
  places: () => Effect.succeed({ places: [] }),
};

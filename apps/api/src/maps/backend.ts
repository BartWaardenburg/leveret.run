/**
 * The tile backend of the API: the map manifest, the tiles of the PMTiles
 * archive and the glyph ranges of the labels, all from the `MapTiles` bucket.
 */
import { InternalError } from "@leveret/contract/Errors";
import { MAP_MANIFEST_VERSION, type MapManifest } from "@leveret/contract/Maps";
import { MAP_FONTS, MAP_MAX_TILE_ZOOM } from "@leveret/tokens/mapStyle";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { sha256HexString } from "../auth/crypto.ts";
import type { TileBackend, TileBytes } from "../http/tileRoutes.ts";
import type { MapTilesConfig } from "./config.ts";
import { makeTileArchive, TileArchiveError } from "./TileArchive.ts";

/**
 * The read access to the `MapTiles` bucket that the backend needs. `get`
 * reads a whole object, or `length` bytes at `offset` of it.
 */
export interface MapTilesStore {
  readonly head: (key: string) => Effect.Effect<{ readonly etag: string } | null, InternalError>;
  readonly get: (
    key: string,
    range: { readonly offset: number; readonly length: number } | null,
  ) => Effect.Effect<TileBytes | null, InternalError>;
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

const internal = (error: { readonly message: string }): InternalError =>
  new InternalError({ message: error.message });

/**
 * The backend for one request. With `MAP_TILES_URL`, the manifest points
 * the clients to that host, and this API serves no tile.
 */
export const makeTileBackend = (store: MapTilesStore, config: MapTilesConfig): TileBackend => {
  const archiveError = (error: InternalError): TileArchiveError =>
    new TileArchiveError({ message: error.message });
  const archive = makeTileArchive(
    {
      readRange: (offset, length) =>
        Effect.mapError(store.get(config.archiveKey, { offset, length }), archiveError),
      readEtag: Effect.suspend(() => store.head(config.archiveKey)).pipe(
        Effect.map((object) => (object === null ? null : object.etag)),
        Effect.mapError(archiveError),
      ),
    },
    config.archiveKey,
  );

  const manifest: Effect.Effect<MapManifest, InternalError> = Effect.gen(function* () {
    const labels = (yield* store.head(LABEL_PROBE_KEY)) !== null;
    if (config.tilesUrl !== null) {
      const hash = yield* Effect.mapError(sha256HexString(config.tilesUrl), internal);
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
    const object = yield* store.head(config.archiveKey);
    if (object === null) {
      return absentManifest(labels);
    }
    const summary = yield* Effect.mapError(archive.summary(object.etag), internal);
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
        : Effect.map(Effect.mapError(archive.tile(z, x, y), internal), (stored) =>
            stored === null ? null : { bytes: stored.bytes, etag: `${stored.etag}-${z}-${x}-${y}` },
          ),
    glyphs: (fontstack, range) => store.get(glyphKey(fontstack, range), null),
  };
};

/** The backend of an API without a bucket: no tiles, no labels. */
export const noMapTiles: TileBackend = {
  manifest: Effect.succeed(absentManifest(false)),
  tile: () => Effect.succeed(null),
  glyphs: () => Effect.succeed(null),
};

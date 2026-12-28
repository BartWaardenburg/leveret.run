/**
 * Service that reads z14 tiles from `TileArchive` and builds an `LRP1` watch
 * route pack for a watch polyline.
 */
import type { InternalError } from "@leveret/contract/Errors";
import {
  ROUTE_PACK_BUFFERS_M,
  ROUTE_PACK_TILE_ZOOM,
  ROUTE_PACK_VERSION,
} from "@leveret/contract/RoutePack";
import { decodePolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { sha256HexString } from "../../auth/crypto.ts";
import { describeError, orInternal } from "../../errors/internalError.ts";
import { etagMatches, quotedEtag } from "../../http/etag.ts";
import type { MapTilesStore } from "../backend.ts";
import type { MapTilesConfig } from "../config.ts";
import { makeTileArchive, TileArchiveError } from "../TileArchive.ts";
import { buildRoutePack, type RawMvtTile } from "./build.ts";
import { boundsOverlap, corridorBounds, corridorTiles } from "./corridor.ts";

/** Result of building a route pack for a request. */
type RoutePackBuildOutcome =
  | { readonly status: "ok"; readonly bytes: Uint8Array; readonly etag: string }
  | { readonly status: "not_modified"; readonly etag: string }
  | { readonly status: "empty" };

/** Route pack builder capability on `ApiBackend`. */
export interface RoutePackService {
  readonly build: (
    watchPolyline: string,
    routeHash: string,
    ifNoneMatch: string | undefined,
  ) => Effect.Effect<RoutePackBuildOutcome, InternalError>;
}

const TILE_READ_CONCURRENCY = 8;
const TILESET_HASH_LENGTH = 16;

/** Route pack service for a stack without map tiles: always returns empty (204). */
export const noRoutePack: RoutePackService = {
  build: () => Effect.succeed({ status: "empty" }),
};

/**
 * Creates a `RoutePackService` reading z14 tiles from `store`. When
 * `MAP_TILES_URL` is configured or no archive exists, it answers `empty` (204).
 */
export const makeRoutePackService = (
  store: MapTilesStore,
  config: MapTilesConfig,
): RoutePackService => {
  if (config.tilesUrl !== null) {
    return noRoutePack;
  }

  const archive = makeTileArchive(
    {
      readRange: (offset, length) => store.get(config.archiveKey, { offset, length }),
      readEtag: Effect.suspend(() => store.head(config.archiveKey)).pipe(
        Effect.map((object) => (object === null ? null : object.etag)),
      ),
    },
    config.archiveKey,
  );

  const orPackError = orInternal("maps.routePack");

  const attemptBuild = (
    line: ReturnType<typeof decodePolyline>,
    routeHash: string,
    ifNoneMatch: string | undefined,
    allowRetry: boolean,
  ): Effect.Effect<RoutePackBuildOutcome, InternalError> =>
    Effect.gen(function* () {
      const object = yield* orPackError(store.head(config.archiveKey));
      if (object === null) {
        return { status: "empty" } as const;
      }

      const summary = yield* orPackError(archive.summary(object.etag));
      if (summary === null) {
        return { status: "empty" } as const;
      }

      const maxBufferM = ROUTE_PACK_BUFFERS_M[0] ?? 750;
      const routeBox = corridorBounds(line, maxBufferM);
      if (routeBox === null || !boundsOverlap(routeBox, summary.bounds)) {
        return { status: "empty" } as const;
      }

      const tilesetHash = Str.slice(
        0,
        TILESET_HASH_LENGTH,
      )(yield* orPackError(sha256HexString(summary.etag)));
      const etag = `${routeHash}-${tilesetHash}-${ROUTE_PACK_VERSION}`;
      if (etagMatches(ifNoneMatch, quotedEtag(etag))) {
        return { status: "not_modified", etag } as const;
      }

      const coords = corridorTiles(line, ROUTE_PACK_TILE_ZOOM, maxBufferM, summary.bounds);
      if (coords.length === 0) {
        return { status: "empty" } as const;
      }

      const readResults = yield* Effect.forEach(
        coords,
        (coord) =>
          orPackError(archive.tile(coord.z, coord.x, coord.y)).pipe(
            Effect.map((stored) =>
              stored === null
                ? null
                : { z: coord.z, x: coord.x, y: coord.y, bytes: stored.bytes, etag: stored.etag },
            ),
          ),
        { concurrency: TILE_READ_CONCURRENCY },
      );

      const rotated = Arr.some(readResults, (tile) => tile !== null && tile.etag !== summary.etag);
      if (rotated) {
        return allowRetry
          ? yield* attemptBuild(line, routeHash, ifNoneMatch, false)
          : ({ status: "empty" } as const);
      }

      const tiles: ReadonlyArray<RawMvtTile> = Arr.map(
        Arr.filter(readResults, (tile): tile is NonNullable<typeof tile> => tile !== null),
        ({ z, x, y, bytes }) => ({ z, x, y, bytes }),
      );
      if (tiles.length === 0) {
        return { status: "empty" } as const;
      }

      const bytes = yield* Effect.try({
        try: () => buildRoutePack({ line, tiles, routeHash, tilesetHash }),
        catch: (cause) => new TileArchiveError({ message: describeError(cause) }),
      }).pipe(orPackError);

      return bytes === null
        ? ({ status: "empty" } as const)
        : ({ status: "ok", bytes, etag } as const);
    });

  return {
    build: (watchPolyline, routeHash, ifNoneMatch) => {
      const line = decodePolyline(watchPolyline);
      return line.length < 2
        ? Effect.succeed({ status: "empty" } as const)
        : attemptBuild(line, routeHash, ifNoneMatch, true);
    },
  };
};

/**
 * The binary map routes of the API Worker, outside `LeveretApi`: one vector
 * tile per URL and the glyph ranges of the map labels
 * (docs/architecture/decisions/0007-maps-and-routes.md). Each tile has its
 * own URL, so the browser caches each tile and a phone pack is a list of
 * URLs. MapLibre reads a 204 as an empty tile, so an absent tile is a 204
 * and never a 404.
 */
import type { InternalError } from "@leveret/contract/Errors";
import type { MapManifest } from "@leveret/contract/Maps";
import { MAP_FONTS } from "@leveret/tokens/mapStyle";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

/** The bytes of a tile or a glyph range, with its etag. */
export interface TileBytes {
  readonly bytes: Uint8Array;
  readonly etag: string;
}

/** The map capabilities of the API, injected by `worker.ts` or tests. */
export interface TileBackend {
  readonly manifest: Effect.Effect<MapManifest, InternalError>;
  /** One tile, or `null` when no tile exists at the coordinate. */
  readonly tile: (
    z: number,
    x: number,
    y: number,
  ) => Effect.Effect<TileBytes | null, InternalError>;
  /** One glyph range, or `null` when the bucket does not hold it. */
  readonly glyphs: (
    fontstack: string,
    range: string,
  ) => Effect.Effect<TileBytes | null, InternalError>;
}

/** The highest zoom that the tile route accepts. A higher zoom is a bad request. */
const MAX_REQUEST_ZOOM = 24;

const TILE_CACHE = "public, max-age=86400, stale-while-revalidate=604800";
const EMPTY_TILE_CACHE = "public, max-age=3600";
const GLYPH_CACHE = "public, max-age=604800";

/** The tile path after `/tiles/`: three integers and the `.mvt` suffix. */
const TILE_PATH = /^(\d{1,2})\/(\d{1,8})\/(\d{1,8})\.mvt$/u;
const GLYPH_FILE = /^(\d+-\d+)\.pbf$/u;

const FONT_STACKS: ReadonlyArray<string> = Rec.values(MAP_FONTS);

/** A tile coordinate, or `null` when a part is not an integer in range. */
const tileCoordinate = (
  params: Readonly<Record<string, string | undefined>>,
): { readonly z: number; readonly x: number; readonly y: number } | null => {
  const match = TILE_PATH.exec(`${params["z"]}/${params["x"]}/${params["file"]}`);
  if (match === null) {
    return null;
  }
  const z = Number(match[1]);
  const x = Number(match[2]);
  const y = Number(match[3]);
  const size = 2 ** z;
  return z <= MAX_REQUEST_ZOOM && x < size && y < size ? { z, x, y } : null;
};

const badRequest = (): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text("Bad map request.", { status: 400 });

const failed = (error: InternalError): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.as(
    Effect.logError("Map route failed", error.message),
    HttpServerResponse.empty({ status: 500 }),
  );

/**
 * The tiles and glyphs are public, and a map on another origin can load them
 * (a local web app with `MAP_TILES_URL`, see `tooling/maps/README.md`).
 */
const ALLOW_ANY_ORIGIN = { "access-control-allow-origin": "*" } as const;

/** A quoted entity tag. */
const quoted = (etag: string): string => `"${etag}"`;

/** One entity tag of an `if-none-match` list. The quotes of a tag can hold a comma. */
const ENTITY_TAG = /(?:W\/)?"[^"]*"/gu;

/** An entity tag without the weak prefix `W/`. */
const opaqueTag = (tag: string): string => (Str.startsWith("W/")(tag) ? Str.slice(2)(tag) : tag);

/**
 * Tells if `if-none-match` matches the entity tag of stored bytes. The match
 * is the weak comparison of RFC 9110 section 13.1.2, so `W/"x"` matches
 * `"x"`, and `*` matches all stored bytes.
 */
const notModified = (request: HttpServerRequest.HttpServerRequest, etag: string): boolean => {
  const header = request.headers["if-none-match"];
  if (header === undefined) {
    return false;
  }
  return (
    Str.trim(header) === "*" ||
    Arr.some(
      Arr.fromIterable(Str.matchAll(ENTITY_TAG)(header)),
      ([tag]) => opaqueTag(tag) === opaqueTag(etag),
    )
  );
};

/** The answer for stored bytes: 304 when the client holds them, else 200. */
const bytesResponse = (
  request: HttpServerRequest.HttpServerRequest,
  stored: TileBytes,
  contentType: string,
  cacheControl: string,
): HttpServerResponse.HttpServerResponse => {
  const etag = quoted(stored.etag);
  const headers = { ...ALLOW_ANY_ORIGIN, etag, "cache-control": cacheControl };
  return notModified(request, etag)
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.uint8Array(stored.bytes, { status: 200, headers, contentType });
};

/** The tile and glyph routes for one backend. */
export const tileRoutes = (
  backend: TileBackend,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/tiles/fonts/:fontstack/:file",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        const fontstack = params["fontstack"];
        const range = GLYPH_FILE.exec(params["file"] ?? "")?.[1];
        if (fontstack === undefined || !FONT_STACKS.includes(fontstack) || range === undefined) {
          return badRequest();
        }
        const stored = yield* backend.glyphs(fontstack, range);
        return stored === null
          ? HttpServerResponse.empty({ status: 404, headers: ALLOW_ANY_ORIGIN })
          : bytesResponse(request, stored, "application/x-protobuf", GLYPH_CACHE);
      }).pipe(Effect.catchTag("@leveret/contract/InternalError", failed)),
    ),
    HttpRouter.add(
      "GET",
      "/tiles/:z/:x/:file",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.params;
        const coordinate = tileCoordinate(params);
        if (coordinate === null) {
          return badRequest();
        }
        const stored = yield* backend.tile(coordinate.z, coordinate.x, coordinate.y);
        return stored === null
          ? HttpServerResponse.empty({
              status: 204,
              headers: { ...ALLOW_ANY_ORIGIN, "cache-control": EMPTY_TILE_CACHE },
            })
          : bytesResponse(request, stored, "application/x-protobuf", TILE_CACHE);
      }).pipe(Effect.catchTag("@leveret/contract/InternalError", failed)),
    ),
  );

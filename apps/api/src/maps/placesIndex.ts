/**
 * In-isolate place search index backed by `places.json` in the `MapTiles` R2
 * bucket (docs/architecture/decisions/0007-maps-and-routes.md). Keeps the
 * parsed list in memory and reloads it when the R2 object `etag` changes.
 */
import { BadRequestError, type InternalError } from "@leveret/contract/Errors";
import {
  MAP_PLACES_MAX_LIMIT,
  MAP_PLACES_MIN_LIMIT,
  type MapPlace,
  MapPlacesResponse,
} from "@leveret/contract/Maps";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { describeError, orInternal } from "../errors/internalError.ts";
import type { MapTilesStore } from "./backend.ts";
import { TileArchiveError } from "./TileArchive.ts";

/** R2 object key of the place search index in `MapTiles`. */
export const PLACES_INDEX_KEY = "places.json";

/** Geographic bias coordinate parsed from the `near` query parameter. */
interface PlaceNear {
  readonly lon: number;
  readonly lat: number;
}

/** Input query for searching the place index. */
export interface PlaceSearchQuery {
  readonly q: string;
  readonly near: PlaceNear | null;
  readonly limit: number;
}

/** Search service over `places.json` in `MapTiles`. */
interface PlacesIndex {
  readonly search: (query: PlaceSearchQuery) => Effect.Effect<MapPlacesResponse, InternalError>;
}

interface PreparedPlace {
  readonly place: MapPlace;
  readonly foldedName: string;
}

interface CachedPlaces {
  readonly etag: string;
  readonly entries: ReadonlyArray<PreparedPlace>;
}

interface InFlightLoad {
  readonly etag: string;
  readonly deferred: Deferred.Deferred<ReadonlyArray<PreparedPlace>, InternalError>;
}

const decodePlacesJson = Schema.decodeUnknownEffect(Schema.fromJsonString(MapPlacesResponse));

const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Folds case, strips combining diacritics and apostrophe variants, and
 * normalizes hyphens and whitespace to single spaces.
 */
const foldPlaceText = (value: string): string =>
  Str.trim(
    Str.replace(
      /[-\s]+/gu,
      " ",
    )(
      Str.replace(
        /['’‘`]/gu,
        "",
      )(Str.toLowerCase(Str.replace(/[\u0300-\u036f]/gu, "")(Str.normalize("NFD")(value)))),
    ),
  );

/** Parses `<lon>,<lat>` and checks globe coordinate bounds. */
export const parsePlaceNear = (raw: string): Effect.Effect<PlaceNear, BadRequestError> => {
  const parts = Str.split(",")(raw);
  const lon = Number(parts[0]);
  const lat = Number(parts[1]);
  if (
    parts.length !== 2 ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return Effect.fail(new BadRequestError({ message: "near must be <lon>,<lat> in range." }));
  }
  return Effect.succeed({ lon, lat });
};

const distanceKm = (lonA: number, latA: number, lonB: number, latB: number): number => {
  const dLat = (latB - latA) * DEG_TO_RAD;
  const dLon = (lonB - lonA) * DEG_TO_RAD;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a =
    sinLat * sinLat + Math.cos(latA * DEG_TO_RAD) * Math.cos(latB * DEG_TO_RAD) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
};

const searchEntries = (
  entries: ReadonlyArray<PreparedPlace>,
  query: PlaceSearchQuery,
): MapPlacesResponse => {
  const needle = foldPlaceText(Str.trim(query.q));
  const limit = Math.max(MAP_PLACES_MIN_LIMIT, Math.min(MAP_PLACES_MAX_LIMIT, query.limit));
  if (needle === "") {
    return { places: [] };
  }

  const matched: Array<{
    readonly place: MapPlace;
    readonly prefix: number;
    readonly distKm: number;
  }> = [];

  for (const entry of entries) {
    const isPrefix = Str.startsWith(needle)(entry.foldedName);
    if (!isPrefix && !Str.includes(needle)(entry.foldedName)) {
      continue;
    }
    matched.push({
      place: entry.place,
      prefix: isPrefix ? 0 : 1,
      distKm:
        query.near === null
          ? 0
          : distanceKm(entry.place.lon, entry.place.lat, query.near.lon, query.near.lat),
    });
  }

  matched.sort(
    (a, b) =>
      a.prefix - b.prefix ||
      a.place.rank - b.place.rank ||
      a.distKm - b.distKm ||
      Str.localeCompare(b.place.name)(a.place.name),
  );

  return {
    places: Arr.map(Arr.take(matched, limit), (item) => item.place),
  };
};

/**
 * Creates a place search index backed by `places.json` in `store`.
 * Returns an empty list when `places.json` is absent.
 */
export const makePlacesIndex = (store: MapTilesStore): PlacesIndex => {
  let cached: CachedPlaces | null = null;
  let inFlight: InFlightLoad | null = null;
  const orPlacesError = orInternal("maps.places");

  const fetchAndDecode = Effect.gen(function* () {
    const stored = yield* orPlacesError(store.get(PLACES_INDEX_KEY, null));
    if (stored === null) {
      cached = null;
      return [];
    }
    const text = new TextDecoder().decode(stored.bytes);
    const parsed = yield* decodePlacesJson(text).pipe(
      Effect.mapError((cause) => new TileArchiveError({ message: describeError(cause) })),
      orPlacesError,
    );
    const entries = Arr.map(parsed.places, (place) => ({
      place,
      foldedName: foldPlaceText(place.name),
    }));
    cached = { etag: stored.etag, entries };
    return entries;
  });

  const loadEntries: Effect.Effect<ReadonlyArray<PreparedPlace>, InternalError> = Effect.gen(
    function* () {
      const head = yield* orPlacesError(store.head(PLACES_INDEX_KEY));
      if (head === null) {
        cached = null;
        return [];
      }
      if (cached !== null && cached.etag === head.etag) {
        return cached.entries;
      }
      if (inFlight !== null && inFlight.etag === head.etag) {
        return yield* Deferred.await(inFlight.deferred);
      }
      const deferred = yield* Deferred.make<ReadonlyArray<PreparedPlace>, InternalError>();
      const current: InFlightLoad = { etag: head.etag, deferred };
      inFlight = current;
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(restore(fetchAndDecode));
          if (inFlight === current) {
            inFlight = null;
          }
          yield* Deferred.done(deferred, exit);
          return yield* exit;
        }),
      );
    },
  );

  return {
    search: (query) => Effect.map(loadEntries, (entries) => searchEntries(entries, query)),
  };
};

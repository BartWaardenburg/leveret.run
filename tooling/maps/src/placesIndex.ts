/**
 * Builds the Leveret place search index (`places.json`) from a local PMTiles v3
 * archive. Reads `places`, named green `pois`, and named point `water` features,
 * excludes roads, deduplicates nearby matches, assigns `region` and `rank`, and
 * enforces the 5 MB file-size guard.
 */
import { VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { PbfReader } from "pbf";
import { PMTiles, type Source } from "pmtiles";

/** Maximum byte size of `places.json` before dropping non-place features. */
export const MAX_PLACES_INDEX_BYTES = 5 * 1024 * 1024;

/** Maximum tile zoom scanned when extracting place features. */
const MAX_SCAN_ZOOM = 14;

/** One place kind emitted in `places.json`. */
type IndexedPlaceKind =
  | "city"
  | "town"
  | "village"
  | "neighbourhood"
  | "park"
  | "forest"
  | "heath"
  | "water";

/** One place entry in `places.json`. */
interface IndexedPlace {
  readonly name: string;
  readonly kind: IndexedPlaceKind;
  readonly region: string;
  readonly lon: number;
  readonly lat: number;
  readonly rank: number;
}

/** Output of building a places index from a PMTiles archive. */
interface BuiltPlacesIndex {
  readonly places: ReadonlyArray<IndexedPlace>;
  readonly json: string;
  readonly byteLength: number;
  readonly fellBackToPlacesLayer: boolean;
}

/** Error raised when reading or decoding a PMTiles archive fails. */
export class PlacesBuildError extends Schema.TaggedError<PlacesBuildError>()(
  "@leveret/maps/PlacesBuildError",
  { message: Schema.String },
) {}

const IndexedPlaceSchema = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals([
    "city",
    "town",
    "village",
    "neighbourhood",
    "park",
    "forest",
    "heath",
    "water",
  ]),
  region: Schema.String,
  lon: Schema.Finite,
  lat: Schema.Finite,
  rank: Schema.Int,
});

const PlacesFileSchema = Schema.Struct({
  places: Schema.Array(IndexedPlaceSchema),
});

const encodePlacesFile = Schema.encodeEffect(Schema.fromJsonString(PlacesFileSchema));

interface RawCandidate {
  readonly name: string;
  readonly foldedName: string;
  readonly kind: IndexedPlaceKind;
  readonly fromPlacesLayer: boolean;
  readonly lon: number;
  readonly lat: number;
  readonly rank: number;
}

const EARTH_RADIUS_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

const foldText = (value: string): string =>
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

const roundCoord = (value: number): number => Math.round(value * 100_000) / 100_000;

const clampLat = (lat: number): number => Math.max(-85.05112878, Math.min(85.05112878, lat));

const lonToTileX = (lon: number, z: number): number => Math.floor(((lon + 180) / 360) * 2 ** z);

const latToTileY = (lat: number, z: number): number => {
  const rad = clampLat(lat) * DEG_TO_RAD;
  const n = 2 ** z;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
};

const tilePixelToLonLat = (
  z: number,
  tileX: number,
  tileY: number,
  px: number,
  py: number,
  extent: number,
): { readonly lon: number; readonly lat: number } => {
  const n = 2 ** z;
  const lon = ((tileX + px / extent) / n) * 360 - 180;
  const mercY = Math.PI * (1 - (2 * (tileY + py / extent)) / n);
  const lat = (Math.atan(Math.sinh(mercY)) * 180) / Math.PI;
  return { lon: roundCoord(lon), lat: roundCoord(lat) };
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

const stringProp = (
  props: Readonly<Record<string, number | string | boolean>>,
  key: string,
): string | null => {
  const value = props[key];
  return typeof value === "string" ? value : null;
};

const numberProp = (
  props: Readonly<Record<string, number | string | boolean>>,
  key: string,
): number | null => {
  const value = props[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const BASE_RANK: Readonly<Record<IndexedPlaceKind, number>> = {
  city: 0,
  town: 100,
  village: 200,
  neighbourhood: 300,
  park: 400,
  forest: 420,
  heath: 440,
  water: 460,
};

const isSettlementKind = (kind: IndexedPlaceKind): boolean =>
  kind === "city" || kind === "town" || kind === "village" || kind === "neighbourhood";

const tieBreakerOffset = (props: Readonly<Record<string, number | string | boolean>>): number => {
  const population = numberProp(props, "population");
  if (population !== null && population > 0) {
    return Math.max(0, Math.min(4, 7 - Math.floor(Math.log10(population))));
  }
  const sortRank = numberProp(props, "sort_rank");
  if (sortRank !== null && sortRank >= 0) {
    return Math.max(0, Math.min(4, 4 - Math.floor(sortRank / 100)));
  }
  return 4;
};

const computeRank = (
  kind: IndexedPlaceKind,
  props: Readonly<Record<string, number | string | boolean>>,
): number => {
  const minZoom = numberProp(props, "min_zoom");
  const zoomScore = minZoom === null ? 10 : Math.max(0, Math.min(15, Math.round(minZoom)));
  const tie = tieBreakerOffset(props);
  if (isSettlementKind(kind)) {
    return BASE_RANK[kind] + zoomScore * 5 + tie;
  }
  return BASE_RANK[kind] + Math.min(19, zoomScore + Math.min(4, tie));
};

const classifyPlaceLayer = (
  props: Readonly<Record<string, number | string | boolean>>,
): IndexedPlaceKind | null => {
  const kind = stringProp(props, "kind");
  const detail = stringProp(props, "kind_detail");
  if (kind === "locality") {
    if (detail === "city") return "city";
    if (detail === "town") return "town";
    if (detail === "village" || detail === "hamlet") return "village";
    return null;
  }
  if (kind === "macrohood" || kind === "neighbourhood") {
    return "neighbourhood";
  }
  if (kind === "city") return "city";
  if (kind === "town") return "town";
  if (kind === "village" || kind === "hamlet") return "village";
  return null;
};

const PARK_POI_KINDS: ReadonlySet<string> = new Set([
  "park",
  "garden",
  "nature_reserve",
  "national_park",
]);
const HEATH_POI_KINDS: ReadonlySet<string> = new Set(["heath", "scrub"]);

const classifyPoiLayer = (
  props: Readonly<Record<string, number | string | boolean>>,
): IndexedPlaceKind | null => {
  const kind = stringProp(props, "kind");
  if (kind === null) {
    return null;
  }
  if (kind === "forest") {
    return "forest";
  }
  if (PARK_POI_KINDS.has(kind)) {
    return "park";
  }
  if (HEATH_POI_KINDS.has(kind)) {
    return "heath";
  }
  return null;
};

const extractPoint = (
  feature: VectorTileFeature,
  z: number,
  tileX: number,
  tileY: number,
): { readonly lon: number; readonly lat: number } | null => {
  if (feature.type !== 1) {
    return null;
  }
  const geometry = feature.loadGeometry();
  const pt = geometry[0]?.[0];
  if (pt === undefined) {
    return null;
  }
  if (pt.x < 0 || pt.x > feature.extent || pt.y < 0 || pt.y > feature.extent) {
    return null;
  }
  return tilePixelToLonLat(z, tileX, tileY, pt.x, pt.y, feature.extent);
};

const extractTileCandidates = (
  tileBytes: Uint8Array,
  z: number,
  tileX: number,
  tileY: number,
): ReadonlyArray<RawCandidate> => {
  const tile = new VectorTile(new PbfReader(tileBytes));
  const out: Array<RawCandidate> = [];

  const visitLayer = (
    layerName: "places" | "pois" | "water",
    classify: (
      props: Readonly<Record<string, number | string | boolean>>,
    ) => IndexedPlaceKind | null,
  ): void => {
    const layer = tile.layers[layerName];
    if (layer === undefined) {
      return;
    }
    for (let i = 0; i < layer.length; i += 1) {
      const feature = layer.feature(i);
      const rawName = stringProp(feature.properties, "name");
      if (rawName === null) {
        continue;
      }
      const name = Str.trim(rawName);
      if (name === "") {
        continue;
      }
      const kind = classify(feature.properties);
      if (kind === null) {
        continue;
      }
      const coord = extractPoint(feature, z, tileX, tileY);
      if (coord === null) {
        continue;
      }
      out.push({
        name,
        foldedName: foldText(name),
        kind,
        fromPlacesLayer: layerName === "places",
        lon: coord.lon,
        lat: coord.lat,
        rank: computeRank(kind, feature.properties),
      });
    }
  };

  visitLayer("places", classifyPlaceLayer);
  visitLayer("pois", classifyPoiLayer);
  visitLayer("water", () => "water");
  return out;
};

const dedupeRadiusKm = (kind: IndexedPlaceKind): number =>
  kind === "city" || kind === "town" || kind === "village" ? 5 : 2;

const dedupeGroupOf = (kind: IndexedPlaceKind): string =>
  isSettlementKind(kind) ? kind : "natural";

const deduplicateCandidates = (
  candidates: ReadonlyArray<RawCandidate>,
): ReadonlyArray<RawCandidate> => {
  const groups = new Map<string, Array<RawCandidate>>();
  for (const candidate of candidates) {
    const key = `${candidate.foldedName}\u0000${dedupeGroupOf(candidate.kind)}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, [candidate]);
      continue;
    }
    const radius = dedupeRadiusKm(candidate.kind);
    const matchIndex = Arr.findFirstIndex(
      existing,
      (item) => distanceKm(item.lon, item.lat, candidate.lon, candidate.lat) <= radius,
    );
    if (Option.isNone(matchIndex)) {
      existing.push(candidate);
    } else {
      const current = existing[matchIndex.value];
      if (current !== undefined && candidate.rank < current.rank) {
        existing[matchIndex.value] = candidate;
      }
    }
  }
  return Arr.flatten(Arr.fromIterable(groups.values()));
};

const parentKindTiersFor = (
  kind: IndexedPlaceKind,
): ReadonlyArray<ReadonlyArray<IndexedPlaceKind>> => {
  switch (kind) {
    case "city":
      return [];
    case "town":
      return [["city"]];
    case "village":
      return [["city", "town"]];
    case "neighbourhood":
    case "park":
    case "forest":
    case "heath":
    case "water":
      return [["city", "town"], ["village"]];
  }
};

const maxRegionDistanceKm = (kind: IndexedPlaceKind): number => {
  switch (kind) {
    case "city":
      return 0;
    case "town":
      return 40;
    case "village":
      return 25;
    case "neighbourhood":
      return 15;
    case "park":
    case "forest":
    case "heath":
    case "water":
      return 20;
  }
};

const findRegion = (item: RawCandidate, anchors: ReadonlyArray<RawCandidate>): string => {
  const tiers = parentKindTiersFor(item.kind);
  if (tiers.length === 0) {
    return "";
  }
  const maxDist = maxRegionDistanceKm(item.kind);
  for (const tier of tiers) {
    let bestName = "";
    let bestDist = maxDist;
    for (const anchor of anchors) {
      if (!tier.includes(anchor.kind) || anchor.foldedName === item.foldedName) {
        continue;
      }
      const dist = distanceKm(item.lon, item.lat, anchor.lon, anchor.lat);
      if (dist <= bestDist) {
        bestDist = dist;
        bestName = anchor.name;
      }
    }
    if (bestName !== "") {
      return bestName;
    }
  }
  return "";
};

const finalizePlaces = (candidates: ReadonlyArray<RawCandidate>): ReadonlyArray<IndexedPlace> => {
  const anchors = Arr.filter(
    candidates,
    (candidate) =>
      candidate.kind === "city" || candidate.kind === "town" || candidate.kind === "village",
  );
  const resolved = Arr.map(candidates, (candidate): IndexedPlace => ({
    name: candidate.name,
    kind: candidate.kind,
    region: findRegion(candidate, anchors),
    lon: candidate.lon,
    lat: candidate.lat,
    rank: candidate.rank,
  }));
  return [...resolved].sort(
    (a, b) =>
      a.rank - b.rank || Str.localeCompare(b.name)(a.name) || a.lon - b.lon || a.lat - b.lat,
  );
};

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength;

/**
 * Extracts and builds the places index from any PMTiles v3 `Source`.
 * When the serialized JSON exceeds `maxBytes`, falls back to the `places` layer only.
 */
export const buildPlacesIndexFromSource = (
  source: Source,
  options?: { readonly maxBytes?: number },
): Effect.Effect<BuiltPlacesIndex, PlacesBuildError> =>
  Effect.gen(function* () {
    const maxBytes = options?.maxBytes ?? MAX_PLACES_INDEX_BYTES;
    const archive = new PMTiles(source);
    const header = yield* Effect.tryPromise({
      try: () => archive.getHeader(),
      catch: (cause) => new PlacesBuildError({ message: String(cause) }),
    });

    const scanZoom = Math.min(header.maxZoom, MAX_SCAN_ZOOM);
    const maxTile = 2 ** scanZoom - 1;
    const minX = Math.max(0, Math.min(maxTile, lonToTileX(header.minLon, scanZoom)));
    const maxX = Math.max(0, Math.min(maxTile, lonToTileX(header.maxLon, scanZoom)));
    const minY = Math.max(0, Math.min(maxTile, latToTileY(header.maxLat, scanZoom)));
    const maxY = Math.max(0, Math.min(maxTile, latToTileY(header.minLat, scanZoom)));

    const raw: Array<RawCandidate> = [];
    for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        const tile = yield* Effect.tryPromise({
          try: () => archive.getZxy(scanZoom, x, y),
          catch: (cause) => new PlacesBuildError({ message: String(cause) }),
        });
        if (tile === undefined) {
          continue;
        }
        const decoded = yield* Effect.try({
          try: () => extractTileCandidates(new Uint8Array(tile.data), scanZoom, x, y),
          catch: (cause) => new PlacesBuildError({ message: String(cause) }),
        });
        for (const item of decoded) {
          raw.push(item);
        }
      }
    }

    const deduped = deduplicateCandidates(raw);
    const fullPlaces = finalizePlaces(deduped);
    const fullJson = yield* encodePlacesFile({ places: fullPlaces }).pipe(
      Effect.mapError((cause) => new PlacesBuildError({ message: String(cause) })),
    );
    const fullBytes = utf8ByteLength(fullJson);
    if (fullBytes <= maxBytes) {
      return {
        places: fullPlaces,
        json: fullJson,
        byteLength: fullBytes,
        fellBackToPlacesLayer: false,
      };
    }

    const placesOnly = finalizePlaces(Arr.filter(deduped, (item) => item.fromPlacesLayer));
    const fallbackJson = yield* encodePlacesFile({ places: placesOnly }).pipe(
      Effect.mapError((cause) => new PlacesBuildError({ message: String(cause) })),
    );
    const fallbackBytes = utf8ByteLength(fallbackJson);
    if (fallbackBytes > maxBytes) {
      return yield* new PlacesBuildError({
        message: `Places-only index (${fallbackBytes} bytes) exceeds maximum size (${maxBytes} bytes).`,
      });
    }
    return {
      places: placesOnly,
      json: fallbackJson,
      byteLength: fallbackBytes,
      fellBackToPlacesLayer: true,
    };
  });

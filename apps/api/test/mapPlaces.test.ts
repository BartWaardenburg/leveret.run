import { type MapPlace, MapPlacesResponse } from "@leveret/contract/Maps";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { makeApiRoutes } from "../src/http/routes.ts";
import { makeTileBackend, type MapTilesStore } from "../src/maps/backend.ts";
import { PLACES_INDEX_KEY } from "../src/maps/placesIndex.ts";
import { makeSqliteBackend, openMemoryStore } from "./support/userStore.ts";

interface StoredObject {
  readonly bytes: Uint8Array;
  readonly etag: string;
}

const encodePlaces = Schema.encodeEffect(Schema.fromJsonString(MapPlacesResponse));
const decodePlaces = Schema.decodeUnknownEffect(MapPlacesResponse);

const jsonBytes = (places: ReadonlyArray<MapPlace>) =>
  Effect.map(encodePlaces({ places }), (text) => new TextEncoder().encode(text));

const SAMPLE_PLACES: ReadonlyArray<MapPlace> = [
  { name: "Utrecht", kind: "city", region: "", lon: 5.1214, lat: 52.0907, rank: 5 },
  { name: "'s-Hertogenbosch", kind: "city", region: "", lon: 5.3037, lat: 51.6978, rank: 6 },
  { name: "Épinal", kind: "town", region: "", lon: 6.4494, lat: 48.1744, rank: 14 },
  { name: "Ede", kind: "town", region: "Arnhem", lon: 5.6654, lat: 52.0402, rank: 15 },
  {
    name: "Oud-Utrecht",
    kind: "neighbourhood",
    region: "Utrecht",
    lon: 5.13,
    lat: 52.095,
    rank: 35,
  },
  { name: "Berg", kind: "village", region: "Utrecht", lon: 5.15, lat: 52.1, rank: 25 },
  { name: "Berg", kind: "village", region: "Arnhem", lon: 5.9, lat: 52.0, rank: 25 },
  { name: "Bergen", kind: "town", region: "Alkmaar", lon: 4.705, lat: 52.67, rank: 16 },
  { name: "Bergpark", kind: "park", region: "Utrecht", lon: 5.14, lat: 52.11, rank: 44 },
  { name: "Bergbos", kind: "forest", region: "Utrecht", lon: 5.16, lat: 52.12, rank: 44 },
  { name: "Bergheide", kind: "heath", region: "Utrecht", lon: 5.17, lat: 52.13, rank: 44 },
  { name: "Bergmeer", kind: "water", region: "Utrecht", lon: 5.18, lat: 52.14, rank: 49 },
  { name: "Bergdorp", kind: "village", region: "Utrecht", lon: 5.19, lat: 52.15, rank: 26 },
  { name: "Bergwijk", kind: "neighbourhood", region: "Utrecht", lon: 5.2, lat: 52.16, rank: 36 },
  { name: "Zuidberg", kind: "village", region: "Utrecht", lon: 5.21, lat: 52.17, rank: 22 },
];

const makeTrackedStore = (objects: Map<string, StoredObject>) => {
  let getCount = 0;
  const store: MapTilesStore = {
    head: (key) => {
      const item = objects.get(key);
      return Effect.succeed(item === undefined ? null : { etag: item.etag });
    },
    get: (key, range) => {
      getCount += 1;
      const item = objects.get(key);
      if (item === undefined) {
        return Effect.succeed(null);
      }
      return Effect.succeed(
        range === null
          ? item
          : { bytes: item.bytes.slice(range.offset, range.offset + range.length), etag: item.etag },
      );
    },
  };
  return { store, getCount: () => getCount };
};

const openPlacesApp = (objects: Map<string, StoredObject>) =>
  Effect.gen(function* () {
    const userStore = yield* openMemoryStore;
    const tracked = makeTrackedStore(objects);
    const backend = {
      ...makeSqliteBackend(userStore),
      tiles: makeTileBackend(tracked.store, { archiveKey: "leveret.pmtiles", tilesUrl: null }),
    };
    const app = HttpRouter.toWebHandler(
      makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
    const get = (query: string): Effect.Effect<Response> =>
      Effect.promise(() => app.handler(new Request(`http://localhost/map/places${query}`)));
    return { get, getCount: tracked.getCount };
  });

describe("GET /map/places", () => {
  it.effect(
    "returns matching places publicly with cache-control and folds case and diacritics",
    () =>
      Effect.gen(function* () {
        const objects = new Map<string, StoredObject>([
          [PLACES_INDEX_KEY, { bytes: yield* jsonBytes(SAMPLE_PLACES), etag: "places-v1" }],
        ]);
        const { get } = yield* openPlacesApp(objects);

        const utrecht = yield* get("?q=utrecht");
        expect(utrecht.status).toBe(200);
        expect(utrecht.headers.get("cache-control")).toBe("public, max-age=300");
        const utrechtBody = yield* decodePlaces(yield* Effect.promise(() => utrecht.json()));
        expect(Arr.map(utrechtBody.places, (p) => p.name)).toEqual(["Utrecht", "Oud-Utrecht"]);

        const denBosch = yield* get("?q=hertogen");
        const denBoschBody = yield* decodePlaces(yield* Effect.promise(() => denBosch.json()));
        expect(Arr.map(denBoschBody.places, (p) => p.name)).toEqual(["'s-Hertogenbosch"]);

        const epinal = yield* get("?q=ep");
        const epinalBody = yield* decodePlaces(yield* Effect.promise(() => epinal.json()));
        expect(Arr.map(epinalBody.places, (p) => p.name)).toEqual(["Épinal"]);

        const accentedQuery = yield* get(`?q=${encodeURIComponent("Ép")}`);
        const accentedBody = yield* decodePlaces(yield* Effect.promise(() => accentedQuery.json()));
        expect(Arr.map(accentedBody.places, (p) => p.name)).toEqual(["Épinal"]);
      }),
  );

  it.effect(
    "orders prefix before substring, then rank, then distance to near, and respects limit",
    () =>
      Effect.gen(function* () {
        const objects = new Map<string, StoredObject>([
          [PLACES_INDEX_KEY, { bytes: yield* jsonBytes(SAMPLE_PLACES), etag: "places-v1" }],
        ]);
        const { get } = yield* openPlacesApp(objects);

        // Default limit is 6; prefix matches come before substring "Zuidberg" despite Zuidberg's lower rank.
        const nearArnhem = yield* get("?q=berg&near=5.9,52.0");
        const nearArnhemBody = yield* decodePlaces(yield* Effect.promise(() => nearArnhem.json()));
        expect(nearArnhemBody.places.length).toBe(6);
        expect(Arr.map(nearArnhemBody.places, (p) => `${p.name}:${p.region}`)).toEqual([
          "Bergen:Alkmaar",
          "Berg:Arnhem",
          "Berg:Utrecht",
          "Bergdorp:Utrecht",
          "Bergwijk:Utrecht",
          "Bergheide:Utrecht",
        ]);

        // Near Utrecht flips the two equal-rank "Berg" villages.
        const nearUtrecht = yield* get("?q=berg&near=5.14,52.1&limit=3");
        const nearUtrechtBody = yield* decodePlaces(
          yield* Effect.promise(() => nearUtrecht.json()),
        );
        expect(Arr.map(nearUtrechtBody.places, (p) => `${p.name}:${p.region}`)).toEqual([
          "Bergen:Alkmaar",
          "Berg:Utrecht",
          "Berg:Arnhem",
        ]);

        // Limit 8 includes substring match only after all prefix matches.
        const maxLimit = yield* get("?q=berg&limit=8");
        const maxLimitBody = yield* decodePlaces(yield* Effect.promise(() => maxLimit.json()));
        expect(maxLimitBody.places.length).toBe(8);
        expect(Arr.every(maxLimitBody.places, (p) => Str.startsWith("Berg")(p.name))).toBe(true);
      }),
  );

  it.effect("validates q length, near format and bounds, and limit range with 400", () =>
    Effect.gen(function* () {
      const objects = new Map<string, StoredObject>([
        [PLACES_INDEX_KEY, { bytes: yield* jsonBytes(SAMPLE_PLACES), etag: "places-v1" }],
      ]);
      const { get } = yield* openPlacesApp(objects);

      const badQueries = [
        "",
        "?q=a",
        `?q=${encodeURIComponent(" a ")}`,
        `?q=${Str.repeat(65)("a")}`,
        "?q=berg&limit=0",
        "?q=berg&limit=9",
        "?q=berg&limit=2.5",
        "?q=berg&near=invalid",
        "?q=berg&near=181,52",
        "?q=berg&near=5,-91",
      ];
      for (const query of badQueries) {
        const response = yield* get(query);
        expect({ query, status: response.status }).toEqual({ query, status: 400 });
      }
    }),
  );

  it.effect("returns 200 with an empty list when places.json is absent", () =>
    Effect.gen(function* () {
      const { get } = yield* openPlacesApp(new Map());
      const response = yield* get("?q=utrecht");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=300");
      const body = yield* decodePlaces(yield* Effect.promise(() => response.json()));
      expect(body).toEqual({ places: [] });
    }),
  );

  it.effect("caches parsed places per etag and reloads when the R2 etag changes", () =>
    Effect.gen(function* () {
      const objects = new Map<string, StoredObject>([
        [
          PLACES_INDEX_KEY,
          {
            bytes: yield* jsonBytes([
              { name: "Utrecht", kind: "city", region: "", lon: 5.1214, lat: 52.0907, rank: 5 },
            ]),
            etag: "etag-1",
          },
        ],
      ]);
      const { get, getCount } = yield* openPlacesApp(objects);

      const readPlaces = (query: string) =>
        get(query).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.json())),
          Effect.flatMap(decodePlaces),
        );

      const first = yield* readPlaces("?q=ut");
      expect(Arr.map(first.places, (p) => p.name)).toEqual(["Utrecht"]);
      expect(getCount()).toBe(1);

      // Second request with the same etag reuses the cached index without calling R2 get again.
      const second = yield* readPlaces("?q=ut");
      expect(Arr.map(second.places, (p) => p.name)).toEqual(["Utrecht"]);
      expect(getCount()).toBe(1);

      // Rotating the object with a new etag invalidates the cache and reloads.
      objects.set(PLACES_INDEX_KEY, {
        bytes: yield* jsonBytes([
          { name: "Arnhem", kind: "city", region: "", lon: 5.9111, lat: 51.9851, rank: 6 },
        ]),
        etag: "etag-2",
      });
      const afterRotate = yield* readPlaces("?q=arn");
      expect(Arr.map(afterRotate.places, (p) => p.name)).toEqual(["Arnhem"]);
      expect(getCount()).toBe(2);

      // Deleting places.json clears the cache and returns an empty list.
      objects.delete(PLACES_INDEX_KEY);
      const afterDelete = yield* readPlaces("?q=arn");
      expect(afterDelete).toEqual({ places: [] });
    }),
  );
});

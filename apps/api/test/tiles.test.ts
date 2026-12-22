import { InternalError } from "@leveret/contract/Errors";
import { MAP_MANIFEST_VERSION } from "@leveret/contract/Maps";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import { apiRoutes } from "../src/http/routes.ts";
import { tileRoutes } from "../src/http/tileRoutes.ts";
import { makeTileBackend, type MapTilesStore } from "../src/maps/backend.ts";
import type { MapTilesConfig } from "../src/maps/config.ts";
import {
  FIXTURE_BOUNDS,
  FIXTURE_MAX_ZOOM,
  FIXTURE_TILES,
  pmtilesFixture,
} from "./support/pmtilesFixture.ts";

interface StoredObject {
  readonly bytes: Uint8Array;
  readonly etag: string;
}

/** An in-memory `MapTiles` bucket. `fail` makes every read fail. */
const memoryStore = (objects: Map<string, StoredObject>, fail = false): MapTilesStore => {
  const read = <A>(value: A): Effect.Effect<A, InternalError> =>
    fail ? Effect.fail(new InternalError({ message: "R2 is down." })) : Effect.succeed(value);
  return {
    head: (key) => {
      const object = objects.get(key);
      return read(object === undefined ? null : { etag: object.etag });
    },
    get: (key, range) => {
      const object = objects.get(key);
      if (object === undefined) {
        return read(null);
      }
      return read(
        range === null
          ? object
          : {
              bytes: object.bytes.slice(range.offset, range.offset + range.length),
              etag: object.etag,
            },
      );
    },
  };
};

const GLYPH = new Uint8Array([10, 20, 30]);

/** A fresh archive key per test: the directory cache of the isolate is keyed by it. */
let archiveCount = 0;
const nextArchiveKey = (): string => {
  archiveCount += 1;
  return `test-${archiveCount}.pmtiles`;
};

const fixtureObjects = (archiveKey: string): Map<string, StoredObject> =>
  new Map([
    [archiveKey, { bytes: pmtilesFixture(), etag: "archive-a" }],
    ["fonts/Noto Sans Regular/0-255.pbf", { bytes: GLYPH, etag: "glyph-1" }],
  ]);

const serve = (store: MapTilesStore, config: MapTilesConfig) => {
  const app = HttpRouter.toWebHandler(
    tileRoutes(makeTileBackend(store, config)).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  );
  return Effect.acquireRelease(Effect.succeed(app), () => Effect.promise(app.dispose)).pipe(
    Effect.map(
      (handler) =>
        (path: string, headers: Record<string, string> = {}): Effect.Effect<Response> =>
          Effect.promise(() =>
            handler.handler(new Request(`http://localhost${path}`, { headers })),
          ),
    ),
  );
};

const bytesOf = (response: Response): Effect.Effect<Uint8Array> =>
  Effect.promise(() => response.arrayBuffer()).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

describe("the tile route", () => {
  it.effect("answers a stored tile with its bytes, etag and cache policy", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      });
      for (const tile of FIXTURE_TILES) {
        const response = yield* get(`/tiles/${tile.z}/${tile.x}/${tile.y}.mvt`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/x-protobuf");
        expect(response.headers.get("etag")).toBe(`"archive-a-${tile.z}-${tile.x}-${tile.y}"`);
        expect(response.headers.get("cache-control")).toBe(
          "public, max-age=86400, stale-while-revalidate=604800",
        );
        expect(yield* bytesOf(response)).toEqual(tile.bytes);
      }
    }),
  );

  it.effect("answers 304 when the client holds the tile", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      });
      const response = yield* get("/tiles/1/1/1.mvt", { "if-none-match": '"archive-a-1-1-1"' });
      expect(response.status).toBe(304);
      expect(response.headers.get("etag")).toBe('"archive-a-1-1-1"');
      expect((yield* bytesOf(response)).length).toBe(0);
      const other = yield* get("/tiles/1/1/1.mvt", { "if-none-match": '"archive-b-1-1-1"' });
      expect(other.status).toBe(200);
    }),
  );

  it.effect("answers 204 for an absent tile, a zoom above the archive, and no archive", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      });
      const absent = yield* get("/tiles/1/1/0.mvt");
      expect(absent.status).toBe(204);
      expect(absent.headers.get("cache-control")).toBe("public, max-age=3600");
      expect((yield* get(`/tiles/${FIXTURE_MAX_ZOOM + 1}/0/0.mvt`)).status).toBe(204);

      const empty = yield* serve(memoryStore(new Map()), {
        archiveKey: nextArchiveKey(),
        tilesUrl: null,
      });
      expect((yield* empty("/tiles/0/0/0.mvt")).status).toBe(204);
    }),
  );

  it.effect("answers 400 for a coordinate that is not an integer in range", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      });
      for (const path of [
        "/tiles/a/0/0.mvt",
        "/tiles/1/2/0.mvt",
        "/tiles/1/0/2.mvt",
        "/tiles/0/0/0.png",
        "/tiles/0/0/-1.mvt",
        "/tiles/1.5/0/0.mvt",
        "/tiles/25/0/0.mvt",
      ]) {
        expect({ path, status: (yield* get(path)).status }).toEqual({ path, status: 400 });
      }
    }),
  );

  it.effect("reads the new archive after the object changes", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const objects = fixtureObjects(archiveKey);
      const get = yield* serve(memoryStore(objects), { archiveKey, tilesUrl: null });
      expect((yield* get("/tiles/0/0/0.mvt")).headers.get("etag")).toBe('"archive-a-0-0-0"');
      objects.set(archiveKey, { bytes: pmtilesFixture(), etag: "archive-b" });
      const next = yield* get("/tiles/0/0/0.mvt");
      expect(next.status).toBe(200);
      expect(next.headers.get("etag")).toBe('"archive-b-0-0-0"');
    }),
  );

  it.effect("serves no tile when another host serves the tiles", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: "https://tiles.example.org/{z}/{x}/{y}.mvt",
      });
      expect((yield* get("/tiles/0/0/0.mvt")).status).toBe(204);
    }),
  );

  it.effect("answers 500 when the bucket fails", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey), true), {
        archiveKey,
        tilesUrl: null,
      });
      expect((yield* get("/tiles/0/0/0.mvt")).status).toBe(500);
      expect((yield* get("/tiles/fonts/Noto%20Sans%20Regular/0-255.pbf")).status).toBe(500);
    }),
  );
});

describe("the glyph route", () => {
  it.effect("answers a stored range, 404 for an absent range, and 400 for a bad request", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const get = yield* serve(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      });
      const stored = yield* get("/tiles/fonts/Noto%20Sans%20Regular/0-255.pbf");
      expect(stored.status).toBe(200);
      expect(stored.headers.get("etag")).toBe('"glyph-1"');
      expect(stored.headers.get("cache-control")).toBe("public, max-age=604800");
      expect(yield* bytesOf(stored)).toEqual(GLYPH);
      expect(
        (yield* get("/tiles/fonts/Noto%20Sans%20Regular/0-255.pbf", {
          "if-none-match": '"glyph-1"',
        })).status,
      ).toBe(304);
      expect((yield* get("/tiles/fonts/Noto%20Sans%20Italic/0-255.pbf")).status).toBe(404);
      expect((yield* get("/tiles/fonts/Comic%20Sans/0-255.pbf")).status).toBe(400);
      expect((yield* get("/tiles/fonts/Noto%20Sans%20Regular/latin.pbf")).status).toBe(400);
      expect((yield* get("/tiles/fonts/Noto%20Sans%20Regular/0-255.json")).status).toBe(400);
    }),
  );
});

describe("the map manifest", () => {
  it.effect("reports no tiles and no labels for an empty bucket", () =>
    Effect.gen(function* () {
      const manifest = yield* makeTileBackend(memoryStore(new Map()), {
        archiveKey: nextArchiveKey(),
        tilesUrl: null,
      }).manifest;
      expect(manifest).toEqual({
        version: MAP_MANIFEST_VERSION,
        available: false,
        labels: false,
        tileUrlTemplate: null,
        minZoom: 0,
        maxZoom: 15,
        bounds: null,
        tilesetId: "",
      });
    }),
  );

  it.effect("reports the zooms, the area and the etag of the archive", () =>
    Effect.gen(function* () {
      const archiveKey = nextArchiveKey();
      const manifest = yield* makeTileBackend(memoryStore(fixtureObjects(archiveKey)), {
        archiveKey,
        tilesUrl: null,
      }).manifest;
      expect(manifest).toEqual({
        version: MAP_MANIFEST_VERSION,
        available: true,
        labels: true,
        tileUrlTemplate: null,
        minZoom: 0,
        maxZoom: FIXTURE_MAX_ZOOM,
        bounds: FIXTURE_BOUNDS,
        tilesetId: "archive-a",
      });
    }),
  );

  it.effect("points to another tile host", () =>
    Effect.gen(function* () {
      const tilesUrl = "https://tiles.example.org/{z}/{x}/{y}.mvt";
      const manifest = yield* makeTileBackend(memoryStore(new Map()), {
        archiveKey: nextArchiveKey(),
        tilesUrl,
      }).manifest;
      expect(manifest).toMatchObject({
        available: true,
        labels: false,
        tileUrlTemplate: tilesUrl,
        minZoom: 0,
        maxZoom: 15,
        bounds: null,
      });
      expect(manifest.tilesetId).toMatch(/^url-[0-9a-f]{16}$/u);
    }),
  );

  it.effect("answers GET /map/manifest without a session and with a cache policy", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(apiRoutes.pipe(Layer.provide(HttpServer.layerServices)), {
        disableLogger: true,
      });
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const response = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/map/manifest")),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=300");
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        version: MAP_MANIFEST_VERSION,
        available: false,
      });
    }),
  );
});

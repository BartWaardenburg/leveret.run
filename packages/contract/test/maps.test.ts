import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  MAP_MANIFEST_VERSION,
  MapManifest,
  MapPlace,
  MapPlaceNear,
  MapPlaceQuery,
  MapPlacesLimit,
  MapPlacesResponse,
} from "../src/Maps.ts";

const MapManifestVector = Schema.Struct({
  version: Schema.Literal(MAP_MANIFEST_VERSION),
  manifests: Schema.Array(Schema.Struct({ name: Schema.String, manifest: MapManifest })),
});

const decodeVector = Schema.decodeUnknownEffect(Schema.fromJsonString(MapManifestVector));
const encodeManifest = Schema.encodeUnknownEffect(MapManifest);
const decodeManifestExit = Schema.decodeUnknownExit(MapManifest);

/** The shared vector of the map manifest, one manifest per tile configuration. */
const readVector = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(import.meta.dirname, "..", "vectors", "map-manifest.json"),
  );
  return yield* decodeVector(text);
});

describe("the map manifest", () => {
  it.effect("decodes each configuration of the vector and encodes it back", () =>
    Effect.gen(function* () {
      const vector = yield* readVector;
      expect(Arr.map(vector.manifests, ({ manifest }) => manifest.available)).toEqual([
        false,
        true,
        true,
      ]);
      for (const { manifest } of vector.manifests) {
        expect(yield* encodeManifest(manifest)).toEqual(manifest);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("rejects another version and bounds outside the globe", () => {
    const manifest = {
      version: MAP_MANIFEST_VERSION,
      available: true,
      labels: false,
      tileUrlTemplate: null,
      minZoom: 0,
      maxZoom: 15,
      bounds: { west: -181, south: 50, east: 7, north: 53 },
      tilesetId: "a",
    };
    expect(decodeManifestExit(manifest)._tag).toBe("Failure");
    expect(decodeManifestExit({ ...manifest, bounds: null, version: 2 })._tag).toBe("Failure");
    expect(decodeManifestExit({ ...manifest, bounds: null })._tag).toBe("Success");
  });
});

const decodePlaceExit = Schema.decodeUnknownExit(MapPlace);
const decodePlacesResponseExit = Schema.decodeUnknownExit(MapPlacesResponse);
const decodeQueryExit = Schema.decodeUnknownExit(MapPlaceQuery);
const decodeNearExit = Schema.decodeUnknownExit(MapPlaceNear);
const decodeLimitExit = Schema.decodeUnknownExit(MapPlacesLimit);

describe("map places", () => {
  it("decodes valid places and rejects unknown kinds or out-of-range coordinates", () => {
    const place = {
      name: "Utrecht",
      kind: "city",
      region: "",
      lon: 5.1214,
      lat: 52.0907,
      rank: 1,
    };
    expect(decodePlaceExit(place)._tag).toBe("Success");
    expect(decodePlacesResponseExit({ places: [place] })._tag).toBe("Success");
    expect(decodePlacesResponseExit({ places: [] })._tag).toBe("Success");
    expect(decodePlaceExit({ ...place, kind: "road" })._tag).toBe("Failure");
    expect(decodePlaceExit({ ...place, name: "" })._tag).toBe("Failure");
    expect(decodePlaceExit({ ...place, lon: 181 })._tag).toBe("Failure");
    expect(decodePlaceExit({ ...place, lat: -91 })._tag).toBe("Failure");
    expect(decodePlaceExit({ ...place, rank: -1 })._tag).toBe("Failure");
    expect(decodePlaceExit({ ...place, rank: 1.5 })._tag).toBe("Failure");
  });

  it("validates query parameters q, near, and limit", () => {
    expect(decodeQueryExit("ut")._tag).toBe("Success");
    expect(decodeQueryExit("  Utrecht  ")).toMatchObject({ _tag: "Success", value: "Utrecht" });
    expect(decodeQueryExit("a")._tag).toBe("Failure");
    expect(decodeQueryExit(" a ")._tag).toBe("Failure");
    expect(decodeQueryExit(Str.repeat(65)("a"))._tag).toBe("Failure");

    expect(decodeNearExit("5.12,52.09")._tag).toBe("Success");
    expect(decodeNearExit("-122.4194,37.7749")._tag).toBe("Success");
    expect(decodeNearExit("5.12")._tag).toBe("Failure");
    expect(decodeNearExit("abc,def")._tag).toBe("Failure");

    expect(decodeLimitExit("1")).toMatchObject({ _tag: "Success", value: 1 });
    expect(decodeLimitExit("8")).toMatchObject({ _tag: "Success", value: 8 });
    expect(decodeLimitExit("0")._tag).toBe("Failure");
    expect(decodeLimitExit("9")._tag).toBe("Failure");
    expect(decodeLimitExit("2.5")._tag).toBe("Failure");
  });
});

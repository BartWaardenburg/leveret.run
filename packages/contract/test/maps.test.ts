import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { MAP_MANIFEST_VERSION, MapManifest } from "../src/Maps.ts";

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

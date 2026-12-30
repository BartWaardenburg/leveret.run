/**
 * CLI script that builds `places.json` from a local PMTiles v3 archive:
 *
 *     node tooling/maps/build-places-index.ts <input.pmtiles> <output.json>
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type { Source } from "pmtiles";
import {
  buildPlacesIndexFromSource,
  MAX_PLACES_INDEX_BYTES,
  PlacesBuildError,
} from "./src/placesIndex.ts";

const makeLocalFileSource = (
  filePath: string,
  fs: FileSystem.FileSystem,
  runPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>,
): Source => ({
  getKey: () => filePath,
  getBytes: (offset, length) =>
    runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* fs.open(filePath, { flag: "r" });
          const buffer = new Uint8Array(length);
          yield* handle.seek(BigInt(offset), "start");
          const read = yield* handle.read(buffer);
          const slice = buffer.subarray(0, Number(read));
          return { data: new Uint8Array(slice).buffer };
        }),
      ),
    ),
});

const program = Effect.gen(function* () {
  const [, , inputPath, outputPath] = process.argv;
  if (inputPath === undefined || outputPath === undefined) {
    yield* Console.error(
      "Usage: node tooling/maps/build-places-index.ts <input.pmtiles> <output.json>",
    );
    return yield* new PlacesBuildError({ message: "Missing input or output path." });
  }
  const fs = yield* FileSystem.FileSystem;
  const context = yield* Effect.context<never>();
  const source = makeLocalFileSource(inputPath, fs, Effect.runPromiseWith(context));
  const result = yield* buildPlacesIndexFromSource(source, { maxBytes: MAX_PLACES_INDEX_BYTES });
  yield* fs.writeFileString(outputPath, result.json);
  if (result.fellBackToPlacesLayer) {
    yield* Console.log(
      `Combined index exceeded ${MAX_PLACES_INDEX_BYTES} bytes; kept places layer only.`,
    );
  }
  yield* Console.log(
    `Wrote ${result.places.length} places (${result.byteLength} bytes) to ${outputPath}.`,
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));

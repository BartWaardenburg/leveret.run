/**
 * `pnpm ui:vectors:write`: writes the shared geometry vectors under
 * `packages/ui/vectors/` from the cases below and the TypeScript geometry.
 *
 * The vectors are the specification of the chart geometry
 * (docs/architecture/decisions/0013-design-system.md). `test/vectors.test.ts`
 * fails when the geometry no longer gives the written output, and the Swift
 * implementation reads the same files.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { vectorFiles } from "../test/vectorCases.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(import.meta.dirname, "..", "vectors");
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* Effect.forEach(vectorFiles(), ({ file, cases }) =>
    Effect.gen(function* () {
      const text = yield* encodeJson({ version: 1, cases });
      yield* fs.writeFileString(path.join(directory, file), `${text}\n`);
      yield* Console.log(`Wrote packages/ui/vectors/${file}.`);
    }),
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));

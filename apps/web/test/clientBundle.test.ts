import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { build } from "vite-plus";
import { CLIENT_SCRIPT } from "../src/app/pages.ts";

/**
 * The names of the files that the build of the web package writes, without
 * writing them. Vite loads the `vite.config.ts` of the package root.
 */
const clientBundleFiles = Effect.promise(() =>
  build({
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "silent",
    build: { write: false },
  }),
).pipe(
  Effect.map((result) =>
    Arr.flatMap(Arr.ensure(result), (bundle) =>
      Predicate.hasProperty(bundle, "output") && Arr.isArray(bundle.output)
        ? Arr.flatMap(bundle.output, (file) =>
            Predicate.hasProperty(file, "fileName") && Predicate.isString(file.fileName)
              ? [file.fileName]
              : [],
          )
        : [],
    ),
  ),
);

describe("the client bundle", () => {
  it.effect("is one file under the name that the page links", () =>
    Effect.gen(function* () {
      const files = yield* clientBundleFiles;
      expect(files).toStrictEqual([Str.slice(1)(CLIENT_SCRIPT)]);
    }),
  );
});

describe("the memo of the client build", () => {
  /** The workspace packages of the web package that only the server imports. */
  const SERVER_ONLY = ["@leveret/api"];

  const Manifest = Schema.fromJsonString(
    Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) }),
  );

  it.effect("hashes the sources of each workspace package that the client imports", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.join(import.meta.dirname, "..");
      const manifest = yield* Schema.decodeEffect(Manifest)(
        yield* fs.readFileString(path.join(root, "package.json")),
      );
      const workspace = Arr.filter(
        Rec.keys(manifest.dependencies),
        (name) => Str.startsWith("@leveret/")(name) && !Arr.contains(SERVER_ONLY, name),
      );
      expect(workspace.length).toBeGreaterThan(0);
      const server = yield* fs.readFileString(path.join(root, "src", "server.ts"));
      const missing = Arr.filter(
        workspace,
        (name) => !Str.includes(`"../../packages/${Str.slice(9)(name)}/src/**"`)(server),
      );
      expect(missing).toStrictEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

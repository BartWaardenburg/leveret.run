import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { build } from "vite-plus";
import { MAP_SCRIPT } from "../src/app/map/MapCanvas.ts";
import { CLIENT_SCRIPT } from "../src/app/pages.ts";

/**
 * One file of the build: its name, its text and its export names. An asset
 * that is not text has empty text.
 */
interface BundleFile {
  readonly name: string;
  readonly text: string;
  readonly exports: ReadonlyArray<string>;
}

const fileExports = (file: object): ReadonlyArray<string> =>
  Predicate.hasProperty(file, "exports") && Arr.isArray(file.exports)
    ? Arr.filter(file.exports, Predicate.isString)
    : [];

const fileText = (file: object): string =>
  Predicate.hasProperty(file, "code") && Predicate.isString(file.code)
    ? file.code
    : Predicate.hasProperty(file, "source") && Predicate.isString(file.source)
      ? file.source
      : "";

/**
 * The files that the build of the web package writes, without writing them.
 * Vite loads the `vite.config.ts` of the package root.
 */
const clientBundleFiles = Effect.promise(() =>
  build({
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "silent",
    build: { write: false },
  }),
).pipe(
  Effect.map((result) =>
    Arr.flatMap(Arr.ensure(result), (bundle): ReadonlyArray<BundleFile> =>
      Predicate.hasProperty(bundle, "output") && Arr.isArray(bundle.output)
        ? Arr.flatMap(bundle.output, (file) =>
            Predicate.isObject(file) &&
            Predicate.hasProperty(file, "fileName") &&
            Predicate.isString(file.fileName)
              ? [{ name: file.fileName, text: fileText(file), exports: fileExports(file) }]
              : [],
          )
        : [],
    ),
  ),
);

describe("the client bundle", () => {
  it.effect(
    "is the client, the map entry and the map worker under the names that the pages load",
    () =>
      Effect.gen(function* () {
        const files = yield* clientBundleFiles;
        expect(
          Arr.sort(
            Arr.map(files, (file) => file.name),
            Order.String,
          ),
        ).toStrictEqual([
          Str.slice(1)(CLIENT_SCRIPT),
          Str.slice(1)(MAP_SCRIPT),
          "maplibre-gl-worker.mjs",
        ]);
      }),
  );

  // `MapCanvas` reads `mountLeveretMap` from the loaded module. Without the
  // export, every map stays on its fallback SVG.
  it.effect("keeps the export of the map entry", () =>
    Effect.gen(function* () {
      const files = yield* clientBundleFiles;
      const map = Arr.findFirst(files, (file) => file.name === Str.slice(1)(MAP_SCRIPT));
      expect(Option.getOrNull(Option.map(map, (file) => file.exports))).toStrictEqual([
        "mountLeveretMap",
      ]);
    }),
  );

  it.effect("keeps MapLibre out of the client file", () =>
    Effect.gen(function* () {
      const files = yield* clientBundleFiles;
      const client = Arr.findFirst(files, (file) => file.name === Str.slice(1)(CLIENT_SCRIPT));
      expect(Option.isSome(client)).toBe(true);
      expect(
        Option.exists(client, (file) => Str.includes("maplibre")(Str.toLowerCase(file.text))),
      ).toBe(false);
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

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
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

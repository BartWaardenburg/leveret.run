/**
 * `pnpm tokens:check`: fails when a written token file differs from
 * `packages/tokens/src/tokens.ts`.
 * `pnpm tokens:write`: writes the CSS file, the Swift file and the two phone
 * map styles from the tokens.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  CSS_FILE,
  cssText,
  MAP_STYLE_FILES,
  mapStyleText,
  SWIFT_FILE,
  swiftText,
} from "../src/render.ts";

class TokensDrift extends Schema.TaggedError<TokensDrift>()("@leveret/tokens/TokensDrift", {
  files: Schema.Array(Schema.String),
}) {}

const write = process.argv.includes("--write");

const program = Effect.gen(function* () {
  const outputs: ReadonlyArray<{ readonly file: string; readonly text: string }> = [
    { file: CSS_FILE, text: cssText() },
    { file: SWIFT_FILE, text: swiftText() },
    ...(yield* Effect.forEach(MAP_STYLE_FILES, ({ theme, file }) =>
      Effect.map(mapStyleText(theme), (text) => ({ file, text })),
    )),
  ];
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(import.meta.dirname, "..", "..", "..");
  if (write) {
    yield* Effect.forEach(outputs, ({ file, text }) =>
      Effect.gen(function* () {
        const target = path.join(root, file);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, text);
        yield* Console.log(`Wrote ${file}.`);
      }),
    );
    return;
  }
  const drifted = yield* Effect.filter(outputs, ({ file, text }) =>
    fs.readFileString(path.join(root, file)).pipe(
      Effect.map((committed) => committed !== text),
      Effect.orElseSucceed(() => true),
    ),
  );
  if (drifted.length > 0) {
    const files = Arr.map(drifted, ({ file }) => file);
    yield* Console.error(
      `${Arr.join(files, ", ")} differs from the tokens. Run pnpm tokens:write and commit the files.`,
    );
    return yield* new TokensDrift({ files });
  }
  yield* Console.log("The token files match the tokens.");
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));

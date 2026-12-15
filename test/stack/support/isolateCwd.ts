import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { fileURLToPath } from "node:url";

/** Absolute path of this Vitest setup file. */
export const ISOLATE_CWD_SETUP: string = fileURLToPath(import.meta.url);

/**
 * Moves the forked Vitest worker into its own directory before a test module
 * imports Alchemy. Alchemy anchors `LocalState` (`initialCwd`) and
 * `AlchemyContextLive` (`.alchemy`) to `process.cwd()`, so each parallel test
 * file gets isolated `.alchemy/state` and `.alchemy/local` SQLite files.
 */
const isolateCwd: Effect.Effect<void, never, FileSystem.FileSystem> = Effect.gen(function* () {
  const dir = yield* Config.option(Config.String("STACK_LANE_CWD")).pipe(Effect.orDie);
  if (Option.isNone(dir) || dir.value === "") {
    return;
  }
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir.value, { recursive: true }).pipe(Effect.orDie);
  yield* Effect.sync(() => {
    process.chdir(dir.value);
  });
});

await Effect.runPromise(isolateCwd.pipe(Effect.provide(NodeServices.layer)));

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Str from "effect/String";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";
import { parallelLaneConfig } from "./lane.ts";
import { ISOLATE_CWD_SETUP } from "./support/isolateCwd.ts";

/**
 * The local workerd stack lane (`dev: true`). It is not one of the root test
 * projects, so `vp test` does not run it. Run it with `pnpm test:stack`.
 */
const root = fileURLToPath(new URL("../..", import.meta.url));
const DEFAULT_MAX_WORKERS = 2;

const discoverStackTestFiles = (
  workspaceRoot: string,
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const walk = (
      dir: string,
    ): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(dir).pipe(Effect.orDie);
        const nested = yield* Effect.forEach(entries, (entry) => {
          const full = path.join(dir, entry);
          return Effect.flatMap(fs.stat(full).pipe(Effect.orDie), (info) => {
            if (info.type === "Directory") {
              return walk(full);
            }
            if (info.type === "File" && Str.endsWith(".test.ts")(entry)) {
              const relative = Str.replaceAll("\\", "/")(path.relative(workspaceRoot, full));
              return Effect.succeed([relative]);
            }
            return Effect.succeed<ReadonlyArray<string>>([]);
          });
        });
        return Arr.flatten(nested);
      });
    const discovered = yield* walk(path.join(workspaceRoot, "test", "stack"));
    return Arr.sort(discovered, Order.String);
  });

const parseMaxWorkers = (raw: string): number => {
  const parsed = Number(Str.trim(raw));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_WORKERS;
};

const resolveMaxWorkers: Effect.Effect<number> = Config.option(
  Config.String("STACK_MAX_WORKERS"),
).pipe(
  Effect.map(Option.match({ onNone: () => DEFAULT_MAX_WORKERS, onSome: parseMaxWorkers })),
  Effect.orDie,
);

export default defineConfig(() =>
  Effect.runPromise(
    Effect.flatMap(
      Effect.all([discoverStackTestFiles(root), resolveMaxWorkers]).pipe(
        Effect.provide(NodeServices.layer),
        Effect.orDie,
      ),
      ([files, maxWorkers]) =>
        parallelLaneConfig(root, {
          files,
          maxWorkers,
          testTimeout: 120_000,
          hookTimeout: 300_000,
          setupFiles: [ISOLATE_CWD_SETUP],
        }),
    ),
  ),
);

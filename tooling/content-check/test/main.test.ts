import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// Build each forbidden value from parts so this test file passes the rules itself.
const personalAddress = Arr.join(["runner", "@private.org"], "");

const mainPath = Effect.map(Path.Path, (path) => path.join(import.meta.dirname, "../src/main.ts"));

interface RunResult {
  readonly exitCode: number;
  readonly output: string;
}

const run = (cwd: string, command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          cwd,
          env: {
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
          extendEnv: true,
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { exitCode: Number(exitCode), output: `${stdout}${stderr}` } satisfies RunResult;
    }),
  );

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.tap(run(cwd, "git", ["-c", "commit.gpgsign=false", ...args]), (result) =>
    Effect.sync(() => expect(result.exitCode, `git ${args[0] ?? ""}: ${result.output}`).toBe(0)),
  );

const check = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.flatMap(mainPath, (main) => run(cwd, process.execPath, [main, ...args]));

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* git(dir, "init", "-q", "-b", "main");
  yield* fs.writeFileString(`${dir}/README.md`, "Mail hello@leveret.run\n");
  yield* git(dir, "add", "-A");
  yield* git(dir, "commit", "-q", "-m", "base");
  return dir;
});

describe("content:check", () => {
  it.effect("passes a clean repository", () =>
    Effect.gen(function* () {
      const result = yield* check(yield* repository);
      expect(result.exitCode).toBe(0);
      expect(result.output).toContain("1 files, pass");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails outside a Git checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const result = yield* check(yield* fs.makeTempDirectoryScoped());
      expect(result.exitCode).toBe(1);
      expect(result.output).not.toContain("pass");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects a tracked symbolic link without reading its target", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(`${outside}/secret.txt`, `${personalAddress}\n`);
      const dir = yield* repository;
      yield* fs.symlink(`${outside}/secret.txt`, `${dir}/link.txt`);
      yield* git(dir, "add", "-A");
      const result = yield* check(dir);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("symlink: link.txt");
      expect(result.output).not.toContain("email:");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects tracked files under design/data/", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* repository;
      yield* fs.makeDirectory(`${dir}/design/data`, { recursive: true });
      yield* fs.writeFileString(`${dir}/design/data/runs.json`, "{}\n");
      yield* git(dir, "add", "-A");
      const result = yield* check(dir);
      expect(result.exitCode).toBe(1);
      expect(result.output).toContain("private-data-path: design/data/runs.json");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finds an address in history that a later commit removes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* repository;
      yield* git(dir, "switch", "-q", "-c", "topic");
      yield* fs.writeFileString(`${dir}/note.md`, `Mail ${personalAddress}\n`);
      yield* git(dir, "add", "-A");
      yield* git(dir, "commit", "-q", "-m", "add");
      yield* fs.writeFileString(`${dir}/note.md`, "Mail hello@leveret.run\n");
      yield* git(dir, "commit", "-q", "-am", "remove");

      const tree = yield* check(dir);
      expect(tree.exitCode).toBe(0);

      const history = yield* check(dir, "--history", "main..topic");
      expect(history.exitCode).toBe(1);
      expect(history.output).toMatch(/email: note\.md: commit [0-9a-f]{12}, line 1, column 6:/u);
      expect(history.output).not.toContain("private.org");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

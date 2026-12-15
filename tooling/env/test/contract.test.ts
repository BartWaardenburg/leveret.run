import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { fileURLToPath } from "node:url";
import { compareContract, declaredItems, readContract, readNames } from "../src/Contract.ts";

/** The repository root, three folders above this test. */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

describe("the configuration contract of .env.schema", () => {
  it.effect("declares every name that the code reads, and only those", () =>
    Effect.gen(function* () {
      expect(yield* readContract(ROOT)).toEqual({ undeclared: [], unread: [] });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("fails when a source reads a name that the schema misses", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(`${root}/apps/demo/src`, { recursive: true });
      yield* fs.makeDirectory(`${root}/packages`, { recursive: true });
      yield* fs.writeFileString(
        `${root}/apps/demo/src/worker.ts`,
        `export const a = (env: Env): string => env.MISSING_NAME;`,
      );
      yield* fs.writeFileString(`${root}/alchemy.run.ts`, "");
      yield* fs.writeFileString(`${root}/.env.schema`, "# @type=string\nSTALE_NAME=\n");
      expect(yield* readContract(root)).toEqual({
        undeclared: ["MISSING_NAME"],
        unread: ["STALE_NAME"],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("compareContract", () => {
  it("exempts an external item and an internal item", () => {
    const schema = declaredItems(`
# @type=string @tag(external)
TOOL_NAME=
# @type=string @internal
VARLOCK_NAME=
# @type=string
USED_NAME=
`);
    expect(compareContract(schema, ["USED_NAME"])).toEqual({ undeclared: [], unread: [] });
  });
});

describe("readNames", () => {
  it("finds Config, process.env and Worker env names, and skips bindings", () => {
    const source = `
Config.String("FROM_CONFIG");
process.env.FROM_PROCESS;
env.FROM_WORKER;
env.API;
import.meta.env.VITE_NAME;
`;
    expect(readNames(source)).toEqual(["FROM_CONFIG", "FROM_PROCESS", "FROM_WORKER"]);
  });
});

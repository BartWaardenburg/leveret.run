import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { fileURLToPath } from "node:url";

/** The repository root, three folders above this test. */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The origin that `alchemy dev` gets from the script, with a stand-in for Alchemy that prints it. */
const originOf = (given: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* fs.makeTempDirectoryScoped();
    const alchemy = `${root}/node_modules/.bin/alchemy`;
    yield* fs.makeDirectory(`${root}/tooling`);
    yield* fs.makeDirectory(`${root}/node_modules/.bin`, { recursive: true });
    yield* fs.copyFile(
      `${ROOT}/tooling/dev-without-credentials.sh`,
      `${root}/tooling/dev-without-credentials.sh`,
    );
    yield* fs.writeFileString(`${root}/.env.schema`, "WEBAUTHN_ORIGIN=http://localhost:4321\n");
    yield* fs.writeFileString(alchemy, '#!/bin/sh\nprintf %s "$WEBAUTHN_ORIGIN"\n');
    yield* fs.chmod(alchemy, 0o755);
    return yield* spawner.string(
      ChildProcess.make("bash", [`${root}/tooling/dev-without-credentials.sh`], {
        env: { WEBAUTHN_ORIGIN: given },
        extendEnv: true,
      }),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("the local stack without credentials", () => {
  it.effect("gives the API the passkey origin of .env.schema", () =>
    Effect.gen(function* () {
      expect(yield* originOf(undefined)).toBe("http://localhost:4321");
    }),
  );

  it.effect("keeps an origin that the runner of the script sets", () =>
    Effect.gen(function* () {
      expect(yield* originOf("http://localhost:1400")).toBe("http://localhost:1400");
    }),
  );
});

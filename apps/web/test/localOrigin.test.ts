import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { fileURLToPath } from "node:url";

const read = (path: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFileString(fileURLToPath(new URL(path, import.meta.url))),
  );

describe("the origin of a passkey on the local stack", () => {
  it.effect("is the web Worker with its port", () =>
    Effect.gen(function* () {
      const port = /LOCAL_WEB_PORT = (\d+);/u.exec(yield* read("../src/server.ts"))?.[1];
      const origin = /^WEBAUTHN_ORIGIN=(.*)$/mu.exec(yield* read("../../../.env.schema"))?.[1];
      expect(port).toBeDefined();
      expect(origin).toBe(`http://localhost:${port}`);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

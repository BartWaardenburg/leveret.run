/**
 * Each write of the web app goes through `send`, or for a sensitive action
 * through `sendChecked` or `sendRegistration`.
 */
import { describe, expect, it, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { LeveretApi } from "@leveret/contract/Api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { fileURLToPath } from "node:url";
import { LeveretClient } from "../src/app/leveret.ts";
import { send, writerOf } from "../src/app/write.ts";
import { apiRoutes, prepareRoutes, sampleSettings, sent } from "./apiFake.ts";

/** The endpoints that change data. The session endpoints work without a session, and `today` only reads. */
const WRITES: ReadonlySet<string> = Effect.runSync(
  Effect.sync(() => {
    const writes = new Set<string>();
    HttpApi.reflect(LeveretApi, {
      onGroup: () => undefined,
      onEndpoint: ({ group, endpoint: { identifier, method, path } }) => {
        const isSession = Str.startsWith("/auth/")(path) && !Str.startsWith("/auth/watch")(path);
        if (method !== "GET" && path !== "/workouts/today" && !isSession) {
          writes.add(`${group.identifier}.${identifier}`);
        }
      },
    });
    return writes;
  }),
);

/** The writes of a source file that stand in a declaration without a shared write. */
const outsideSend = (source: string): ReadonlyArray<string> =>
  Arr.flatMap(Str.split(/\n(?=\S)/u)(source), (declaration) =>
    /\bsend(Checked|Registration)?\(/u.test(declaration)
      ? []
      : Arr.filter(
          Arr.map(
            Arr.fromIterable(Str.matchAll(/\bclient\s*\.(\w+)\s*\.(\w+)\(/gu)(declaration)),
            ([, group, name]) => `${group}.${name}`,
          ),
          (call) => WRITES.has(call),
        ),
  );

describe("the writes of the web app", () => {
  it("are found in a source", () => {
    expect(WRITES.has("plan.put")).toBe(true);
    expect(outsideSend("const save = () =>\n  client.plan\n    .put({})")).toStrictEqual([
      "plan.put",
    ]);
    expect(outsideSend("const save = () =>\n  send(writer, client.plan.put({}))")).toStrictEqual(
      [],
    );
    expect(outsideSend("const add = () => sendChecked(writer, client.plan.put({}))")).toStrictEqual(
      [],
    );
    expect(outsideSend("const add = () => client.account.addPasskey({})")).toStrictEqual([
      "account.addPasskey",
    ]);
    expect(
      outsideSend("const add = () => sendRegistration(writer, client.account.addPasskey({}))"),
    ).toStrictEqual([]);
    expect(outsideSend("const load = () => client.plan.get()")).toStrictEqual([]);
  });

  it.effect("go through the shared write", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = fileURLToPath(new URL("../src/app/", import.meta.url));
      const files = Arr.filter(
        yield* fs.readDirectory(root, { recursive: true }),
        Str.endsWith(".ts"),
      );
      const found = yield* Effect.forEach(files, (file) =>
        Effect.map(fs.readFileString(`${root}${file}`), (source) =>
          Arr.map(outsideSend(source), (call) => `${file}: ${call}`),
        ),
      );
      expect(files.length).toBeGreaterThan(0);
      expect(Arr.flatten(found)).toStrictEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const api = apiRoutes({
    ...prepareRoutes,
    "PATCH /settings": { status: 200, body: { version: 1, settings: sampleSettings } },
  });
  layer(LeveretClient.layer.pipe(Layer.provideMerge(api.layer)))((it) => {
    it.effect("never leave the browser without it", () =>
      Effect.gen(function* () {
        const client = yield* LeveretClient;
        const change = client.settings.update({ payload: { distanceUnit: "mi" } });
        expect(Exit.isFailure(yield* Effect.exit(change))).toBe(true);
        expect(sent(api, "PATCH")).toHaveLength(0);

        const ends = { stored: () => "stored", refused: (reason: string) => reason };
        expect(yield* send(writerOf("user-1"), change, ends)).toBe("stored");
        expect(sent(api, "PATCH")).toHaveLength(1);
      }),
    );
  });
});

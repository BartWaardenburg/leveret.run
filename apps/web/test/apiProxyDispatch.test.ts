/** Verifies direct `/api` proxy dispatch for normalized paths and HTTP methods. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { apiRoutes, signedInRoutes } from "./apiFake.ts";
import { webHandler } from "./support/render.ts";

describe("direct API proxy dispatch", () => {
  it.effect("proxies HEAD, duplicate leading slashes, and mixed-case /API prefixes", () => {
    const api = apiRoutes(signedInRoutes);
    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const handle = webHandler(client);

      const head = yield* Effect.promise(() =>
        handle(new Request("http://localhost/api/health", { method: "HEAD" })),
      );
      expect(head.status).toBe(200);

      const doubleSlash = yield* Effect.promise(() =>
        handle(new Request("http://localhost//api/health?probe=1")),
      );
      expect(doubleSlash.status).toBe(200);

      const upper = yield* Effect.promise(() => handle(new Request("http://localhost/API/runs")));
      expect(upper.status).toBe(200);

      const options = yield* Effect.promise(() =>
        handle(new Request("http://localhost/api/runs", { method: "OPTIONS" })),
      );
      expect(options.status).toBe(404);
    }).pipe(Effect.provide(api.layer));
  });
});

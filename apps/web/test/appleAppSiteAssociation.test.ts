/** Verifies the Apple App Site Association endpoint for native iPhone passkeys. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpEffect from "effect/http/HttpEffect";
import { handleWebRequest } from "../src/app/webRoutes.ts";
import { apiRoutes, signedInRoutes } from "./apiFake.ts";

describe("apple app site association", () => {
  it.effect("returns 200 with webcredentials JSON when APPLE_TEAM_ID is set", () => {
    const api = apiRoutes(signedInRoutes);
    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const handle = HttpEffect.toWebHandler(handleWebRequest(client, "ABC123DEF4"));

      const response = yield* Effect.promise(() =>
        handle(new Request("https://leveret.run/.well-known/apple-app-site-association")),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
      expect(yield* Effect.promise(() => response.json())).toEqual({
        webcredentials: { apps: ["ABC123DEF4.run.leveret.app"] },
      });
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("returns 200 with headers and empty body for HEAD when APPLE_TEAM_ID is set", () => {
    const api = apiRoutes(signedInRoutes);
    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const handle = HttpEffect.toWebHandler(handleWebRequest(client, "ABC123DEF4"));

      const response = yield* Effect.promise(() =>
        handle(
          new Request("https://leveret.run/.well-known/apple-app-site-association", {
            method: "HEAD",
          }),
        ),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
      expect(yield* Effect.promise(() => response.text())).toBe("");
    }).pipe(Effect.provide(api.layer));
  });

  it.effect("returns 404 when APPLE_TEAM_ID is empty", () => {
    const api = apiRoutes(signedInRoutes);
    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const handle = HttpEffect.toWebHandler(handleWebRequest(client, ""));

      const response = yield* Effect.promise(() =>
        handle(new Request("https://leveret.run/.well-known/apple-app-site-association")),
      );

      expect(response.status).toBe(404);
    }).pipe(Effect.provide(api.layer));
  });
});

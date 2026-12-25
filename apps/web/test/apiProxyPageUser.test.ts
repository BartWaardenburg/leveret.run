/** Verifies that `/api` proxy rejects conflicting, empty, or malformed page-user values. */
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { apiRoutes, signedInRoutes } from "./apiFake.ts";
import { webHandler } from "./support/render.ts";

const COOKIE = "leveret_session=token-1";

describe("the API proxy page-user validation", () => {
  it.effect(
    "refuses conflicting, empty, or malformed page-user values without calling the API",
    () => {
      const api = apiRoutes(signedInRoutes);
      return Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const handle = webHandler(client);
        const badCases: ReadonlyArray<readonly [string, Record<string, string>]> = [
          [
            "/api/runs?page-user=user-1&page-user=user-2",
            { "x-leveret-user": "user-2", cookie: COOKIE },
          ],
          ["/api/runs?page-user=user-1", { "x-leveret-user": "user-2", cookie: COOKIE }],
          ["/api/runs?page-user=user-1&page-user=user-2", { cookie: COOKIE }],
          ["/api/runs?page-user=", { cookie: COOKIE }],
          ["/api/runs?page-user=user-1%20", { cookie: COOKIE }],
          ["/api/runs?page-user=user-1%0A", { cookie: COOKIE }],
          ["/api/runs?page-user=%E2%82%AC", { cookie: COOKIE }],
          ["/api/runs", { "x-leveret-user": "", cookie: COOKIE }],
        ];
        for (const [path, headers] of badCases) {
          const response = yield* Effect.promise(() =>
            handle(new Request(`http://localhost${path}`, { headers })),
          );
          expect(response.status, path).toBe(401);
        }
        expect(api.requests).toStrictEqual([]);
      }).pipe(Effect.provide(api.layer));
    },
  );
});

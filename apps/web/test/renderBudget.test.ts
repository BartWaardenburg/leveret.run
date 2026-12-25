import { describe, expect, it } from "@effect/vitest";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { apiRoutes, sampleRun, signedInRoutes } from "./apiFake.ts";
import { webHandler } from "./support/render.ts";

/** The session cookie of the browser in these tests. */
const COOKIE = "leveret_session=token-1";

/** Renders `/runs` against an API whose `/runs` read answers after the 300 ms production default. */
const renderSlowRuns = (budget?: Duration.Input) =>
  Effect.gen(function* () {
    const api = apiRoutes({
      ...signedInRoutes,
      "/runs": { status: 200, body: { version: 1, runs: [sampleRun] }, delay: 600 },
    });
    const client = yield* Effect.provide(Effect.service(HttpClient.HttpClient), api.layer);
    const handler = budget === undefined ? webHandler(client) : webHandler(client, budget);
    const response = yield* Effect.promise(() =>
      handler(new Request("http://localhost/runs", { headers: { cookie: COOKIE } })),
    );
    return {
      status: response.status,
      body: yield* Effect.promise(() => response.text()),
    };
  });

describe("RenderBudget", () => {
  it.effect("waits past the 300 ms default when webHandler gives the test budget", () =>
    Effect.gen(function* () {
      const page = yield* renderSlowRuns();
      expect(page.status).toBe(200);
      expect(page.body).toContain("tempo.fit");
      expect(page.body).not.toContain('aria-busy="true"');
    }),
  );

  it.effect("renders the loading state when a read misses a shorter budget", () =>
    Effect.gen(function* () {
      const page = yield* renderSlowRuns("50 millis");
      expect(page.status).toBe(200);
      expect(page.body).toContain('aria-busy="true"');
      expect(page.body).toContain("Loading");
      expect(page.body).not.toContain("tempo.fit");
    }),
  );
});

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { CLIENT_SCRIPT } from "../src/app/pages.ts";
import { webRoutes } from "../src/app/webRoutes.ts";
import { apiAnswers } from "./apiFake.ts";

const get = (
  path: string,
  api: Layer.Layer<HttpClient.HttpClient> = apiAnswers({ status: 200, body: { status: "ok" } })
    .layer,
) =>
  Effect.gen(function* () {
    const app = HttpRouter.toWebHandler(webRoutes.pipe(Layer.provide(api)), {
      disableLogger: true,
    });
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
    const response = yield* Effect.promise(() =>
      app.handler(new Request(`http://localhost${path}`)),
    );
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: yield* Effect.promise(() => response.text()),
    };
  });

/** An API that cannot be reached: every request fails in transport. */
const unreachableApi = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request }),
      }),
    ),
  ),
);

describe("the server render", () => {
  it.effect("renders the home page with the health of the API", () =>
    Effect.gen(function* () {
      const page = yield* get("/");
      expect(page.status).toBe(200);
      expect(page.body).toMatch(/<title[^>]*>Leveret<\/title>/u);
      expect(page.body).toContain("<h1>Leveret</h1>");
      expect(page.body).toContain('<p role="status">API: ok</p>');
    }).pipe(Effect.scoped),
  );

  it.effect("links the client bundle and embeds the hydration state", () =>
    Effect.gen(function* () {
      const page = yield* get("/");
      expect(page.body).toContain(`<script type="module" src="${CLIENT_SCRIPT}"></script>`);
      const state = Str.split('<script type="application/json" id="state">')(page.body)[1] ?? "";
      // The settled health query travels with the page, so the client does not fetch it again.
      expect(state).toMatch(/^\{.*"~query".*"status":"ok".*\}<\/script>/su);
      expect(state).toContain('"/App"');
    }).pipe(Effect.scoped),
  );

  it.effect("answers an unknown path with 404", () =>
    Effect.gen(function* () {
      const page = yield* get("/nowhere");
      expect(page.status).toBe(404);
      expect(page.body).toContain("Page not found.");
    }).pipe(Effect.scoped),
  );
});

describe("the API proxy", () => {
  it.effect("forwards a read under /api to the API without the prefix", () =>
    Effect.gen(function* () {
      const api = apiAnswers({ status: 200, body: { status: "ok" } });
      const response = yield* get("/api/health?probe=1", api.layer);
      expect(response.status).toBe(200);
      expect(response.contentType).toContain("application/json");
      expect(response.body).toBe('{"status":"ok"}');
      expect(api.requests).toStrictEqual(["http://api.test/health?probe=1"]);
    }).pipe(Effect.scoped),
  );

  it.effect("forwards a read with duplicate leading slashes without slicing the path", () =>
    Effect.gen(function* () {
      const api = apiAnswers({ status: 200, body: { status: "ok" } });
      const response = yield* get("//api/health?probe=1", api.layer);
      expect(response.status).toBe(200);
      expect(api.requests).toStrictEqual(["http://api.test/health?probe=1"]);
    }).pipe(Effect.scoped),
  );

  it.effect("passes the status of the API through", () =>
    Effect.gen(function* () {
      const response = yield* get("/api/health", apiAnswers({ status: 503, body: {} }).layer);
      expect(response.status).toBe(503);
    }).pipe(Effect.scoped),
  );

  it.effect("answers 502 when the API cannot be reached", () =>
    Effect.gen(function* () {
      const response = yield* get("/api/health", unreachableApi);
      expect(response.status).toBe(502);
    }).pipe(Effect.scoped),
  );
});

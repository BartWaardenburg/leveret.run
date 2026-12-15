import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { pages } from "../src/app/pages.ts";
import { apiFake } from "./apiFake.ts";

const get = (path: string) =>
  Effect.gen(function* () {
    const app = HttpRouter.toWebHandler(pages.pipe(Layer.provide(apiFake(200, { status: "ok" }))), {
      disableLogger: true,
    });
    yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
    const response = yield* Effect.promise(() =>
      app.handler(new Request(`http://localhost${path}`)),
    );
    return { status: response.status, html: yield* Effect.promise(() => response.text()) };
  });

describe("the server render", () => {
  it.effect("renders the home page with the health of the API", () =>
    Effect.gen(function* () {
      const page = yield* get("/");
      expect(page.status).toBe(200);
      expect(page.html).toMatch(/<title[^>]*>Leveret<\/title>/u);
      expect(page.html).toContain("<h1>Leveret</h1>");
      expect(page.html).toContain('<p role="status">API: ok</p>');
    }).pipe(Effect.scoped),
  );

  it.effect("answers an unknown path with 404", () =>
    Effect.gen(function* () {
      const page = yield* get("/nowhere");
      expect(page.status).toBe(404);
      expect(page.html).toContain("Page not found.");
    }).pipe(Effect.scoped),
  );
});

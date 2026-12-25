import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import { apiRoutes } from "./support/stubBackend.ts";

describe("the health check", () => {
  it.effect("answers GET /health with status ok", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(apiRoutes.pipe(Layer.provide(HttpServer.layerServices)), {
        disableLogger: true,
      });
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const response = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/health")),
      );
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({ status: "ok" });
    }).pipe(Effect.scoped),
  );
});

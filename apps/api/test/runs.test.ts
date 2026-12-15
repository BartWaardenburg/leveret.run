import { PreparedRuns } from "@leveret/contract/PreparedRun";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { apiRoutes } from "../src/http/routes.ts";

describe("the next prepared runs", () => {
  it.effect("answers GET /runs/next with a prepared runs document", () =>
    Effect.gen(function* () {
      const app = HttpRouter.toWebHandler(apiRoutes.pipe(Layer.provide(HttpServer.layerServices)), {
        disableLogger: true,
      });
      yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
      const response = yield* Effect.promise(() =>
        app.handler(new Request("http://localhost/runs/next")),
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.json());
      const document = yield* Schema.decodeUnknownEffect(PreparedRuns)(body);
      expect(document).toEqual({ version: 1, runs: [] });
    }).pipe(Effect.scoped),
  );
});

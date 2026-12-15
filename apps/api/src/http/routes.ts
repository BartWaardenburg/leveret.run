/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers. The Worker and the tests serve the same layer.
 */
import { LeveretApi } from "@leveret/contract/Api";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";

const healthHandlers = HttpApiBuilder.group(LeveretApi, "health", (group) =>
  group.handle("health", () => Effect.succeed({ status: "ok" as const })),
);

export const apiRoutes: Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> = HttpApiBuilder.layer(LeveretApi).pipe(Layer.provide(healthHandlers));

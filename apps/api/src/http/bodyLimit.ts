/** Refuses a request body above the limit of its path before the Worker holds it in memory. */
import { maxBodyBytes } from "@leveret/contract/BodyLimit";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as Layer from "effect/Layer";
import * as Str from "effect/String";

/** The limit for each route of the router, also for `/mcp`. */
export const bodyLimitLayer: Layer.Layer<never, never, HttpRouter.HttpRouter> =
  HttpRouter.middleware(
    (app) =>
      Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ url }) => {
        const [path] = Str.split("?")(url);
        return Effect.provideService(
          app,
          HttpIncomingMessage.MaxBodySize,
          ByteSize.fromInputUnsafe(maxBodyBytes(path)),
        );
      }),
    { global: true },
  );

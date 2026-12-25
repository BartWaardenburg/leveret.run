/** Handlers for the `map` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import type { ApiBackend } from "../backend.ts";

/** How long a client may keep the map manifest, in seconds. */
const MAP_MANIFEST_MAX_AGE = 300;

/** The handlers of the `map` group. */
export const makeMapHandlers = (
  backend: ApiBackend,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "map">, never, RequestDecoding> =>
  HttpApiBuilder.group(LeveretApi, "map", (group) =>
    group.handle("manifest", () =>
      HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(
          HttpServerResponse.setHeader(
            response,
            "cache-control",
            `public, max-age=${MAP_MANIFEST_MAX_AGE}`,
          ),
        ),
      ).pipe(Effect.andThen(backend.tiles.manifest)),
    ),
  );

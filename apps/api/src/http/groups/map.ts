/** Handlers for the `map` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import { MAP_PLACES_DEFAULT_LIMIT } from "@leveret/contract/Maps";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { parsePlaceNear } from "../../maps/placesIndex.ts";
import type { ApiBackend } from "../backend.ts";

/** How long a client may keep public map responses, in seconds. */
const MAP_CACHE_MAX_AGE = 300;

const withPublicCache = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | HttpServerRequest.HttpServerRequest> =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    Effect.succeed(
      response.status === 200
        ? HttpServerResponse.setHeader(
            response,
            "cache-control",
            `public, max-age=${MAP_CACHE_MAX_AGE}`,
          )
        : response,
    ),
  ).pipe(Effect.andThen(effect));

/** The handlers of the `map` group. */
export const makeMapHandlers = (
  backend: ApiBackend,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "map">, never, RequestDecoding> =>
  HttpApiBuilder.group(LeveretApi, "map", (group) =>
    group
      .handle("manifest", () => withPublicCache(backend.tiles.manifest))
      .handle("places", ({ query }) =>
        withPublicCache(
          Effect.gen(function* () {
            const near = query.near === undefined ? null : yield* parsePlaceNear(query.near);
            return yield* backend.tiles.places({
              q: query.q,
              near,
              limit: query.limit ?? MAP_PLACES_DEFAULT_LIMIT,
            });
          }),
        ),
      ),
  );

/** Public base map endpoints: the tile manifest and place search. */
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Schema from "effect/Schema";
import { BadRequestError, InternalError } from "./Errors.ts";
import {
  MapManifest,
  MapPlaceNear,
  MapPlaceQuery,
  MapPlacesLimit,
  MapPlacesResponse,
} from "./Maps.ts";

/**
 * The base map manifest and place search. They need no session: the tiles
 * and place index hold public OpenStreetMap data and no user data.
 */
export class MapGroup extends HttpApiGroup.make("map")
  .add(
    HttpApiEndpoint.get("manifest", "/map/manifest", {
      success: MapManifest,
      error: [InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("places", "/map/places", {
      query: {
        q: MapPlaceQuery,
        near: Schema.optionalKey(MapPlaceNear),
        limit: Schema.optionalKey(MapPlacesLimit),
      },
      success: MapPlacesResponse,
      error: [BadRequestError, InternalError],
    }),
  ) {}

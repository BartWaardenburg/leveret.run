/** Saved GPX routes and watch route pack endpoints. */
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import { SessionAuth } from "./Auth.ts";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PayloadTooLargeNoContent,
} from "./Errors.ts";
import { ROUTE_PACK_MEDIA_TYPE } from "./RoutePack.ts";
import {
  RouteElevationRequest,
  RouteElevationResponse,
  RouterStatus,
  SnapRouteRequest,
  SnapRouteResponse,
} from "./Routing.ts";
import {
  CreateRouteRequest,
  DeleteRouteResponse,
  RouteListDocument,
  RouteResponse,
  UpdateRouteRequest,
} from "./Routes.ts";

/** Saved GPX routes endpoints. */
export class RoutesGroup extends HttpApiGroup.make("routes")
  .add(
    HttpApiEndpoint.get("list", "/routes", {
      success: RouteListDocument,
      error: [ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/routes", {
      payload: CreateRouteRequest,
      success: RouteResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.post("snap", "/routes/snap", {
      payload: SnapRouteRequest,
      success: SnapRouteResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("elevation", "/routes/elevation", {
      payload: RouteElevationRequest,
      success: RouteElevationResponse,
      error: [BadRequestError, ForbiddenError, PayloadTooLargeNoContent, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("router", "/routes/router", {
      success: RouterStatus,
      error: [BadRequestError, ForbiddenError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.get("pack", "/routes/:routeId/pack", {
      params: { routeId: Schema.NonEmptyString },
      success: Schema.Uint8Array.pipe(
        HttpApiSchema.asUint8Array({ contentType: ROUTE_PACK_MEDIA_TYPE }),
      ),
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/routes/:routeId", {
      params: { routeId: Schema.NonEmptyString },
      payload: UpdateRouteRequest,
      success: RouteResponse,
      error: [
        BadRequestError,
        ForbiddenError,
        NotFoundError,
        ConflictError,
        PayloadTooLargeNoContent,
        InternalError,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/routes/:routeId", {
      params: { routeId: Schema.NonEmptyString },
      success: DeleteRouteResponse,
      error: [ForbiddenError, NotFoundError, InternalError],
    }),
  )
  .middleware(SessionAuth) {}

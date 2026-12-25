/** Handlers for the `routes` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { NotFoundError } from "@leveret/contract/Errors";
import { SavedRoute } from "@leveret/contract/Routes";
import { RUN_DOCUMENT_VERSION } from "@leveret/contract/Runs";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { randomToken } from "../../auth/crypto.ts";
import type { ApiBackend } from "../backend.ts";
import { presentList } from "../documents.ts";
import { planConflict, planWriteFailure, requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `routes` group. */
export const makeRoutesHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "routes">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "routes", (group) =>
    group
      .handle("list", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const routes = yield* backend.listRoutes(session.userId);
          const { items, unreadable } = presentList(routes, SavedRoute, identity);
          // The routes have more worth than the speed, so they stay when it does not read.
          const speedMps = yield* backend.plan
            .getPlanContext(session.userId, yield* Clock.currentTimeMillis)
            .pipe(
              Effect.map((context) => context.speedMps),
              Effect.orElseSucceed(() => null),
            );
          return {
            version: RUN_DOCUMENT_VERSION,
            routes: items,
            ...(speedMps === null ? {} : { averageSpeedMps: speedMps }),
            ...unreadable,
          };
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const { id = yield* Effect.sync(() => `route_${randomToken(12)}`), ...input } = payload;
          const route = yield* backend
            .createRoute(session.userId, id, input)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          return {
            version: RUN_DOCUMENT_VERSION,
            route,
            ...(route.id === id ? {} : { deduplicated: true }),
          };
        }),
      )
      .handle("snap", ({ payload }) =>
        Effect.andThen(requireFullSession, backend.routing.snap(payload)),
      )
      .handle("elevation", ({ payload }) =>
        Effect.andThen(requireFullSession, backend.routing.elevation(payload)),
      )
      .handle("router", () => Effect.andThen(requireFullSession, backend.routing.status))
      .handle("update", ({ params, payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const route = yield* backend
            .updateRoute(session.userId, params.routeId, payload)
            .pipe(Effect.mapError(planWriteFailure));
          return route === null
            ? yield* new NotFoundError({ message: `Route ${params.routeId} not found.` })
            : { version: RUN_DOCUMENT_VERSION, route };
        }),
      )
      .handle("remove", ({ params }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* backend.deleteRoute(session.userId, params.routeId);
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Route ${params.routeId} not found.` });
          }
          return {
            version: RUN_DOCUMENT_VERSION,
            deletedRouteId: deleted.deletedId,
            changeSeq: deleted.changeSeq,
          };
        }),
      ),
  );

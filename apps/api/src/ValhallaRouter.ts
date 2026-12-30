import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Str from "effect/String";
import { type ValhallaPath, type ValhallaReply, ValhallaUnavailable } from "./routing/valhalla.ts";

/** Port that `valhalla_service` listens on inside the container. */
const VALHALLA_PORT = 8002;

/** Idle time before Cloudflare sleeps the Valhalla container instance (5 minutes). */
const VALHALLA_INACTIVITY_MS = 5 * 60 * 1000;

/**
 * Timeout budget for container-backed Valhalla calls. Stays below the 20 s web
 * API client timeout so a stalled cold start returns the direct-leg fallback.
 */
export const VALHALLA_CONTAINER_TIMEOUT_MS = 15_000;

/**
 * Cloudflare Container running the pre-built Netherlands Valhalla graph image.
 * Bound only when `VALHALLA_IMAGE` is non-empty, so local dev and CI need no Docker.
 */
class ValhallaContainer extends Cloudflare.Container<ValhallaContainer>()(
  "ValhallaContainer",
  Effect.map(Config.String("VALHALLA_IMAGE").pipe(Config.withDefault("")), (image) => ({
    image: Str.trim(image),
    instanceType: "standard-1",
    maxInstances: 2,
    constraints: { regions: ["WEUR"] },
    publish: { repository: "leveret-valhalla" },
  })),
) {}

interface ValhallaRouterShape {
  readonly send: (
    path: ValhallaPath,
    body: unknown,
  ) => Effect.Effect<ValhallaReply, ValhallaUnavailable, RuntimeContext>;
}

/**
 * Durable Object that owns the sleeping/waking lifecycle of `ValhallaContainer`
 * and forwards `/route`, `/height`, and `/status` requests to port 8002.
 */
export class ValhallaRouter extends Cloudflare.DurableObject<ValhallaRouter, ValhallaRouterShape>()(
  "ValhallaRouter",
  {
    errors: [ValhallaUnavailable],
  },
) {}

const requestOf = (path: ValhallaPath, body: unknown): HttpClientRequest.HttpClientRequest =>
  body === null
    ? HttpClientRequest.get(`http://container${path}`).pipe(HttpClientRequest.acceptJson)
    : HttpClientRequest.post(`http://container${path}`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyJsonUnsafe(body),
      );

const errorMessage = (error: unknown): string =>
  typeof error === "object" &&
  error !== null &&
  "message" in error &&
  typeof error.message === "string"
    ? error.message
    : String(error);

export const ValhallaRouterLive = ValhallaRouter.make(
  Effect.map(ValhallaContainer, (container) =>
    Effect.succeed<ValhallaRouterShape>({
      send: (path, body) =>
        Effect.gen(function* () {
          yield* container.start({ enableInternet: false });
          yield* container.setInactivityTimeout(VALHALLA_INACTIVITY_MS);
          const port = yield* container.getTcpPort(VALHALLA_PORT);
          const response = yield* port.fetch(requestOf(path, body));
          const json = yield* response.json;
          return { status: response.status, body: json };
        }).pipe(
          Effect.mapError(
            (error) =>
              new ValhallaUnavailable({
                message: `Valhalla container ${path} failed: ${errorMessage(error)}`,
              }),
          ),
        ),
    }),
  ),
);

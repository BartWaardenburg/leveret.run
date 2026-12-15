import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { apiRoutes } from "./http/routes.ts";

/**
 * The API Worker. It serves the `LeveretApi` of `@leveret/contract`.
 * Alchemy loads the Worker from the default export of this module.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.succeed({
    fetch: apiRoutes.pipe(Layer.provide([HttpPlatform.layer, Etag.layer]), HttpRouter.toHttpEffect),
  }),
) {}

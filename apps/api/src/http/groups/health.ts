/** Handlers for the `health` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";

/** The handlers of the `health` group. */
export const healthHandlers: Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "health">,
  never,
  RequestDecoding
> = HttpApiBuilder.group(LeveretApi, "health", (group) =>
  group.handle("health", () => Effect.succeed({ status: "ok" as const })),
);

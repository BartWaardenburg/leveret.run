/** Handlers for the `prediction` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { toPredictionDocument } from "../../prediction/document.ts";
import type { ApiBackend } from "../backend.ts";
import { requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `prediction` group. */
export const makePredictionHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "prediction">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "prediction", (group) =>
    group.handle("get", () =>
      Effect.gen(function* () {
        const session = yield* requireFullSession;
        const nowMs = yield* Clock.currentTimeMillis;
        return toPredictionDocument(yield* backend.getPrediction(session.userId, nowMs));
      }),
    ),
  );

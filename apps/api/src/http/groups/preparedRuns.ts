/** Handlers for the `preparedRuns` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import { CurrentSession, type SessionAuth } from "@leveret/contract/Auth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { preparedRunSet } from "../../plan/prepared.ts";
import type { ApiBackend } from "../backend.ts";

/** The handlers of the `preparedRuns` group. */
export const makePreparedRunsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "preparedRuns">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "preparedRuns", (group) =>
    group.handle("list", () =>
      Effect.gen(function* () {
        const session = yield* CurrentSession;
        const nowMs = yield* Clock.currentTimeMillis;
        const source = yield* backend.plan.getPreparedSource(session.userId, nowMs);
        return yield* preparedRunSet(source, nowMs);
      }),
    ),
  );

/** Handlers for the `plan` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { BadRequestError } from "@leveret/contract/Errors";
import { PLAN_DOCUMENT_VERSION } from "@leveret/contract/Plan";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import { generateRunnerPlan } from "../../plan/service.ts";
import type { ApiBackend } from "../backend.ts";
import { planInputProblem } from "../documents.ts";
import { planConflict, requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `plan` group. */
export const makePlanHandlers = (
  backend: ApiBackend,
): Layer.Layer<HttpApiGroup.Service<"LeveretApi", "plan">, never, RequestDecoding | SessionAuth> =>
  HttpApiBuilder.group(LeveretApi, "plan", (group) =>
    group
      .handle("get", () =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const plan = yield* backend.getPlan(session.userId);
          return {
            version: PLAN_DOCUMENT_VERSION,
            plan,
          };
        }),
      )
      .handle("put", ({ payload }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const problem = planInputProblem(payload);
          if (problem !== null) {
            return yield* new BadRequestError({ message: problem });
          }
          const nowMs = yield* Clock.currentTimeMillis;
          const plan = yield* backend
            .putPlan(session.userId, payload, nowMs)
            .pipe(Effect.catchTag("@leveret/api/PlanWriteError", planConflict));
          return {
            version: PLAN_DOCUMENT_VERSION,
            plan,
          };
        }),
      )
      .handle("generate", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          generateRunnerPlan(backend.plan, session.userId, payload.applyToken).pipe(
            Effect.catchTag("@leveret/api/PlanWriteError", planConflict),
          ),
        ),
      ),
  );

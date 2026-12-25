/** Handlers for the `scheduledRuns` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import {
  applyBatch,
  removeScheduledRun,
  scheduledRunList,
  scheduleRun,
} from "../../plan/service.ts";
import type { ApiBackend } from "../backend.ts";
import { planReadFailure, planWriteFailure, requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `scheduledRuns` group. */
export const makeScheduledRunsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "scheduledRuns">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "scheduledRuns", (group) =>
    group
      .handle("list", ({ query }) =>
        Effect.flatMap(requireFullSession, (session) =>
          scheduledRunList(backend.plan, session.userId, query).pipe(
            Effect.mapError(planReadFailure),
          ),
        ),
      )
      .handle("put", ({ params, payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          scheduleRun(backend.plan, session.userId, params.scheduledRunId, payload).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
      )
      .handle("remove", ({ params, query }) =>
        Effect.flatMap(requireFullSession, (session) =>
          removeScheduledRun(
            backend.plan,
            session.userId,
            params.scheduledRunId,
            query.baseRevision,
          ).pipe(Effect.mapError(planWriteFailure)),
        ),
      )
      .handle("batch", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          applyBatch(backend.plan, session.userId, payload.operations).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
      ),
  );

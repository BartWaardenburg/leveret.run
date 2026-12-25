/** Handlers for the `workouts` API group. */
import { LeveretApi, type RequestDecoding } from "@leveret/contract/Api";
import type { SessionAuth } from "@leveret/contract/Auth";
import { NotFoundError } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import type * as Layer from "effect/Layer";
import {
  removeWorkout,
  saveWorkout,
  suggestWorkouts,
  workoutCatalogue,
  workoutList,
} from "../../plan/service.ts";
import type { ApiBackend } from "../backend.ts";
import { planReadFailure, planWriteFailure, requireFullSession } from "../handlerSupport.ts";

/** The handlers of the `workouts` group. */
export const makeWorkoutsHandlers = (
  backend: ApiBackend,
): Layer.Layer<
  HttpApiGroup.Service<"LeveretApi", "workouts">,
  never,
  RequestDecoding | SessionAuth
> =>
  HttpApiBuilder.group(LeveretApi, "workouts", (group) =>
    group
      .handle("list", () =>
        Effect.flatMap(requireFullSession, (session) => workoutList(backend.plan, session.userId)),
      )
      .handle("catalogue", () =>
        Effect.flatMap(requireFullSession, (session) =>
          workoutCatalogue(backend.plan, session.userId),
        ),
      )
      .handle("today", ({ payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          suggestWorkouts(backend.plan, session.userId, payload.date).pipe(
            Effect.mapError(planReadFailure),
          ),
        ),
      )
      .handle("put", ({ params, payload }) =>
        Effect.flatMap(requireFullSession, (session) =>
          saveWorkout(backend.plan, session.userId, params.workoutId, payload).pipe(
            Effect.mapError(planWriteFailure),
          ),
        ),
      )
      .handle("remove", ({ params, query }) =>
        Effect.gen(function* () {
          const session = yield* requireFullSession;
          const deleted = yield* removeWorkout(
            backend.plan,
            session.userId,
            params.workoutId,
            query.baseRevision,
          ).pipe(Effect.mapError(planWriteFailure));
          if (deleted === null) {
            return yield* new NotFoundError({ message: `Workout ${params.workoutId} not found.` });
          }
          return deleted;
        }),
      ),
  );

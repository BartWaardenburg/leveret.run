/** Synthetic workouts, plan writes and API calls for the plan tests. */
import type { PutScheduledRunRequest } from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import type { PutWorkoutRequest } from "@leveret/contract/Workouts";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { makeApiRoutes } from "../../src/http/routes.ts";
import type { UserStoreSql } from "../../src/userStore/schema.ts";
import { makeSqliteBackend, openMemoryStore } from "./userStore.ts";

/** A workout with `count` repeats of 4 minutes at critical power. */
export const repeatWorkout = (id: string, count: number, name = "Mine"): Workout => ({
  version: 1,
  id,
  name,
  family: "reps",
  elements: [
    {
      type: "repeat",
      count,
      steps: [
        {
          type: "step",
          kind: "work",
          name: "Threshold",
          end: { type: "seconds", seconds: 240 },
          target: { type: "percentCp", lowPct: 100, highPct: 100 },
        },
        {
          type: "step",
          kind: "recovery",
          name: "Recovery",
          end: { type: "seconds", seconds: 120 },
          target: { type: "none" },
        },
      ],
    },
  ],
});

export const workoutRequest = (
  workout: Workout,
  baseRevision: number | null,
  autoName = false,
): PutWorkoutRequest => ({ workout, autoName, baseRevision });

/** A planned run of the saved workout `w-1` without a route. */
export const runRequest = (
  date: string,
  baseRevision: number | null,
  overrides: Partial<PutScheduledRunRequest> = {},
): PutScheduledRunRequest => ({
  date,
  source: { type: "saved", workoutId: "w-1" },
  routeId: null,
  status: "planned",
  baseRevision,
  ...overrides,
});

interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

type ApiCall = (
  token: string,
  method: string,
  path: string,
  body?: unknown,
) => Effect.Effect<ApiReply>;

const Json = Schema.fromJsonString(Schema.Unknown);

/** The API on one in-memory store for each of `user-1` and `user-2`. */
export const openPlanApi: Effect.Effect<
  { readonly call: ApiCall; readonly sql: UserStoreSql; readonly otherSql: UserStoreSql },
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const sql = yield* openMemoryStore;
  const otherSql = yield* openMemoryStore;
  const backend = makeSqliteBackend((userId) => (userId === "user-1" ? sql : otherSql));
  const app = HttpRouter.toWebHandler(
    makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(app.dispose));
  const call: ApiCall = (token, method, path, body) =>
    Effect.gen(function* () {
      const text =
        body === undefined ? null : yield* Effect.orDie(Schema.encodeUnknownEffect(Json)(body));
      const response = yield* Effect.promise(() =>
        app.handler(
          new Request(`http://localhost${path}`, {
            method,
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: text,
          }),
        ),
      );
      const answer = yield* Effect.promise(() => response.text());
      return {
        status: response.status,
        body: answer === "" ? null : yield* Effect.orDie(Schema.decodeEffect(Json)(answer)),
      };
    });
  return { call, sql, otherSql };
});

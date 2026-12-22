/** Synthetic workouts, plan writes and API calls for the plan tests. */
import type { PutScheduledRunRequest } from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import type { PutWorkoutRequest } from "@leveret/contract/Workouts";
import type { PredictionModel } from "@leveret/models/Prediction";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { makeApiRoutes } from "../../src/http/routes.ts";
import type { ApiBackend } from "../../src/http/routes.ts";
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

/** The revision key of a write. `null` creates, so the request has no key. */
const baseOf = (baseRevision: number | null): { readonly baseRevision?: number } =>
  baseRevision === null ? {} : { baseRevision };

export const workoutRequest = (
  workout: Workout,
  baseRevision: number | null,
  autoName = false,
): PutWorkoutRequest => ({ workout, autoName, ...baseOf(baseRevision) });

/** A planned run of the saved workout `w-1` without a route. */
export const runRequest = (
  date: string,
  baseRevision: number | null,
  overrides: Partial<PutScheduledRunRequest> = {},
): PutScheduledRunRequest => ({
  date,
  source: { type: "saved", workoutId: "w-1" },
  status: "planned",
  ...baseOf(baseRevision),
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

/** A clock that always gives one moment. */
export const clockAt = (nowMs: number): Clock.Clock => ({
  currentTimeMillisUnsafe: () => nowMs,
  currentTimeMillis: Effect.succeed(nowMs),
  currentTimeNanosUnsafe: () => BigInt(nowMs) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(nowMs) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => BigInt(nowMs) * 1_000_000n,
  monotonicTimeNanos: Effect.succeed(BigInt(nowMs) * 1_000_000n),
  sleep: () => Effect.void,
});

interface PlanApi {
  readonly call: ApiCall;
  /** The answer of a GET without a read of its body. */
  readonly open: (token: string, path: string) => Effect.Effect<Response>;
  readonly sql: UserStoreSql;
  readonly otherSql: UserStoreSql;
}

/** What a test puts between the API and its stores. */
interface PlanApiOptions {
  readonly middleware?: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Replaces the store that the API uses for `user-1`. The test keeps the plain one. */
  readonly wrapSql?: (sql: UserStoreSql) => UserStoreSql;
  /** Replaces parts of the backend. */
  readonly adapt?: (backend: ApiBackend, sql: UserStoreSql) => ApiBackend;
  /** The object store of the backend. */
  readonly objects?: Map<string, Uint8Array>;
  /** The prediction model of the backend. */
  readonly model?: PredictionModel;
}

/** The API on in-memory stores with something in between. */
export const openPlanApiWith = Effect.fnUntraced(function* ({
  adapt = identity,
  middleware = identity,
  model,
  objects,
  wrapSql = identity,
}: PlanApiOptions): Effect.fn.Return<PlanApi, never, Scope.Scope> {
  const sql = yield* openMemoryStore;
  const apiSql = wrapSql(sql);
  const otherSql = yield* openMemoryStore;
  const backend = adapt(
    makeSqliteBackend(
      (userId) => (userId === "user-1" ? apiSql : otherSql),
      undefined,
      undefined,
      objects,
      model,
    ),
    sql,
  );
  const app = HttpRouter.toWebHandler(
    makeApiRoutes(backend).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true, middleware },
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
  const open: PlanApi["open"] = (token, path) =>
    Effect.promise(() =>
      app.handler(
        new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
      ),
    );
  return { call, open, sql, otherSql };
});

/** The API on one in-memory store for each of `user-1` and `user-2`. */
export const openPlanApi: Effect.Effect<PlanApi, never, Scope.Scope> = openPlanApiWith({});

/** The same API at one moment, so each answer is the same in each run. */
export const openPlanApiAt = (nowMs: number): Effect.Effect<PlanApi, never, Scope.Scope> =>
  openPlanApiWith({ middleware: Effect.provideService(Clock.Clock, clockAt(nowMs)) });

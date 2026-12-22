/**
 * Internal test-lane routes for verifying D1 accounts database bindings and
 * the per-user Durable Object SQLite migration spike in local workerd.
 * Mounted only when `USER_STORE_TEST_HOOKS=1` in a test lane.
 */
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { InternalError } from "@leveret/contract/Errors";
import type { AccountPurgeReport } from "../account/purge.ts";
import {
  LATEST_SCHEMA_VERSION,
  MigrateInput,
  type MigrateResult,
  PutPlannedRunInput,
  PutWorkoutInput,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSnapshot,
  type WriteResult,
} from "../userStore/schema.ts";

/** Backend callbacks connecting test HTTP routes to D1 and `UserStore` bindings. */
export interface UserStoreTestBackend {
  readonly pingAccountsDb: Effect.Effect<{ readonly userCount: number }, UserStoreError>;
  readonly migrate: (
    userId: string,
    targetVersion: number,
  ) => Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError>;
  readonly putWorkout: (
    userId: string,
    input: PutWorkoutInput,
  ) => Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError>;
  readonly putPlannedRun: (
    userId: string,
    input: PutPlannedRunInput,
  ) => Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError>;
  readonly snapshot: (
    userId: string,
    targetVersion: number,
  ) => Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError>;
}

const parseTargetVersionParam = (raw: string | null): number => {
  if (raw === null || raw === "") {
    return LATEST_SCHEMA_VERSION;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : LATEST_SCHEMA_VERSION;
};

const jsonOk = (body: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body).pipe(Effect.orDie);

const jsonError = (
  status: number,
  message: string,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json({ error: message }, { status }).pipe(Effect.orDie);

const readUserId = (params: Readonly<Record<string, string | undefined>>): Option.Option<string> =>
  params["userId"] === undefined || params["userId"] === ""
    ? Option.none()
    : Option.some(params["userId"]);

const postUserStoreJson = <S extends Schema.Decoder<unknown, never>, A, E>(
  path: `/${string}`,
  schema: S,
  handle: (userId: string, body: S["Type"]) => Effect.Effect<A, E>,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpRouter.add(
    "POST",
    path,
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const userId = readUserId(params);
      if (Option.isNone(userId)) {
        return yield* jsonError(400, "Missing userId.");
      }
      const body = yield* HttpServerRequest.schemaBodyJson(schema);
      const result = yield* handle(userId.value, body);
      return yield* jsonOk(result);
    }).pipe(Effect.catch((error) => jsonError(400, String(error)))),
  );

export const userStoreTestRoutes = (
  backend: UserStoreTestBackend,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/internal/test/accounts/ping",
      Effect.gen(function* () {
        const result = yield* backend.pingAccountsDb;
        return yield* jsonOk(result);
      }).pipe(Effect.catch((error) => jsonError(500, String(error)))),
    ),
    postUserStoreJson("/internal/test/user-store/:userId/migrate", MigrateInput, (userId, body) =>
      backend.migrate(userId, body.targetVersion ?? LATEST_SCHEMA_VERSION),
    ),
    postUserStoreJson(
      "/internal/test/user-store/:userId/workouts",
      PutWorkoutInput,
      (userId, body) => backend.putWorkout(userId, body),
    ),
    postUserStoreJson(
      "/internal/test/user-store/:userId/planned-runs",
      PutPlannedRunInput,
      (userId, body) => backend.putPlannedRun(userId, body),
    ),
    HttpRouter.add(
      "GET",
      "/internal/test/user-store/:userId/snapshot",
      Effect.gen(function* () {
        const params = yield* HttpRouter.params;
        const userId = readUserId(params);
        if (Option.isNone(userId)) {
          return yield* jsonError(400, "Missing userId.");
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const targetVersion = Option.match(HttpServerRequest.toURL(request), {
          onNone: () => LATEST_SCHEMA_VERSION,
          onSome: (url) => parseTargetVersionParam(url.searchParams.get("targetVersion")),
        });
        const result = yield* backend.snapshot(userId.value, targetVersion);
        return yield* jsonOk(result);
      }).pipe(Effect.catch((error) => jsonError(400, String(error)))),
    ),
  );

const PurgeInput = Schema.Struct({ nowMs: Schema.Finite });

/**
 * Runs the account purge of the hourly cron at the given moment, so a stack
 * test can move the clock past the grace period.
 */
export const accountPurgeTestRoute = (
  run: (nowMs: number) => Effect.Effect<AccountPurgeReport, InternalError>,
): Layer.Layer<never, never, HttpRouter.HttpRouter> =>
  HttpRouter.add(
    "POST",
    "/internal/test/account-purge",
    Effect.gen(function* () {
      const body = yield* HttpServerRequest.schemaBodyJson(PurgeInput);
      const report = yield* run(body.nowMs);
      return yield* jsonOk(report);
    }).pipe(Effect.catch((error) => jsonError(500, String(error)))),
  );

/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and its middleware.
 */
import { LeveretApi } from "@leveret/contract/Api";
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import { AccountsStoreError } from "../auth/store.ts";
import { noMapTiles } from "../maps/backend.ts";
import { makeRouteService } from "../routing/service.ts";
import { noWeather } from "../weather/WeatherKit.ts";
import { requestDecodingLayer } from "./requestDecoding.ts";
import { makeSessionAuthLayer } from "./sessionAuth.ts";
import type { ApiBackend } from "./backend.ts";
import { bodyLimitLayer } from "./bodyLimit.ts";
import { clientAddressKey } from "./clientAddress.ts";
import { makeAccountHandlers } from "./groups/account.ts";
import { makeAuthHandlers } from "./groups/auth.ts";
import { makeFitnessHandlers } from "./groups/fitness.ts";
import { healthHandlers } from "./groups/health.ts";
import { makeImportsHandlers } from "./groups/imports.ts";
import { makeMapHandlers } from "./groups/map.ts";
import { makePlanHandlers } from "./groups/plan.ts";
import { makePredictionHandlers } from "./groups/prediction.ts";
import { makePreparedRunsHandlers } from "./groups/preparedRuns.ts";
import { makeRecordsHandlers } from "./groups/records.ts";
import { makeRoutesHandlers } from "./groups/routes.ts";
import { makeRunsHandlers } from "./groups/runs.ts";
import { makeScheduledRunsHandlers } from "./groups/scheduledRuns.ts";
import { makeSettingsHandlers } from "./groups/settings.ts";
import { makeShoesHandlers } from "./groups/shoes.ts";
import { makeStretchesHandlers } from "./groups/stretches.ts";
import { makeWorkoutsHandlers } from "./groups/workouts.ts";

export type { ApiBackend } from "./backend.ts";

/** Builds the complete `LeveretApi` router layer wired to `backend`. */
export const makeApiRoutes = (
  backend: ApiBackend,
): Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> => {
  const sessionAuthLayer = makeSessionAuthLayer(backend.auth);

  /** Counts the request of a caller without a session against the limit of its address. */
  const limitSignIn = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ headers }) =>
    backend.auth.limitSignIn(clientAddressKey(headers)),
  );

  const authHandlers = makeAuthHandlers(backend, limitSignIn);

  const importsHandlers = makeImportsHandlers(backend);

  const runsHandlers = makeRunsHandlers(backend);

  const preparedRunsHandlers = makePreparedRunsHandlers(backend);

  const workoutsHandlers = makeWorkoutsHandlers(backend);

  const scheduledRunsHandlers = makeScheduledRunsHandlers(backend);

  const fitnessHandlers = makeFitnessHandlers(backend);

  const predictionHandlers = makePredictionHandlers(backend);

  const recordsHandlers = makeRecordsHandlers(backend);

  const shoesHandlers = makeShoesHandlers(backend);

  const routesHandlers = makeRoutesHandlers(backend);

  const mapHandlers = makeMapHandlers(backend);

  const stretchesHandlers = makeStretchesHandlers(backend);

  const settingsHandlers = makeSettingsHandlers(backend);

  const planHandlers = makePlanHandlers(backend);

  const accountHandlers = makeAccountHandlers(backend);

  return HttpApiBuilder.layer(LeveretApi).pipe(
    Layer.provide([
      healthHandlers,
      authHandlers,
      importsHandlers,
      runsHandlers,
      preparedRunsHandlers,
      workoutsHandlers,
      scheduledRunsHandlers,
      fitnessHandlers,
      predictionHandlers,
      recordsHandlers,
      shoesHandlers,
      routesHandlers,
      mapHandlers,
      stretchesHandlers,
      settingsHandlers,
      planHandlers,
      accountHandlers,
    ]),
    Layer.provide([sessionAuthLayer, requestDecodingLayer]),
    Layer.merge(bodyLimitLayer),
  );
};

const planNotConfigured = Effect.fail(
  new InternalError({ message: "UserStore backend not configured." }),
);

const unauthenticatedBackend: ApiBackend = {
  plan: {
    listWorkouts: () => planNotConfigured,
    putWorkout: () => planNotConfigured,
    deleteWorkout: () => planNotConfigured,
    listScheduledRuns: () => planNotConfigured,
    applyScheduledRuns: () => planNotConfigured,
    getPlanContext: () => planNotConfigured,
    getPreparedSource: () => planNotConfigured,
    generatePlan: () => planNotConfigured,
    suggestForDay: () => planNotConfigured,
  },
  auth: {
    secureCookie: false,
    limitSignIn: () => Effect.void,
    beginRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeRegister: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginLogin: Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeLogin: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    verifySessionToken: () =>
      Effect.fail(new Unauthorized({ message: "Missing or invalid session." })),
    beginCheck: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeCheck: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listPasskeys: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    beginAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    completeAddPasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    renamePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    removePasskey: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    logoutSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    createWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    claimWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    pollWatchCode: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    listSessions: () => Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeSession: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
    revokeNonCurrentSessionsForDeletion: () =>
      Effect.fail(new InternalError({ message: "Auth backend not configured." })),
  },
  putRunObjectCreateOnly: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  deleteRunObject: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  openUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  releaseUpload: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  forgetFiles: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getImportRunId: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  recordWatchRecording: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRuns: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecordingHash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunDocument: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunComparison: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjects: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRunObjectSizes: () =>
    Effect.fail(new InternalError({ message: "RunSamples backend not configured." })),
  getExportSource: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  trashRun: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getDeleteEffect: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRunTrash: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  restoreDeletedRun: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  dropExpiredRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getFitnessReport: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPrediction: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getRecords: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listShoes: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateShoe: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listRoutes: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteRoute: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listStretches: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  createStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  deleteStretch: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  listZoneFillRuns: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateSettings: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  updateRunMetrics: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  putPlan: () => Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  getAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setAccountDeletion: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  setRunWeather: () =>
    Effect.fail(new InternalError({ message: "UserStore backend not configured." })),
  accountsSql: {
    query: () =>
      Effect.fail(new AccountsStoreError({ operation: "query", message: "Not configured." })),
    execute: () =>
      Effect.fail(new AccountsStoreError({ operation: "execute", message: "Not configured." })),
    batch: () =>
      Effect.fail(new AccountsStoreError({ operation: "batch", message: "Not configured." })),
  },
  mcpTokens: {
    list: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    create: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revoke: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    revokeAll: () => Effect.fail(new InternalError({ message: "MCP tokens not configured." })),
    verify: () => Effect.succeed(null),
    recordCall: () => Effect.void,
  },
  weather: noWeather,
  tiles: noMapTiles,
  routing: makeRouteService({ valhalla: null }),
};

/** Default API routes layer for unit tests exercising public endpoints and 401 checks. */
export const apiRoutes: Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | HttpPlatform.HttpPlatform
  | Etag.Generator
  | FileSystem.FileSystem
  | Path.Path
> = makeApiRoutes(unauthenticatedBackend);

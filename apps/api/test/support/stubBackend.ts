/** Default unauthenticated API routes layer for unit tests of public endpoints and 401 checks. */
import { InternalError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import type * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import { AccountsStoreError } from "../../src/auth/store.ts";
import type { ApiBackend } from "../../src/http/backend.ts";
import { makeApiRoutes } from "../../src/http/routes.ts";
import { noMapTiles } from "../../src/maps/backend.ts";
import { noRoutePack } from "../../src/maps/routePack/service.ts";
import { makeRouteService } from "../../src/routing/service.ts";
import { noWeather } from "../../src/weather/WeatherKit.ts";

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
  routePack: noRoutePack,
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

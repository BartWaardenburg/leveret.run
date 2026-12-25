/**
 * The routes of the API Worker: the `LeveretApi` of `@leveret/contract` with
 * its handlers and its middleware.
 */
import { LeveretApi } from "@leveret/contract/Api";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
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
import { requestDecodingLayer } from "./requestDecoding.ts";
import { makePageUserLayer, makeSessionAuthLayer } from "./sessionAuth.ts";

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
    Layer.merge(makePageUserLayer(backend.auth)),
  );
};

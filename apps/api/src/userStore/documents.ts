/**
 * The reads of a document that names rows of more than one table. Each one
 * reads its rows in one transaction, so no write lands between them and the
 * document never contradicts itself.
 */
import * as Effect from "effect/Effect";
import { getSettings, listRoutes, listShoes, listStretches } from "./entities.ts";
import { getPlan } from "./plan.ts";
import { PREDICTION_MODEL, type PredictionModel } from "@leveret/models/Prediction";
import { getPredictionEffect, listPredictions } from "./predictions.ts";
import type {
  ExportSource,
  RunDocumentSource,
  StoredRunMetricsUpdate,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSql,
} from "./schema.ts";
import { getPlannedForRun, listScheduledRuns } from "./scheduledRuns.ts";
import { applyRunMetricsUpdate, getRun, listRuns } from "./store.ts";
import { listWorkouts } from "./workouts.ts";

/** Reads a run with its scheduled run and its effect on the prediction, or `null` for an unknown run. */
export const getRunDocument = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  nowMs: number,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<RunDocumentSource | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const run = yield* getRun(sql, runId);
      return run === null
        ? null
        : {
            run,
            planned: yield* getPlannedForRun(sql, runId, nowMs),
            predictionEffect: yield* getPredictionEffect(sql, runId, model),
          };
    }),
  );

/** Writes the metrics of a trim or a restore, and reads the document of the run. */
export const updateRunMetrics = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  update: StoredRunMetricsUpdate,
  nowMs: number,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<RunDocumentSource | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.andThen(
      applyRunMetricsUpdate(sql, runId, update),
      getRunDocument(sql, runId, nowMs, model),
    ),
  );

/** Reads the data of the account export. */
export const getExportSource = <R>(
  sql: UserStoreSql<R>,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<ExportSource, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.all({
      settings: getSettings(sql),
      shoes: listShoes(sql),
      routes: listRoutes(sql),
      stretches: listStretches(sql),
      plan: getPlan(sql),
      runs: listRuns(sql),
      workouts: listWorkouts(sql, true),
      scheduledRuns: listScheduledRuns(sql, null),
      predictions: listPredictions(sql, model),
    }),
  );

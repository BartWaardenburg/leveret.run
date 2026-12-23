/**
 * The reads of a document that names rows of more than one table. Each one
 * reads its rows in one transaction, so no write lands between them and the
 * document never contradicts itself.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { getSettings, listRoutes, listShoes } from "./entities.ts";
import { listStretches } from "./stretches.ts";
import { getExportedPlan } from "./plan.ts";
import { PREDICTION_MODEL, type PredictionModel } from "@leveret/models/Prediction";
import { getPredictionEffect, updatePredictions } from "./predictions.ts";
import { readExportRows } from "./exportRows.ts";
import { listRunObjects } from "./runObjects.ts";
import type {
  ExportSource,
  PlanWriteError,
  RunDocumentSource,
  StoredList,
  StoredRunMetricsUpdate,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSql,
} from "./schema.ts";
import { getPlannedForRun, listScheduledRuns } from "./scheduledRuns.ts";
import { applyRunMetricsUpdate, getRun, listRuns, orLogged } from "./store.ts";
import { listTrashedRuns } from "./trash.ts";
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

/**
 * Writes the metrics of a trim or a restore, and reads the document of the run.
 * `baseChangeSeq` is the number of the run that the client saw, or `null` without one.
 */
export const updateRunMetrics = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  update: StoredRunMetricsUpdate,
  baseChangeSeq: number | null,
  nowMs: number,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<
  RunDocumentSource | null,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.andThen(
      applyRunMetricsUpdate(sql, runId, update, baseChangeSeq ?? undefined),
      getRunDocument(sql, runId, nowMs, model),
    ),
  );

/** A table with one row as a list of at most one item. */
const singleRow = <A, R>(
  read: Effect.Effect<A | null, UserStoreError | UserStoreMigrationError, R>,
): Effect.Effect<StoredList<A>, UserStoreMigrationError, R> =>
  Effect.map(
    orLogged(read),
    Option.match({
      onNone: () => ({ items: [], unreadableIds: ["1"] }),
      onSome: (value) => ({ items: value === null ? [] : [value], unreadableIds: [] }),
    }),
  );

/**
 * Reads the data of the account export. A row that does not read is not in
 * its list, and the list names it.
 */
export const getExportSource = <R>(
  sql: UserStoreSql<R>,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<ExportSource, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* updatePredictions(sql, model);
      return {
        rows: yield* readExportRows(sql),
        trashedRuns: yield* listTrashedRuns(sql, yield* Clock.currentTimeMillis),
        plan: yield* singleRow(getExportedPlan(sql)),
        runs: yield* listRuns(sql),
        objects: yield* listRunObjects(sql),
        settings: yield* singleRow(getSettings(sql)),
        shoes: yield* listShoes(sql),
        routes: yield* listRoutes(sql),
        stretches: yield* listStretches(sql),
        workouts: yield* listWorkouts(sql, true),
        scheduledRuns: yield* listScheduledRuns(sql, null),
      };
    }),
  );

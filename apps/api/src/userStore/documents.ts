/**
 * The reads of a document that names rows of more than one table. Each one
 * reads its rows in one transaction, so no write lands between them and the
 * document never contradicts itself.
 */
import { CpMode } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { getSettings, listRoutes, listShoes, listStretches } from "./entities.ts";
import { getPlan } from "./plan.ts";
import { PREDICTION_MODEL, type PredictionModel } from "@leveret/models/Prediction";
import { getPredictionEffect, listPredictions, readStoredPredictions } from "./predictions.ts";
import { type ExportRows, type ItemTable, readExportRows } from "./exportRows.ts";
import { listRunObjects } from "./runObjects.ts";
import type {
  ExportSource,
  RunDocumentSource,
  StoredPlan,
  StoredRun,
  StoredRunMetricsUpdate,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSql,
} from "./schema.ts";
import { getPlannedForRun, listScheduledRuns } from "./scheduledRuns.ts";
import { applyRunMetricsUpdate, getRun, listRuns, migrateStore } from "./store.ts";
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

/** The value of a single row, or `null` for a row that does not read. The log names the read, without stored data. */
const orNull = <A, R>(
  read: Effect.Effect<A, UserStoreError | UserStoreMigrationError, R>,
): Effect.Effect<A | null, UserStoreMigrationError, R> =>
  Effect.catchTag(read, "@leveret/api/UserStoreError", ({ operation }) =>
    Effect.as(Effect.logError("The export could not read a row", { operation }), null),
  );

/** Tells if each stored row that the prediction model reads is in the export. */
const canPredict = (
  rows: ExportRows,
  runs: ReadonlyArray<StoredRun>,
  plan: StoredPlan | null,
): boolean => {
  const stored = (table: ItemTable): number =>
    Arr.findFirst(rows.tableIds, (entry) => entry.table === table).pipe(
      Option.match({ onNone: () => 0, onSome: ({ ids }) => ids.length }),
    );
  return (
    stored("runs") === runs.length &&
    stored("training_plan") === (plan === null ? 0 : 1) &&
    Arr.every(rows.criticalPowerSettings, (row) => Schema.is(CpMode)(row.cp_mode))
  );
};

/**
 * Reads the data of the account export. A row that does not read is not in
 * its list, and `rows.tableIds` still has its identifier.
 */
export const getExportSource = <R>(
  sql: UserStoreSql<R>,
  model: PredictionModel = PREDICTION_MODEL,
): Effect.Effect<ExportSource, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql);
      const rows = yield* readExportRows(sql);
      const plan = yield* orNull(getPlan(sql));
      const runs = yield* listRuns(sql);
      return {
        rows,
        plan,
        runs,
        objects: yield* listRunObjects(sql),
        settings: yield* orNull(getSettings(sql)),
        shoes: yield* listShoes(sql),
        routes: yield* listRoutes(sql),
        stretches: yield* listStretches(sql),
        workouts: yield* listWorkouts(sql, true),
        scheduledRuns: yield* listScheduledRuns(sql, null),
        predictions: canPredict(rows, runs, plan)
          ? yield* listPredictions(sql, model)
          : yield* readStoredPredictions(sql),
      };
    }),
  );

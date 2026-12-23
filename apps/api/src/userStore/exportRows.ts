/**
 * The rows that only the account export reads. Each row passes the contract
 * here or leaves its list, and the list then has the identifier of the row.
 */
import {
  ExportedCriticalPower,
  ExportedCriticalPowerSetting,
  ExportedPrediction,
  ExportedRemovedRun,
} from "@leveret/contract/AccountExport";
import type { BestEffortRecord } from "@leveret/contract/Records";
import type { RunStepResult } from "@leveret/contract/Runs";
import type { StretchAttempt } from "@leveret/contract/Stretches";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { usableCpWatts } from "../plan/effectiveCp.ts";
import { decodeBestEffort } from "./entities.ts";
import { decodeStretchAttempt } from "./stretches.ts";
import {
  decodeRow,
  type SqlRow,
  type StoredList,
  type UserStoreError,
  type UserStoreSql,
} from "./schema.ts";
import { decodeScheduledRun } from "./scheduledRuns.ts";
import { decodeStepResult, readableList } from "./store.ts";

/** A row that the export shows inside the item of another table. */
export interface ChildRow<A> {
  readonly id: string;
  /** The identifier of the run or the stretch that shows the row. */
  readonly parentId: string;
  readonly value: A;
}

/** The columns of a run that no other document shows. */
const RunColumns = Schema.Struct({
  id: Schema.String,
  load_base: Schema.NullOr(Schema.Finite),
  race_choice: Schema.NullOr(Schema.String),
});

const WorkoutColumns = Schema.Struct({
  id: Schema.String,
  created_at: Schema.Finite,
  deleted_at: Schema.NullOr(Schema.Finite),
});

const ScheduledRunColumns = Schema.Struct({
  id: Schema.String,
  created_at: Schema.Finite,
  plan_slot: Schema.NullOr(Schema.String),
});

const StretchColumns = Schema.Struct({
  id: Schema.String,
  line: Schema.NullOr(Schema.String),
  source_run_id: Schema.NullOr(Schema.String),
  source_start_sec: Schema.NullOr(Schema.Finite),
  source_end_sec: Schema.NullOr(Schema.Finite),
});

/** The rows that only the export reads. */
export interface ExportRows {
  readonly stepResults: StoredList<ChildRow<RunStepResult>>;
  readonly bestPowers: StoredList<ChildRow<null>>;
  readonly bestEfforts: StoredList<ChildRow<BestEffortRecord>>;
  readonly stretchAttempts: StoredList<ChildRow<StretchAttempt>>;
  readonly criticalPower: StoredList<ExportedCriticalPower>;
  readonly criticalPowerSettings: StoredList<ExportedCriticalPowerSetting>;
  readonly predictions: StoredList<ExportedPrediction>;
  readonly runColumns: StoredList<typeof RunColumns.Type>;
  readonly stretchColumns: StoredList<typeof StretchColumns.Type>;
  readonly workoutColumns: StoredList<typeof WorkoutColumns.Type>;
  readonly scheduledRunColumns: StoredList<typeof ScheduledRunColumns.Type>;
  readonly removedRuns: StoredList<ExportedRemovedRun>;
}

/** The entries of an object without the ones that are `null`. */
const presentKeys = (
  values: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => Rec.filter(values, Predicate.isNotNull);

const decodeCriticalPower = (row: SqlRow): Effect.Effect<ExportedCriticalPower, UserStoreError> =>
  decodeRow(
    Schema.toType(ExportedCriticalPower),
    "export.criticalPower",
    presentKeys({
      date: row["date"],
      runId: row["run_id"],
      leveretCpWatts: row["leveret_cp_watts"],
      wPrimeJoules: row["w_prime_joules"],
      strydCpWatts: row["stryd_cp_watts"],
    }),
  );

/** A manual value outside the limits of a write counts as none, as in the settings. */
const decodeCriticalPowerSetting = (
  row: SqlRow,
): Effect.Effect<ExportedCriticalPowerSetting, UserStoreError> => {
  const manualCpWatts = row["manual_cp_watts"];
  return decodeRow(
    Schema.toType(ExportedCriticalPowerSetting),
    "export.criticalPowerSettings",
    presentKeys({
      date: row["date"],
      cpMode: row["cp_mode"],
      manualCpWatts: Predicate.isNumber(manualCpWatts)
        ? usableCpWatts(manualCpWatts)
        : manualCpWatts,
      manualCpSource: row["manual_cp_source"],
    }),
  );
};

const decodePrediction = (row: SqlRow): Effect.Effect<ExportedPrediction, UserStoreError> =>
  decodeRow(
    Schema.toType(ExportedPrediction),
    "export.predictions",
    presentKeys({
      date: row["date"],
      distanceM: row["distance_m"],
      runId: row["run_id"],
      // The store has 0 for a row without a run.
      startedAt: row["run_id"] === null ? null : row["started_at"],
      seconds: row["seconds"],
      lowSeconds: row["low_seconds"],
      highSeconds: row["high_seconds"],
      powerWatts: row["power_watts"],
      cpWatts: row["cp_watts"],
      cpSource: row["cp_source"],
      rangeSource: row["range_source"],
      riegelSeconds: row["riegel_seconds"],
      danielsSeconds: row["daniels_seconds"],
      modelVersion: row["model_version"],
    }),
  );

const RemovedRunColumns = Schema.Struct({
  ...ScheduledRunColumns.fields,
  removed_at: Schema.Finite,
});

const decodeRemovedRun = (raw: SqlRow): Effect.Effect<ExportedRemovedRun, UserStoreError> =>
  Effect.gen(function* () {
    const row = yield* decodeRow(RemovedRunColumns, "export.removedRuns", raw);
    return yield* decodeRow(Schema.toType(ExportedRemovedRun), "export.removedRun", {
      ...(yield* decodeScheduledRun(raw)),
      createdAt: row.created_at,
      ...(row.plan_slot === null ? {} : { planSlot: row.plan_slot }),
      removedAt: row.removed_at,
    });
  });

const RunIdRow = Schema.Struct({ id: Schema.String, run_id: Schema.String });

const StretchIdRow = Schema.Struct({ id: Schema.String, stretch_id: Schema.String });

const BestPowerRow = Schema.Struct({ ...RunIdRow.fields, watts: Schema.Finite });

/** Reads the rows of the export. It runs inside the transaction of the export. */
export const readExportRows = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ExportRows, UserStoreError, R> => {
  const read = <A>(
    query: string,
    decode: (row: SqlRow) => Effect.Effect<A, UserStoreError>,
  ): Effect.Effect<StoredList<A>, UserStoreError, R> =>
    Effect.flatMap(sql.exec(query), (rows) => readableList(rows, decode));
  const ofRun =
    <A>(decode: (row: SqlRow) => Effect.Effect<A, UserStoreError>) =>
    (raw: SqlRow): Effect.Effect<ChildRow<A>, UserStoreError> =>
      Effect.zipWith(
        decodeRow(RunIdRow, "export.runId", raw),
        decode(raw),
        ({ id, run_id: parentId }, value) => ({ id, parentId, value }),
      );
  return Effect.all({
    stepResults: read(
      "SELECT *, run_id || '/' || step_index AS id FROM run_step_results ORDER BY run_id, step_index",
      ofRun(decodeStepResult),
    ),
    bestPowers: read(
      "SELECT *, run_id || '/' || duration_sec AS id FROM run_best_powers",
      ofRun((raw) => Effect.as(decodeRow(BestPowerRow, "export.bestPowers", raw), null)),
    ),
    bestEfforts: read(
      "SELECT *, run_id || '/' || distance_m AS id FROM best_efforts ORDER BY run_id, distance_m",
      ofRun(decodeBestEffort),
    ),
    stretchAttempts: read("SELECT * FROM stretch_attempts", (raw) =>
      Effect.zipWith(
        decodeRow(StretchIdRow, "export.stretchId", raw),
        decodeStretchAttempt(raw),
        ({ id, stretch_id: parentId }, value) => ({ id, parentId, value }),
      ),
    ),
    criticalPower: read(
      "SELECT * FROM cp_history ORDER BY date, change_seq, rowid",
      decodeCriticalPower,
    ),
    criticalPowerSettings: read(
      "SELECT *, date AS id FROM cp_settings ORDER BY date",
      decodeCriticalPowerSetting,
    ),
    predictions: read(
      `SELECT *, date || '/' || distance_m || COALESCE('/' || run_id, '') AS id
       FROM predictions
       ORDER BY distance_m ASC, date ASC, started_at ASC, run_id ASC`,
      decodePrediction,
    ),
    runColumns: read("SELECT id, load_base, race_choice FROM runs", (row) =>
      decodeRow(RunColumns, "export.runs", row),
    ),
    stretchColumns: read(
      "SELECT id, line, source_run_id, source_start_sec, source_end_sec FROM stretches",
      (row) => decodeRow(StretchColumns, "export.stretches", row),
    ),
    workoutColumns: read("SELECT id, created_at, deleted_at FROM workouts", (row) =>
      decodeRow(WorkoutColumns, "export.workouts", row),
    ),
    scheduledRunColumns: read("SELECT id, created_at, plan_slot FROM scheduled_runs", (row) =>
      decodeRow(ScheduledRunColumns, "export.scheduledRuns", row),
    ),
    removedRuns: read(
      "SELECT * FROM removed_scheduled_runs ORDER BY date ASC, id ASC",
      decodeRemovedRun,
    ),
  });
};

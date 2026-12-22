/**
 * The rows that only the account export reads. An enumeration stays a plain
 * string here: the export checks each value against the contract and names a
 * row that does not pass, so one bad row never stops the export.
 */
import type { BestEffortRecord } from "@leveret/contract/Records";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlRow, UserStoreError, UserStoreSql } from "./schema.ts";
import { decodeRow } from "./store.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);

/** The tables with a row for each item of the export, and the expression of the identifier. */
const ITEM_TABLES = [
  { table: "runs", id: "id" },
  { table: "run_step_results", id: "run_id || '/' || step_index" },
  { table: "shoes", id: "id" },
  { table: "routes", id: "id" },
  { table: "stretches", id: "id" },
  { table: "workouts", id: "id" },
  { table: "scheduled_runs", id: "id" },
  { table: "training_plan", id: "CAST(id AS TEXT)" },
  { table: "user_settings", id: "CAST(id AS TEXT)" },
] as const;

/** A table whose rows the export compares with what it could read. */
export type ItemTable = (typeof ITEM_TABLES)[number]["table"];

/** The identifiers of all rows of a table, with the rows that do not read. */
interface TableIds {
  readonly table: ItemTable;
  readonly ids: ReadonlyArray<string>;
}

const IdRow = Schema.Struct({ id: Schema.String });

const EffortRow = Schema.Struct({
  run_id: Schema.String,
  distance_m: Schema.Finite,
  elapsed_seconds: Schema.Finite,
  date: Schema.String,
  avg_power: NullableFinite,
  avg_hr: NullableFinite,
});

const CriticalPowerRow = Schema.Struct({
  id: Schema.String,
  date: Schema.String,
  run_id: Schema.String,
  leveret_cp_watts: NullableFinite,
  w_prime_joules: NullableFinite,
  stryd_cp_watts: NullableFinite,
});

const CriticalPowerSettingRow = Schema.Struct({
  date: Schema.String,
  cp_mode: Schema.String,
  manual_cp_watts: NullableFinite,
});

/** A text value of a row, for example the race choice of a run. */
const TextRow = Schema.Struct({ id: Schema.String, value: Schema.String });

type TextRow = typeof TextRow.Type;

/** The rows that only the export reads. */
export interface ExportRows {
  readonly tableIds: ReadonlyArray<TableIds>;
  readonly bestEfforts: ReadonlyArray<BestEffortRecord>;
  readonly criticalPower: ReadonlyArray<typeof CriticalPowerRow.Type>;
  readonly criticalPowerSettings: ReadonlyArray<typeof CriticalPowerSettingRow.Type>;
  readonly raceChoices: ReadonlyArray<TextRow>;
  readonly routePreferences: ReadonlyArray<TextRow>;
}

/** Reads the rows of the export. It runs inside the transaction of the export. */
export const readExportRows = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ExportRows, UserStoreError, R> => {
  const read = <A>(
    query: string,
    decode: (row: SqlRow) => Effect.Effect<A, UserStoreError>,
  ): Effect.Effect<ReadonlyArray<A>, UserStoreError, R> =>
    Effect.flatMap(sql.exec(query), (rows) => Effect.forEach(rows, decode));
  return Effect.all({
    tableIds: Effect.forEach(ITEM_TABLES, ({ id, table }) =>
      Effect.map(
        read(`SELECT ${id} AS id FROM ${table}`, (row) => decodeRow(IdRow, "export.ids", row)),
        (rows): TableIds => ({ table, ids: Arr.map(rows, (row) => row.id) }),
      ),
    ),
    bestEfforts: read("SELECT * FROM best_efforts ORDER BY run_id, distance_m", (raw) =>
      Effect.map(decodeRow(EffortRow, "export.bestEfforts", raw), (row) => ({
        runId: row.run_id,
        distanceM: row.distance_m,
        elapsedSeconds: row.elapsed_seconds,
        date: row.date,
        avgPower: row.avg_power,
        avgHr: row.avg_hr,
      })),
    ),
    criticalPower: read("SELECT * FROM cp_history ORDER BY date, change_seq, rowid", (row) =>
      decodeRow(CriticalPowerRow, "export.criticalPower", row),
    ),
    criticalPowerSettings: read("SELECT * FROM cp_settings ORDER BY date", (row) =>
      decodeRow(CriticalPowerSettingRow, "export.criticalPowerSettings", row),
    ),
    raceChoices: read(
      "SELECT id, race_choice AS value FROM runs WHERE race_choice IS NOT NULL",
      (row) => decodeRow(TextRow, "export.raceChoices", row),
    ),
    routePreferences: read(
      "SELECT id, preference AS value FROM routes WHERE preference IS NOT NULL",
      (row) => decodeRow(TextRow, "export.routePreferences", row),
    ),
  });
};

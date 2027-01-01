/**
 * The rows of a run in the trash.
 *
 * A delete moves the rows of a run out of their tables into one text of its
 * tombstone. So no query on the runs can count a deleted run. A restore
 * writes the rows back as they were. A column that a later version of the
 * store adds gets its default. A version that renames or drops a column of
 * these tables also has to change the stored text.
 *
 * The text also has a copy of the scheduled run that the run completed. That
 * row stays in its table, and a restore takes only the workout from the copy.
 *
 * Each function runs inside the transaction of the write that it belongs to.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import {
  decodeRow,
  type SqlParam,
  type SqlRow,
  UserStoreError,
  type UserStoreSql,
} from "./schema.ts";

/** The tables with the rows of a run, and the column with its identifier. The parent comes first. */
export const RUN_TABLES = [
  { table: "runs", idColumn: "id" },
  { table: "run_best_powers", idColumn: "run_id" },
  { table: "best_efforts", idColumn: "run_id" },
  { table: "run_step_results", idColumn: "run_id" },
  { table: "cp_history", idColumn: "run_id" },
  { table: "run_boxes", idColumn: "run_id" },
  { table: "stretch_attempts", idColumn: "run_id" },
] as const;

/** The tables in the text of a tombstone. */
const TRASH_TABLES = [...RUN_TABLES, { table: "scheduled_runs", idColumn: "run_id" }] as const;

/** SQLite can hold an infinite number, and JSON cannot. */
const Infinite = Schema.Struct({ infinite: Schema.Literals(["positive", "negative"]) });

const StoredCell = Schema.Union([Schema.String, Schema.Finite, Schema.Null, Infinite]);

type StoredCell = typeof StoredCell.Type;

const StoredRows = Schema.Struct({
  table: Schema.Literals(Arr.map(TRASH_TABLES, ({ table }) => table)),
  rows: Schema.Array(Schema.Record(Schema.String, StoredCell)),
});

const RunRowsJson = Schema.fromJsonString(Schema.Array(StoredRows));

/** The rows of a run for each of `TRASH_TABLES`. A text of an older version has no scheduled run. */
type RunRows = typeof RunRowsJson.Type;

const toCell = (value: SqlParam): Effect.Effect<StoredCell, UserStoreError> => {
  if (value instanceof ArrayBuffer) {
    return Effect.fail(
      new UserStoreError({ operation: "trash.toCell", message: "A row of a run has a blob." }),
    );
  }
  return Effect.succeed(
    Predicate.isNumber(value) && !Number.isFinite(value)
      ? { infinite: value > 0 ? "positive" : "negative" }
      : value,
  );
};

const fromCell = (cell: StoredCell): SqlParam => {
  if (!Predicate.isObject(cell)) {
    return cell;
  }
  return cell.infinite === "positive" ? Infinity : -Infinity;
};

/** Reads the rows of a run as the text for its tombstone. */
export const readRunRows = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<string, UserStoreError, R> =>
  Effect.gen(function* () {
    const tables = yield* Effect.forEach(TRASH_TABLES, ({ idColumn, table }) =>
      Effect.gen(function* () {
        const rows = yield* sql.exec(`SELECT * FROM ${table} WHERE ${idColumn} = ?`, [runId]);
        return {
          table,
          rows: yield* Effect.forEach(rows, (row) =>
            Effect.map(
              Effect.forEach(Rec.toEntries(row), ([column, value]) =>
                Effect.map(toCell(value), (cell) => [column, cell] as const),
              ),
              Rec.fromEntries,
            ),
          ),
        };
      }),
    );
    return yield* Schema.encodeEffect(RunRowsJson)(tables).pipe(
      Effect.mapError(
        (error) => new UserStoreError({ operation: "trash.encode", message: String(error) }),
      ),
    );
  });

/** Reads the text of a tombstone. */
export const decodeRunRows = (text: unknown): Effect.Effect<RunRows, UserStoreError> =>
  decodeRow(RunRowsJson, "trash.decode", text);

/** The rows of one table as the store gave them. */
export const rowsOf = (
  tables: RunRows,
  name: (typeof TRASH_TABLES)[number]["table"],
): ReadonlyArray<SqlRow> =>
  Arr.flatMap(tables, ({ rows, table }) =>
    table === name ? Arr.map(rows, Rec.map(fromCell)) : [],
  );

const insertRow = <R>(
  sql: UserStoreSql<R>,
  table: string,
  row: SqlRow,
): Effect.Effect<unknown, UserStoreError, R> => {
  const columns = Arr.map(Rec.keys(row), (column) => `"${column}"`);
  const marks = Arr.map(columns, () => "?");
  return sql.exec(
    `INSERT INTO ${table} (${Arr.join(columns, ", ")}) VALUES (${Arr.join(marks, ", ")})`,
    Rec.values(row),
  );
};

const StretchIdRow = Schema.Struct({ id: Schema.String });
const StretchIdsJson = Schema.fromJsonString(Schema.Array(Schema.String));

/** The identifiers among `ids` that exist in `stretches`, read in one query. */
const readExistingStretchIds = <R>(
  sql: UserStoreSql<R>,
  ids: ReadonlyArray<string>,
): Effect.Effect<ReadonlySet<string>, UserStoreError, R> =>
  ids.length === 0
    ? Effect.succeed(new Set())
    : Effect.gen(function* () {
        const json = yield* Schema.encodeEffect(StretchIdsJson)(ids).pipe(
          Effect.mapError(
            (error) => new UserStoreError({ operation: "trash.stretches", message: String(error) }),
          ),
        );
        const rows = yield* sql.exec(
          "SELECT id FROM stretches WHERE id IN (SELECT value FROM json_each(?))",
          [json],
        );
        const decoded = yield* Effect.forEach(rows, (row) =>
          decodeRow(StretchIdRow, "trash.stretches", row),
        );
        return new Set(Arr.map(decoded, ({ id }) => id));
      });

/** Writes the rows of a run back. An attempt on a stretch that is gone stays away. */
export const writeRunRows = <R>(
  sql: UserStoreSql<R>,
  tables: RunRows,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const attemptRows = rowsOf(tables, "stretch_attempts");
    const stretchIds = yield* readExistingStretchIds(
      sql,
      Arr.dedupe(
        Arr.flatMap(attemptRows, (row) =>
          Predicate.isString(row["stretch_id"]) ? [row["stretch_id"]] : [],
        ),
      ),
    );
    for (const { table } of RUN_TABLES) {
      for (const row of rowsOf(tables, table)) {
        const isOrphan =
          table === "stretch_attempts" &&
          (!Predicate.isString(row["stretch_id"]) || !stretchIds.has(row["stretch_id"]));
        if (!isOrphan) {
          yield* insertRow(
            sql,
            table,
            "change_seq" in row ? { ...row, change_seq: changeSeq } : row,
          );
        }
      }
    }
  });

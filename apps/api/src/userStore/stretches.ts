/**
 * The Personal Stretches of the user store and their attempts.
 */
import {
  type CreateStretchAttemptInput,
  StretchAttempt,
  StretchElevation,
  type StretchMatching,
  type StretchSource,
} from "@leveret/contract/Stretches";
import { computeEfficiency } from "@leveret/models/Load";
import { isInsideTrim, lineEnds } from "@leveret/models/Stretch";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { encodeJsonField, itemConflict } from "./entities.ts";
import {
  decodeRow,
  type DeleteEntityResult,
  LATEST_SCHEMA_VERSION,
  PlanWriteError,
  type SqlRow,
  type StoredCreateStretchInput,
  type StoredPartList,
  type StoredStretch,
  type StoredUpdateStretchInput,
  type StretchMeasurement,
  type UserStoreError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import {
  incrementChangeSeq,
  migrateStore,
  readableList,
  readTimeZone,
  runDayOf,
  RunIdsJson,
  textOf,
} from "./store.ts";
import { insertEffort, saveElevation, storedRange } from "./stretchMatching.ts";
import { queueStretch } from "./stretchQueue.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);
const NullableString = Schema.NullOr(Schema.String);

const RawStretchRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  route_id: NullableString,
  distance_m: Schema.Finite,
  elevation_gain_m: Schema.Finite,
  avg_grade_pct: Schema.Finite,
  change_seq: Schema.Finite,
  line: NullableString,
  source_run_id: NullableString,
  source_start_sec: NullableFinite,
  source_end_sec: NullableFinite,
  elevation_profile: Schema.NullOr(Schema.fromJsonString(StretchElevation)),
  archived_at: NullableFinite,
});

type RawStretch = typeof RawStretchRow.Type;

const RawStretchAttemptRow = Schema.Struct({
  id: Schema.String,
  stretch_id: Schema.String,
  run_id: Schema.String,
  date: Schema.String,
  elapsed_seconds: Schema.Finite,
  average_power_w: NullableFinite,
  average_heart_rate_bpm: NullableFinite,
  efficiency_w_per_bpm: NullableFinite,
  start_sec: NullableFinite,
});

/** Reads an attempt and checks it against the contract, so it never breaks the answer of its stretch. */
export const decodeStretchAttempt = (raw: SqlRow): Effect.Effect<StretchAttempt, UserStoreError> =>
  Effect.flatMap(decodeRow(RawStretchAttemptRow, "stretches.attempt", raw), (row) =>
    decodeRow(Schema.toType(StretchAttempt), "stretches.attemptDocument", {
      id: row.id,
      stretchId: row.stretch_id,
      runId: row.run_id,
      date: row.date,
      elapsedSeconds: row.elapsed_seconds,
      averagePowerW: row.average_power_w,
      averageHeartRateBpm: row.average_heart_rate_bpm,
      efficiencyWPerBpm: row.efficiency_w_per_bpm,
      ...(row.start_sec === null ? {} : { startSec: row.start_sec }),
    }),
  );

/** The attempts, the newest first. Two attempts of one run start with the later one. */
const ATTEMPTS = `SELECT a.* FROM stretch_attempts a LEFT JOIN runs r ON r.id = a.run_id`;
const ATTEMPT_ORDER = `ORDER BY a.date DESC, r.started_at DESC, a.start_sec DESC, a.change_seq DESC`;

/** The state of the search. A source without GPS gives no line, and waits for its elevation profile. */
const matchingOf = (row: RawStretch, isPending: boolean): StretchMatching => {
  if (isPending) {
    return "pending";
  }
  return row.line === null ? "none" : "done";
};

const storedStretchOf = (
  row: RawStretch,
  attempts: ReadonlyArray<StretchAttempt>,
  isPending: boolean,
): StoredStretch => ({
  id: row.id,
  name: row.name,
  routeId: row.route_id,
  distanceM: row.distance_m,
  elevationGainM: row.elevation_gain_m,
  avgGradePct: row.avg_grade_pct,
  attempts,
  matching: matchingOf(row, isPending),
  ...(row.line === null ? {} : { line: row.line }),
  ...(row.elevation_profile === null ? {} : { elevation: row.elevation_profile }),
  ...(row.archived_at === null ? {} : { archivedAt: row.archived_at }),
  changeSeq: row.change_seq,
});

/**
 * Lists all Personal Stretches with the attempts that read, the newest stretch
 * first. A rename keeps the place of a stretch. `incompleteIds` names the
 * stretches with an attempt or a run that does not read.
 */
export const listStretches = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredPartList<StoredStretch>, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const stretchRows = yield* sql.exec("SELECT * FROM stretches ORDER BY rowid DESC");
      const attemptRows = yield* sql.exec(`${ATTEMPTS} ${ATTEMPT_ORDER}`);
      const waitingRows = yield* sql.exec("SELECT DISTINCT stretch_id, state FROM stretch_matches");
      const waitingIn = (state: "pending" | "unreadable"): ReadonlyArray<string> =>
        Arr.map(
          Arr.filter(waitingRows, (row) => row["state"] === state),
          (row) => textOf(row["stretch_id"]),
        );
      const pending = new Set(waitingIn("pending"));

      const attempts = yield* readableList(attemptRows, decodeStretchAttempt, "stretch_id");
      const attemptsByStretch = Arr.groupBy(attempts.items, ({ stretchId }) => stretchId);
      const stretches = yield* readableList(stretchRows, (raw) =>
        Effect.map(decodeRow(RawStretchRow, "listStretches.row", raw), (row) =>
          storedStretchOf(row, attemptsByStretch[row.id] ?? [], pending.has(row.id)),
        ),
      );
      return {
        ...stretches,
        incompleteIds: Arr.dedupe([...attempts.unreadableIds, ...waitingIn("unreadable")]),
      };
    }),
  );

/** A stored stretch with its row, or `null` for an unknown identifier. */
const findStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
): Effect.Effect<
  { readonly row: RawStretch; readonly stretch: StoredStretch } | null,
  UserStoreError,
  R
> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM stretches WHERE id = ?", [stretchId]));
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawStretchRow, "findStretch.row", first.value);
    const attemptRows = yield* sql.exec(`${ATTEMPTS} WHERE a.stretch_id = ? ${ATTEMPT_ORDER}`, [
      stretchId,
    ]);
    const { items } = yield* readableList(attemptRows, decodeStretchAttempt);
    const pending = yield* sql.exec(
      "SELECT run_id FROM stretch_matches WHERE stretch_id = ? AND state = 'pending' LIMIT 1",
      [stretchId],
    );
    return { row, stretch: storedStretchOf(row, items, pending.length > 0) };
  });

/** A new stretch, and the route and the runs that it names and that do not exist. */
interface NewStretch {
  /** The stretch without the missing route and without the attempts of missing runs. */
  readonly stretch: Omit<
    StoredStretch,
    "changeSeq" | "matching" | "line" | "elevation" | "archivedAt"
  >;
  readonly missing: ReadonlyArray<string>;
}

const attemptOf = (
  stretchId: string,
  index: number,
  attempt: CreateStretchAttemptInput,
): StretchAttempt => {
  const { averagePowerW, averageHeartRateBpm } = attempt;
  const efficiency =
    averagePowerW === null || averageHeartRateBpm === null
      ? null
      : computeEfficiency(averagePowerW, averageHeartRateBpm);
  return {
    id: `${stretchId}_att_${index + 1}`,
    stretchId,
    runId: attempt.runId,
    date: attempt.date,
    elapsedSeconds: attempt.elapsedSeconds,
    averagePowerW,
    averageHeartRateBpm,
    efficiencyWPerBpm: efficiency === null ? null : Math.round(efficiency * 1000) / 1000,
  };
};

const newStretchOf = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateStretchInput,
): Effect.Effect<NewStretch, UserStoreError, R> =>
  Effect.gen(function* () {
    const routeId = input.routeId ?? null;
    const routeExists =
      routeId === null ||
      (yield* sql.exec("SELECT id FROM routes WHERE id = ?", [routeId])).length > 0;
    // The samples of a source give the attempts, so the numbers of the client do not count.
    const attempts = Arr.map(
      input.source === undefined ? (input.attempts ?? []) : [],
      (attempt, index) => attemptOf(id, index, attempt),
    );
    const uniqueRunIds = Arr.dedupe(Arr.map(attempts, ({ runId }) => runId));
    const existingRuns =
      uniqueRunIds.length === 0
        ? []
        : yield* sql.exec("SELECT id FROM runs WHERE id IN (SELECT value FROM json_each(?))", [
            yield* encodeJsonField(RunIdsJson, "newStretchOf.runIds", uniqueRunIds),
          ]);
    const runIds = new Set(Arr.map(existingRuns, (row) => textOf(row["id"])));
    return {
      stretch: {
        id,
        name: input.name,
        routeId: routeExists ? routeId : null,
        distanceM: input.distanceM,
        elevationGainM: input.elevationGainM,
        avgGradePct: input.avgGradePct,
        attempts: Arr.filter(attempts, ({ runId }) => runIds.has(runId)),
      },
      missing: [
        ...(routeExists ? [] : [`Route ${routeId}`]),
        ...Arr.map(
          Arr.filter(attempts, ({ runId }) => !runIds.has(runId)),
          ({ runId }) => `Run ${runId}`,
        ),
      ],
    };
  });

const byAttemptId = Arr.sort(Order.mapInput(Order.String, ({ id }: StretchAttempt) => id));

const sourceOf = (row: RawStretch): StretchSource | null => {
  const range = storedRange(row.source_start_sec, row.source_end_sec);
  return row.source_run_id === null || range === null
    ? null
    : { runId: row.source_run_id, ...range };
};

/** The `store_meta` key that marks a deleted stretch, so a late repeat of its create does not restore it. */
const deletedStretchKey = (stretchId: string): string => `deleted_stretch:${stretchId}`;

const DeletedStretchRow = Schema.Struct({ value: Schema.Finite });

/** The `changeSeq` of the delete of a stretch, or `null` when no stretch with this identifier was deleted. */
const findDeletedStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw] = yield* sql.exec("SELECT value FROM store_meta WHERE key = ?", [
      deletedStretchKey(stretchId),
    ]);
    return raw === undefined
      ? null
      : (yield* decodeRow(DeletedStretchRow, "findDeletedStretch", raw)).value;
  });

/** What a repeated create must have in common with the stored stretch. */
const CREATED_KEYS = ["name", "routeId", "distanceM", "elevationGainM", "avgGradePct"] as const;

/**
 * The stored stretch of a repeated create, or `null` for a new identifier. The
 * delete of a route or a run also changes the stretch, so the comparison leaves
 * out what does not exist any more. The server finds the attempts of a stretch
 * with a source, so only the source counts for it.
 */
const repeatedStretch = <R>(
  sql: UserStoreSql<R>,
  stretch: NewStretch["stretch"],
  source: StretchSource | null,
): Effect.Effect<StoredStretch | null, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const stored = yield* findStretch(sql, stretch.id);
    if (stored === null) {
      return (yield* findDeletedStretch(sql, stretch.id)) === null
        ? null
        : yield* itemConflict("Stretch", stretch.id);
    }
    const isEqual =
      Equal.equals(Struct.pick(stored.stretch, CREATED_KEYS), Struct.pick(stretch, CREATED_KEYS)) &&
      Equal.equals(sourceOf(stored.row), source) &&
      (source !== null ||
        Equal.equals(byAttemptId(stored.stretch.attempts), byAttemptId(stretch.attempts)));
    return isEqual ? stored.stretch : yield* itemConflict("Stretch", stretch.id);
  });

const insertStretchAttempt = <R>(
  sql: UserStoreSql<R>,
  attempt: StretchAttempt,
  changeSeq: number,
): Effect.Effect<unknown, UserStoreError, R> =>
  sql.exec(
    `INSERT INTO stretch_attempts (
      id, stretch_id, run_id, date, elapsed_seconds,
      average_power_w, average_heart_rate_bpm, efficiency_w_per_bpm, change_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      attempt.id,
      attempt.stretchId,
      attempt.runId,
      attempt.date,
      attempt.elapsedSeconds,
      attempt.averagePowerW,
      attempt.averageHeartRateBpm,
      attempt.efficiencyWPerBpm,
      changeSeq,
    ],
  );

const invalid = (message: string): PlanWriteError =>
  new PlanWriteError({ code: "invalid", message });

const SourceRunRow = Schema.Struct({
  started_at: Schema.Finite,
  local_date: NullableString,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
});

/** The day of the source run. Refuses a run that does not exist and a range outside its trim. */
const readSourceDay = <R>(
  sql: UserStoreSql<R>,
  source: StretchSource,
): Effect.Effect<string, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const [raw] = yield* sql.exec(
      "SELECT started_at, local_date, trim_start_sec, trim_end_sec FROM runs WHERE id = ?",
      [source.runId],
    );
    if (raw === undefined) {
      return yield* invalid(`Run ${source.runId} does not exist.`);
    }
    const run = yield* decodeRow(SourceRunRow, "createStretch.source", raw);
    return isInsideTrim(source, storedRange(run.trim_start_sec, run.trim_end_sec))
      ? runDayOf(run, yield* readTimeZone(sql))
      : yield* invalid("The range is outside the trim of the run.");
  });

/** Stores the attempt of the source at once, and puts the stretch against each run. */
const matchNewStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  source: StretchSource,
  { effort, elevation, line }: StretchMeasurement,
  changeSeq: number,
): Effect.Effect<void, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const date = yield* readSourceDay(sql, source);
    const ends = line === null ? null : lineEnds(line);
    yield* sql.exec(
      `UPDATE stretches
       SET line = ?, start_lat = ?, start_lon = ?, end_lat = ?, end_lon = ?,
           source_run_id = ?, source_start_sec = ?, source_end_sec = ?
       WHERE id = ?`,
      [
        ends === null ? null : line,
        ends?.start.lat ?? null,
        ends?.start.lon ?? null,
        ends?.end.lat ?? null,
        ends?.end.lon ?? null,
        source.runId,
        source.startSec,
        source.endSec,
        stretchId,
      ],
    );
    if (elevation !== null) {
      yield* saveElevation(sql, stretchId, elevation);
    }
    yield* insertEffort(sql, stretchId, { id: source.runId, date }, effort, changeSeq);
    if (ends !== null) {
      yield* queueStretch(sql, stretchId);
    }
  });

/** Reads a stretch that this transaction wrote. */
const writtenStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
): Effect.Effect<StoredStretch, PlanWriteError | UserStoreError, R> =>
  Effect.flatMap(findStretch(sql, stretchId), (stored) =>
    stored === null
      ? Effect.fail(invalid(`Stretch ${stretchId} does not exist.`))
      : Effect.succeed(stored.stretch),
  );

/**
 * Creates a Personal Stretch. With a source, `measured` holds what its samples
 * give, or `null` when the caller did not find the run. A repeat with the same
 * identifier and content gives the stored stretch, also after a delete of the
 * source run. Other content conflicts.
 */
export const createStretch = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateStretchInput,
  measured: StretchMeasurement | null = null,
): Effect.Effect<StoredStretch, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const { stretch, missing } = yield* newStretchOf(sql, id, input);
      const source = input.source ?? null;
      const stored = yield* repeatedStretch(sql, stretch, source);
      if (stored !== null) {
        return stored;
      }
      if (missing[0] !== undefined) {
        return yield* invalid(`${missing[0]} does not exist.`);
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec(
        `INSERT INTO stretches (
          id, name, route_id, distance_m, elevation_gain_m, avg_grade_pct, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          stretch.name,
          stretch.routeId,
          stretch.distanceM,
          stretch.elevationGainM,
          stretch.avgGradePct,
          changeSeq,
        ],
      );
      if (source !== null) {
        if (measured === null) {
          return yield* invalid(`Run ${source.runId} does not exist.`);
        }
        yield* matchNewStretch(sql, id, source, measured, changeSeq);
      }
      yield* Effect.forEach(
        stretch.attempts,
        (attempt) => insertStretchAttempt(sql, attempt, changeSeq),
        { discard: true },
      );
      return yield* writtenStretch(sql, id);
    }),
  );

const staleStretch = (stretchId: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `Stretch ${stretchId} changed. Read it again.`,
  });

/** The time of the archive after an edit: the first one, or `null` for a stretch in use. */
const archiveTime = (storedAt: number | null, isArchived: boolean): Effect.Effect<number | null> =>
  isArchived && storedAt === null
    ? Clock.currentTimeMillis
    : Effect.succeed(isArchived ? storedAt : null);

/**
 * Renames, archives or takes back a stretch, or gives `null` for an unknown
 * one. The values that the stretch already has change nothing, from each base,
 * so a repeated archive keeps its first time. Another base conflicts.
 */
export const updateStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  { archived, baseChangeSeq, name }: StoredUpdateStretchInput,
): Effect.Effect<
  StoredStretch | null,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const stored = yield* findStretch(sql, stretchId);
      if (stored === null) {
        return null;
      }
      const { archived_at: storedAt, name: storedName } = stored.row;
      const nextName = name ?? storedName;
      const isArchived = archived ?? storedAt !== null;
      if (nextName === storedName && isArchived === (storedAt !== null)) {
        return stored.stretch;
      }
      if (baseChangeSeq !== undefined && baseChangeSeq !== stored.stretch.changeSeq) {
        return yield* staleStretch(stretchId);
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      const archivedAt = yield* archiveTime(storedAt, isArchived);
      yield* sql.exec(
        "UPDATE stretches SET name = ?, archived_at = ?, change_seq = ? WHERE id = ?",
        [nextName, archivedAt, changeSeq, stretchId],
      );
      return yield* writtenStretch(sql, stretchId);
    }),
  );

const StretchSeqRow = Schema.Struct({ change_seq: Schema.Finite });

/**
 * Deletes a stretch with its attempts, or gives `null` for an unknown one. A
 * repeated delete writes nothing and gives the result of the first one.
 */
export const deleteStretch = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  baseChangeSeq?: number,
): Effect.Effect<
  DeleteEntityResult | null,
  PlanWriteError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const [raw] = yield* sql.exec("SELECT change_seq FROM stretches WHERE id = ?", [stretchId]);
      if (raw === undefined) {
        const deletedSeq = yield* findDeletedStretch(sql, stretchId);
        return deletedSeq === null ? null : { deletedId: stretchId, changeSeq: deletedSeq };
      }
      const { change_seq } = yield* decodeRow(StretchSeqRow, "deleteStretch.row", raw);
      if (baseChangeSeq !== undefined && baseChangeSeq !== change_seq) {
        return yield* staleStretch(stretchId);
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("DELETE FROM stretch_matches WHERE stretch_id = ?", [stretchId]);
      yield* sql.exec("DELETE FROM stretch_attempts WHERE stretch_id = ?", [stretchId]);
      yield* sql.exec("DELETE FROM stretches WHERE id = ?", [stretchId]);
      yield* sql.exec(
        `INSERT INTO store_meta (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        [deletedStretchKey(stretchId), changeSeq],
      );
      return { deletedId: stretchId, changeSeq };
    }),
  );

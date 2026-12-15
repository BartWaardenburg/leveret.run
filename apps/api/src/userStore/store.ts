/**
 * Versioned SQLite migrations and monotonic change-sequence operations for a
 * single user store. All SQL runs through `UserStoreSql`, so the same logic
 * executes in the Durable Object and in unit tests.
 */
import { isDuplicateRun } from "@leveret/ingest/Duplicate";
import { FATIGUE_DAYS, FITNESS_DAYS, nextAverage } from "@leveret/models/Fitness";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type BestPowerInput,
  LATEST_SCHEMA_VERSION,
  type MigrateResult,
  type PlannedRunRow,
  type PutPlannedRunInput,
  type PutWorkoutInput,
  type RecordRunInput,
  type RecordRunResult,
  RunFamily,
  type StoredCpHistory,
  type StoredFitnessDaily,
  type StoredFitnessReport,
  type StoredRun,
  USER_STORE_MIGRATIONS,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
  type WorkoutRow,
  type WriteResult,
} from "./schema.ts";

const MetaValueRow = Schema.Struct({ value: Schema.Finite });

const RawWorkoutV1Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  created_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const RawWorkoutV2Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  created_at: Schema.Finite,
  family: RunFamily,
  change_seq: Schema.Finite,
});

const RawPlannedRunRow = Schema.Struct({
  id: Schema.String,
  workout_id: Schema.String,
  scheduled_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const NullableFinite = Schema.NullOr(Schema.Finite);

const RawRunRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  filename: Schema.String,
  started_at: Schema.Finite,
  duration_sec: Schema.Finite,
  distance_m: Schema.Finite,
  average_power_w: NullableFinite,
  max_power_w: NullableFinite,
  average_heart_rate_bpm: NullableFinite,
  max_heart_rate_bpm: NullableFinite,
  average_speed_mps: NullableFinite,
  average_cadence_spm: NullableFinite,
  elevation_gain_m: NullableFinite,
  stryd_cp_watts: NullableFinite,
  signature_64: Schema.String,
  sample_object_key: Schema.String,
  sample_sha256: Schema.String,
  original_object_key: Schema.String,
  original_sha256: Schema.String,
  change_seq: Schema.Finite,
});

const RawRunCandidateRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  started_at: Schema.Finite,
  duration_sec: Schema.Finite,
  change_seq: Schema.Finite,
});

const RawBestPowerRow = Schema.Struct({
  run_id: Schema.String,
  duration_sec: Schema.Finite,
  watts: Schema.Finite,
});

const RawFitnessDailyRow = Schema.Struct({
  date: Schema.String,
  load: Schema.Finite,
  fitness: Schema.Finite,
  fatigue: Schema.Finite,
  form: Schema.Finite,
});

const RawCpHistoryRow = Schema.Struct({
  date: Schema.String,
  run_id: Schema.String,
  leveret_cp_watts: NullableFinite,
  stryd_cp_watts: NullableFinite,
});

const SignatureJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Finite));

const decodeRow = <S extends Schema.Top>(
  schema: S,
  operation: string,
  row: unknown,
): Effect.Effect<S["Type"], UserStoreError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(row).pipe(
    Effect.mapError(
      (error) =>
        new UserStoreError({
          operation,
          message: String(error),
        }),
    ),
  );

const readMetaInteger = <R>(
  sql: UserStoreSql<R>,
  key: "schema_version" | "change_seq",
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec("SELECT value FROM store_meta WHERE key = ?", [key]);
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return yield* new UserStoreError({
        operation: "readMetaInteger",
        message: `Missing store_meta key: ${key}`,
      });
    }
    const decoded = yield* decodeRow(MetaValueRow, "readMetaInteger", first.value);
    return decoded.value;
  });

const readSchemaVersionIfInitialized = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const tables = yield* sql.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'store_meta'",
    );
    if (tables.length === 0) {
      return 0;
    }
    return yield* readMetaInteger(sql, "schema_version");
  });

const validateTargetVersion = (
  targetVersion: number,
): Effect.Effect<number, UserStoreMigrationError> => {
  if (
    !Number.isInteger(targetVersion) ||
    targetVersion < 1 ||
    targetVersion > LATEST_SCHEMA_VERSION
  ) {
    return Effect.fail(
      new UserStoreMigrationError({
        targetVersion,
        message: `Target schema version must be an integer between 1 and ${LATEST_SCHEMA_VERSION}.`,
      }),
    );
  }
  return Effect.succeed(targetVersion);
};

/**
 * Upgrades the user store up to `targetVersion` inside a single transaction.
 * Existing rows are preserved and stores already at or above `targetVersion`
 * are left untouched.
 */
export const migrateStore = <R>(
  sql: UserStoreSql<R>,
  targetVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<MigrateResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(targetVersion);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const previousVersion = yield* readSchemaVersionIfInitialized(sql);
        if (previousVersion >= target) {
          return { previousVersion, currentVersion: previousVersion };
        }
        let currentVersion = previousVersion;
        for (const migration of USER_STORE_MIGRATIONS) {
          if (migration.version > currentVersion && migration.version <= target) {
            for (const statement of migration.statements) {
              yield* sql.exec(statement);
            }
            yield* sql.exec("UPDATE store_meta SET value = ? WHERE key = 'schema_version'", [
              migration.version,
            ]);
            currentVersion = migration.version;
          }
        }
        return { previousVersion, currentVersion };
      }),
    );
  });

const incrementChangeSeq = <R>(sql: UserStoreSql<R>): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      "UPDATE store_meta SET value = value + 1 WHERE key = 'change_seq' RETURNING value",
    );
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return yield* new UserStoreError({
        operation: "incrementChangeSeq",
        message: "Failed to increment change_seq.",
      });
    }
    const decoded = yield* decodeRow(MetaValueRow, "incrementChangeSeq", first.value);
    return decoded.value;
  });

/** Writes a workout row and advances the monotonic `change_seq`. */
export const putWorkout = <R>(
  sql: UserStoreSql<R>,
  input: PutWorkoutInput,
): Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(input.targetVersion ?? LATEST_SCHEMA_VERSION);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const { currentVersion } = yield* migrateStore(sql, target);
        const changeSeq = yield* incrementChangeSeq(sql);
        if (currentVersion < 2) {
          yield* sql.exec(
            "INSERT OR REPLACE INTO workouts (id, title, created_at, change_seq) VALUES (?, ?, ?, ?)",
            [input.id, input.title, input.createdAt, changeSeq],
          );
        } else {
          yield* sql.exec(
            `INSERT INTO workouts (id, title, created_at, family, change_seq)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               created_at = excluded.created_at,
               family = COALESCE(?, workouts.family),
               change_seq = excluded.change_seq`,
            [
              input.id,
              input.title,
              input.createdAt,
              input.family ?? "easy",
              changeSeq,
              input.family ?? null,
            ],
          );
        }
        return { schemaVersion: currentVersion, changeSeq };
      }),
    );
  });

/** Writes a planned run row and advances the monotonic `change_seq`. */
export const putPlannedRun = <R>(
  sql: UserStoreSql<R>,
  input: PutPlannedRunInput,
): Effect.Effect<WriteResult, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const target = yield* validateTargetVersion(input.targetVersion ?? LATEST_SCHEMA_VERSION);
    return yield* sql.transaction(
      Effect.gen(function* () {
        const { currentVersion } = yield* migrateStore(sql, target);
        const changeSeq = yield* incrementChangeSeq(sql);
        yield* sql.exec(
          "INSERT OR REPLACE INTO planned_runs (id, workout_id, scheduled_at, change_seq) VALUES (?, ?, ?, ?)",
          [input.id, input.workoutId, input.scheduledAt, changeSeq],
        );
        return { schemaVersion: currentVersion, changeSeq };
      }),
    );
  });

const isoDateOf = (epochMs: number): string =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(epochMs));

const addOneDay = (isoDate: string): string =>
  DateTime.formatIsoDateUtc(
    DateTime.add(DateTime.makeUnsafe(`${isoDate}T00:00:00.000Z`), { days: 1 }),
  );

const regressWorkTimeSlope = (points: ReadonlyArray<BestPowerInput>): number | null => {
  let sumT = 0;
  let sumW = 0;
  let sumTT = 0;
  let sumTW = 0;
  for (const point of points) {
    const t = point.durationSec;
    const w = point.watts * t;
    sumT += t;
    sumW += w;
    sumTT += t * t;
    sumTW += t * w;
  }
  const n = points.length;
  const denom = n * sumTT - sumT * sumT;
  if (denom <= 0) {
    return null;
  }
  const slope = (n * sumTW - sumT * sumW) / denom;
  return Number.isFinite(slope) && slope > 50 && slope < 700 ? Math.round(slope * 10) / 10 : null;
};

/**
 * Estimates critical power (watts) from mean-maximal power points using the
 * two-parameter work-time linear regression (`W(t) = CP * t + W'`) over
 * durations >= 180 s, falling back to 95% of longest available best power.
 */
const estimateCriticalPower = (
  bestPowers: ReadonlyArray<BestPowerInput>,
  fallbackAvgPowerW: number | null,
): number | null => {
  const cpPoints = Arr.filter(bestPowers, (p) => p.durationSec >= 180 && p.watts > 0);
  if (cpPoints.length >= 2) {
    const regressed = regressWorkTimeSlope(cpPoints);
    if (regressed !== null) {
      return regressed;
    }
  }
  const longest = Arr.last(bestPowers);
  if (Option.isSome(longest) && longest.value.watts > 0) {
    return Math.round(longest.value.watts * 0.95 * 10) / 10;
  }
  return fallbackAvgPowerW !== null && fallbackAvgPowerW > 0
    ? Math.round(fallbackAvgPowerW * 10) / 10
    : null;
};

const computeRunLoad = (
  durationSec: number,
  avgPowerW: number | null,
  cpWatts: number | null,
): number => {
  if (avgPowerW !== null && avgPowerW > 0 && cpWatts !== null && cpWatts > 0) {
    const intensity = avgPowerW / cpWatts;
    return Math.round((durationSec / 3600) * intensity * intensity * 100 * 10) / 10;
  }
  return Math.round((durationSec / 60) * 10) / 10;
};

const RunLoadRow = Schema.Struct({
  started_at: Schema.Finite,
  duration_sec: Schema.Finite,
  average_power_w: NullableFinite,
});

const minDate = (current: string | null, next: string): string =>
  current === null || next < current ? next : current;

const maxDate = (current: string | null, next: string): string =>
  current === null || next > current ? next : current;

const aggregateDailyLoads = <R>(
  sql: UserStoreSql<R>,
  cpWatts: number | null,
): Effect.Effect<
  {
    readonly firstDate: string | null;
    readonly lastDate: string | null;
    readonly loads: ReadonlyMap<string, number>;
  },
  UserStoreError,
  R
> =>
  Effect.gen(function* () {
    const runRows = yield* sql.exec(
      "SELECT started_at, duration_sec, average_power_w FROM runs ORDER BY started_at ASC",
    );
    const loads = new Map<string, number>();
    let firstDate: string | null = null;
    let lastDate: string | null = null;

    for (const raw of runRows) {
      const row = yield* decodeRow(RunLoadRow, "recomputeFitnessDaily", raw);
      const date = isoDateOf(row.started_at);
      firstDate = minDate(firstDate, date);
      lastDate = maxDate(lastDate, date);
      const load = computeRunLoad(row.duration_sec, row.average_power_w, cpWatts);
      loads.set(date, (loads.get(date) ?? 0) + load);
    }
    return { firstDate, lastDate, loads };
  });

const recomputeFitnessDaily = <R>(
  sql: UserStoreSql<R>,
  cpWatts: number | null,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const { firstDate, lastDate, loads } = yield* aggregateDailyLoads(sql, cpWatts);
    yield* sql.exec("DELETE FROM fitness_daily");
    if (firstDate === null || lastDate === null) {
      return;
    }

    let fitness = 0;
    let fatigue = 0;
    let cursor = firstDate;
    for (let guard = 0; cursor <= lastDate && guard < 3650; guard += 1) {
      const load = loads.get(cursor) ?? 0;
      fitness = nextAverage(fitness, load, FITNESS_DAYS);
      fatigue = nextAverage(fatigue, load, FATIGUE_DAYS);
      yield* sql.exec(
        `INSERT INTO fitness_daily (date, load, fitness, fatigue, form, change_seq)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          cursor,
          Math.round(load * 10) / 10,
          Math.round(fitness * 10) / 10,
          Math.round(fatigue * 10) / 10,
          Math.round((fitness - fatigue) * 10) / 10,
          changeSeq,
        ],
      );
      cursor = addOneDay(cursor);
    }
  });

/**
 * Records a parsed run inside the user store, applying the ADR 0008 duplicate
 * matching rule (identical `source_id`, or within 60 seconds with overlap).
 * When a duplicate already exists, returns its id and `deduplicated: true`
 * without mutating state.
 */
export const recordRun = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<RecordRunResult, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existingRows = yield* sql.exec(
        "SELECT id, source_id, started_at, duration_sec, change_seq FROM runs",
      );
      for (const raw of existingRows) {
        const candidate = yield* decodeRow(RawRunCandidateRow, "recordRun.candidates", raw);
        if (
          isDuplicateRun(
            {
              sourceId: candidate.source_id,
              startedAtMs: candidate.started_at,
              durationSec: candidate.duration_sec,
            },
            {
              sourceId: input.sourceId,
              startedAtMs: input.startedAt,
              durationSec: input.durationSec,
            },
          )
        ) {
          return {
            runId: candidate.id,
            deduplicated: true,
            changeSeq: candidate.change_seq,
          };
        }
      }

      const changeSeq = yield* incrementChangeSeq(sql);
      const signatureJson = yield* Schema.encodeUnknownEffect(SignatureJsonSchema)(
        input.signature64,
      ).pipe(
        Effect.mapError(
          (error) =>
            new UserStoreError({
              operation: "recordRun.encodeSignature",
              message: String(error),
            }),
        ),
      );

      yield* sql.exec(
        `INSERT INTO runs (
          id, source_id, filename, started_at, duration_sec, distance_m,
          average_power_w, max_power_w, average_heart_rate_bpm, max_heart_rate_bpm,
          average_speed_mps, average_cadence_spm, elevation_gain_m, stryd_cp_watts,
          signature_64, sample_object_key, sample_sha256, original_object_key,
          original_sha256, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.id,
          input.sourceId,
          input.filename,
          input.startedAt,
          input.durationSec,
          input.distanceM,
          input.averagePowerW,
          input.maxPowerW,
          input.averageHeartRateBpm,
          input.maxHeartRateBpm,
          input.averageSpeedMps,
          input.averageCadenceSpm,
          input.elevationGainM,
          input.strydCpWatts,
          signatureJson,
          input.sampleObjectKey,
          input.sampleSha256,
          input.originalObjectKey,
          input.originalSha256,
          changeSeq,
        ],
      );

      for (const bp of input.bestPowers) {
        yield* sql.exec(
          "INSERT OR REPLACE INTO run_best_powers (run_id, duration_sec, watts) VALUES (?, ?, ?)",
          [input.id, bp.durationSec, bp.watts],
        );
      }

      const cpWatts = estimateCriticalPower(input.bestPowers, input.averagePowerW);
      yield* sql.exec(
        `INSERT INTO cp_history (id, date, run_id, leveret_cp_watts, stryd_cp_watts, change_seq)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          `cp:${input.id}`,
          isoDateOf(input.startedAt),
          input.id,
          cpWatts,
          input.strydCpWatts,
          changeSeq,
        ],
      );

      yield* recomputeFitnessDaily(sql, cpWatts, changeSeq);

      return {
        runId: input.id,
        deduplicated: false,
        changeSeq,
      };
    }),
  );

const hydrateRun = (
  raw: typeof RawRunRow.Type,
  bestPowers: ReadonlyArray<BestPowerInput>,
): Effect.Effect<StoredRun, UserStoreError> =>
  Effect.map(
    decodeRow(SignatureJsonSchema, "hydrateRun.signature64", raw.signature_64),
    (signature64): StoredRun => ({
      id: raw.id,
      sourceId: raw.source_id,
      filename: raw.filename,
      startedAt: raw.started_at,
      durationSec: raw.duration_sec,
      distanceM: raw.distance_m,
      averagePowerW: raw.average_power_w,
      maxPowerW: raw.max_power_w,
      averageHeartRateBpm: raw.average_heart_rate_bpm,
      maxHeartRateBpm: raw.max_heart_rate_bpm,
      averageSpeedMps: raw.average_speed_mps,
      averageCadenceSpm: raw.average_cadence_spm,
      elevationGainM: raw.elevation_gain_m,
      strydCpWatts: raw.stryd_cp_watts,
      signature64,
      bestPowers,
      sampleObjectKey: raw.sample_object_key,
      sampleSha256: raw.sample_sha256,
      originalObjectKey: raw.original_object_key,
      originalSha256: raw.original_sha256,
      changeSeq: raw.change_seq,
    }),
  );

/** Lists all runs for the user, newest first, with their 64-point signature and best powers. */
export const listRuns = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredRun>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const runRows = yield* sql.exec("SELECT * FROM runs ORDER BY started_at DESC");
    const bpRows = yield* sql.exec(
      "SELECT run_id, duration_sec, watts FROM run_best_powers ORDER BY duration_sec ASC",
    );

    const bpByRun = new Map<string, Array<BestPowerInput>>();
    for (const raw of bpRows) {
      const bp = yield* decodeRow(RawBestPowerRow, "listRuns.bestPowers", raw);
      const list = bpByRun.get(bp.run_id) ?? [];
      list.push({ durationSec: bp.duration_sec, watts: bp.watts });
      bpByRun.set(bp.run_id, list);
    }

    return yield* Effect.forEach(runRows, (raw) =>
      Effect.flatMap(decodeRow(RawRunRow, "listRuns.runs", raw), (decoded) =>
        hydrateRun(decoded, bpByRun.get(decoded.id) ?? []),
      ),
    );
  });

/** Reads a single run by id from the user store, or `null` when absent. */
export const getRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM runs WHERE id = ?", [runId]);
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const decoded = yield* decodeRow(RawRunRow, "getRun.run", first.value);
    const bpRows = yield* sql.exec(
      "SELECT run_id, duration_sec, watts FROM run_best_powers WHERE run_id = ? ORDER BY duration_sec ASC",
      [runId],
    );
    const bestPowers = yield* Effect.forEach(bpRows, (raw) =>
      Effect.map(decodeRow(RawBestPowerRow, "getRun.bestPowers", raw), (bp) => ({
        durationSec: bp.duration_sec,
        watts: bp.watts,
      })),
    );
    return yield* hydrateRun(decoded, bestPowers);
  });

/** Reads the latest CP, fitness/fatigue/form series, and CP history report. */
export const getFitnessReport = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredFitnessReport, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const dailyRows = yield* sql.exec(
      "SELECT date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date ASC",
    );
    const series: ReadonlyArray<StoredFitnessDaily> = yield* Effect.forEach(dailyRows, (raw) =>
      decodeRow(RawFitnessDailyRow, "getFitnessReport.daily", raw),
    );

    const cpRows = yield* sql.exec(
      "SELECT date, run_id, leveret_cp_watts, stryd_cp_watts FROM cp_history ORDER BY date ASC, change_seq ASC",
    );
    const cpHistory: ReadonlyArray<StoredCpHistory> = yield* Effect.forEach(cpRows, (raw) =>
      Effect.map(decodeRow(RawCpHistoryRow, "getFitnessReport.cpHistory", raw), (row) => ({
        date: row.date,
        runId: row.run_id,
        leveretCpWatts: row.leveret_cp_watts,
        strydCpWatts: row.stryd_cp_watts,
      })),
    );

    const latestEntry = Arr.last(Arr.filter(cpHistory, (entry) => entry.leveretCpWatts !== null));
    const latestCpWatts = Option.isSome(latestEntry) ? latestEntry.value.leveretCpWatts : null;

    return {
      latestCpWatts,
      series,
      cpHistory,
    };
  });

/**
 * Reads the current schema version, monotonic change counter, workouts, and
 * planned runs. Automatically upgrades the store to `targetVersion` on access.
 */
export const readSnapshot = <R>(
  sql: UserStoreSql<R>,
  targetVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const { currentVersion } = yield* migrateStore(sql, targetVersion);
    const changeSeq = yield* readMetaInteger(sql, "change_seq");

    const workouts: ReadonlyArray<WorkoutRow> =
      currentVersion < 2
        ? yield* Effect.forEach(
            yield* sql.exec(
              "SELECT id, title, created_at, change_seq FROM workouts ORDER BY change_seq ASC",
            ),
            (row) =>
              Effect.map(decodeRow(RawWorkoutV1Row, "readSnapshot.workouts", row), (decoded) => ({
                id: decoded.id,
                title: decoded.title,
                createdAt: decoded.created_at,
                changeSeq: decoded.change_seq,
              })),
          )
        : yield* Effect.forEach(
            yield* sql.exec(
              "SELECT id, title, created_at, family, change_seq FROM workouts ORDER BY change_seq ASC",
            ),
            (row) =>
              Effect.map(decodeRow(RawWorkoutV2Row, "readSnapshot.workouts", row), (decoded) => ({
                id: decoded.id,
                title: decoded.title,
                createdAt: decoded.created_at,
                family: decoded.family,
                changeSeq: decoded.change_seq,
              })),
          );

    const plannedRuns: ReadonlyArray<PlannedRunRow> = yield* Effect.forEach(
      yield* sql.exec(
        "SELECT id, workout_id, scheduled_at, change_seq FROM planned_runs ORDER BY change_seq ASC",
      ),
      (row) =>
        Effect.map(decodeRow(RawPlannedRunRow, "readSnapshot.plannedRuns", row), (decoded) => ({
          id: decoded.id,
          workoutId: decoded.workout_id,
          scheduledAt: decoded.scheduled_at,
          changeSeq: decoded.change_seq,
        })),
    );

    return {
      schemaVersion: currentVersion,
      changeSeq,
      workouts,
      plannedRuns,
    };
  });

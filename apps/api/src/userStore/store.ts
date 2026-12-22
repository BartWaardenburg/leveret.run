/**
 * Versioned SQLite migrations and monotonic change-sequence operations for a
 * single user store. All SQL runs through `UserStoreSql`, so the same logic
 * executes in the Durable Object and in unit tests.
 */
import { StepKind } from "@leveret/contract/PreparedRun";
import { RunSignature64, type RunStepResult, RunSurface, RunWeather } from "@leveret/contract/Runs";
import { isDuplicateRun } from "@leveret/ingest/Duplicate";
import { type DatedPowerCurve, fitCriticalPowerFromWindow } from "@leveret/models/CriticalPower";
import { computeFitnessSeries, type DailyLoadInput } from "@leveret/models/Fitness";
import { computeRunLoad } from "@leveret/models/Load";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type BestPowerInput,
  type DeleteEntityResult,
  LATEST_SCHEMA_VERSION,
  type MigrateResult,
  type PlannedRunRow,
  type PutPlannedRunInput,
  type PutWorkoutInput,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  RunFamily,
  type StoredCpHistory,
  type StoredFitnessDaily,
  type StoredFitnessReport,
  type StoredRun,
  type StoredRunMetricsUpdate,
  type StoredRunPatch,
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
  load: Schema.Finite,
  signature_64: Schema.String,
  sample_object_key: Schema.String,
  sample_sha256: Schema.String,
  original_object_key: Schema.String,
  original_sha256: Schema.String,
  change_seq: Schema.Finite,
  family: Schema.NullOr(RunFamily),
  title: Schema.NullOr(Schema.String),
  shoe_id: Schema.NullOr(Schema.String),
  effort: NullableFinite,
  note: Schema.NullOr(Schema.String),
  surface: Schema.NullOr(RunSurface),
  decoupling_pct: NullableFinite,
  efficiency_w_per_bpm: NullableFinite,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
  original_duration_sec: NullableFinite,
  original_summary_json: Schema.NullOr(Schema.String),
  weather_json: Schema.NullOr(Schema.String),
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

const RawStepResultRow = Schema.Struct({
  run_id: Schema.String,
  step_index: Schema.Finite,
  name: Schema.String,
  kind: StepKind,
  started_at_sec: Schema.Finite,
  ended_at_sec: Schema.Finite,
  actual_duration_sec: Schema.Finite,
  actual_distance_m: Schema.Finite,
  average_power_w: NullableFinite,
  average_heart_rate_bpm: NullableFinite,
  average_speed_mps: NullableFinite,
  planned_duration_sec: NullableFinite,
  planned_distance_m: NullableFinite,
  planned_min_power_w: NullableFinite,
  planned_max_power_w: NullableFinite,
  in_target_pct: NullableFinite,
});

const RawExistingRunHashRow = Schema.Struct({
  id: Schema.String,
  original_sha256: Schema.String,
  change_seq: Schema.Finite,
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

const SignatureJsonSchema = Schema.fromJsonString(RunSignature64);

const WeatherJsonSchema = Schema.fromJsonString(RunWeather);

const OriginalRunSummaryJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    durationSec: Schema.Finite,
    distanceM: Schema.Finite,
    averagePowerW: NullableFinite,
    maxPowerW: NullableFinite,
    averageHeartRateBpm: NullableFinite,
    maxHeartRateBpm: NullableFinite,
    averageSpeedMps: NullableFinite,
    averageCadenceSpm: NullableFinite,
    elevationGainM: NullableFinite,
    decouplingPct: NullableFinite,
    efficiencyWPerBpm: NullableFinite,
  }),
);

export const decodeRow = <S extends Schema.Top>(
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

export const incrementChangeSeq = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number, UserStoreError, R> =>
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

const RunDateRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
});

const RunStoredLoadRow = Schema.Struct({
  started_at: Schema.Finite,
  load: Schema.Finite,
});

const loadDatedPowerCurves = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<DatedPowerCurve>, UserStoreError, R> =>
  Effect.gen(function* () {
    const runRows = yield* sql.exec("SELECT id, started_at FROM runs");
    const bpRows = yield* sql.exec(
      "SELECT run_id, duration_sec, watts FROM run_best_powers ORDER BY duration_sec ASC",
    );

    const pointsByRun = new Map<
      string,
      Array<{ readonly durationSeconds: number; readonly watts: number }>
    >();
    for (const raw of bpRows) {
      const bp = yield* decodeRow(RawBestPowerRow, "loadDatedPowerCurves.bestPowers", raw);
      const list = pointsByRun.get(bp.run_id) ?? [];
      list.push({ durationSeconds: bp.duration_sec, watts: bp.watts });
      pointsByRun.set(bp.run_id, list);
    }

    const curves: Array<DatedPowerCurve> = [];
    for (const raw of runRows) {
      const row = yield* decodeRow(RunDateRow, "loadDatedPowerCurves.runs", raw);
      const points = pointsByRun.get(row.id) ?? [];
      if (points.length > 0) {
        curves.push({ date: isoDateOf(row.started_at), points });
      }
    }
    return curves;
  });

const resolveEffectiveCpForLoad = (
  leveretCpWatts: number | null,
  input: {
    readonly strydCpWatts: number | null;
    readonly averagePowerW: number | null;
  },
): number | null => {
  if (leveretCpWatts !== null && leveretCpWatts > 0) {
    return leveretCpWatts;
  }
  if (input.strydCpWatts !== null && input.strydCpWatts > 0) {
    return input.strydCpWatts;
  }
  if (input.averagePowerW !== null && input.averagePowerW > 0) {
    return input.averagePowerW;
  }
  return null;
};

const computeStoredRunLoad = (
  input: {
    readonly strydCpWatts: number | null;
    readonly averagePowerW: number | null;
    readonly powerW: ReadonlyArray<number | null>;
    readonly durationSec: number;
  },
  leveretCpWatts: number | null,
): number => {
  const effectiveCp = resolveEffectiveCpForLoad(leveretCpWatts, input);
  if (effectiveCp !== null && input.powerW.length > 0) {
    const result = computeRunLoad(input.powerW, effectiveCp);
    if (result.validSeconds > 0) {
      return Math.round(result.load * 10) / 10;
    }
  }
  return input.durationSec > 0 ? Math.round((input.durationSec / 60) * 10) / 10 : 0;
};

const recomputeFitnessDaily = <R>(
  sql: UserStoreSql<R>,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const runRows = yield* sql.exec("SELECT started_at, load FROM runs ORDER BY started_at ASC");
    const dailyLoads: Array<DailyLoadInput> = [];
    for (const raw of runRows) {
      const row = yield* decodeRow(RunStoredLoadRow, "recomputeFitnessDaily", raw);
      dailyLoads.push({
        date: isoDateOf(row.started_at),
        load: row.load,
      });
    }

    yield* sql.exec("DELETE FROM fitness_daily");
    const series = computeFitnessSeries(dailyLoads);
    for (const point of series) {
      yield* sql.exec(
        `INSERT INTO fitness_daily (date, load, fitness, fatigue, form, change_seq)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          point.date,
          Math.round(point.load * 10) / 10,
          Math.round(point.fitness * 10) / 10,
          Math.round(point.fatigue * 10) / 10,
          Math.round(point.form * 10) / 10,
          changeSeq,
        ],
      );
    }
  });

const insertRunChildren = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    for (const bp of input.bestPowers) {
      yield* sql.exec(
        "INSERT OR REPLACE INTO run_best_powers (run_id, duration_sec, watts) VALUES (?, ?, ?)",
        [input.id, bp.durationSec, bp.watts],
      );
    }

    for (const effort of input.bestEfforts ?? []) {
      yield* sql.exec(
        `INSERT OR REPLACE INTO best_efforts (
          run_id, distance_m, elapsed_seconds, date, avg_power, avg_hr
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          input.id,
          effort.distanceM,
          effort.elapsedSeconds,
          effort.date,
          effort.avgPower,
          effort.avgHr,
        ],
      );
    }

    for (const step of input.stepResults ?? []) {
      yield* sql.exec(
        `INSERT OR REPLACE INTO run_step_results (
          run_id, step_index, name, kind, started_at_sec, ended_at_sec,
          actual_duration_sec, actual_distance_m, average_power_w,
          average_heart_rate_bpm, average_speed_mps, planned_duration_sec,
          planned_distance_m, planned_min_power_w, planned_max_power_w, in_target_pct
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.id,
          step.stepIndex,
          step.name,
          step.kind,
          step.startedAtSec,
          step.endedAtSec,
          step.actualDurationSec,
          step.actualDistanceM,
          step.averagePowerW,
          step.averageHeartRateBpm,
          step.averageSpeedMps,
          step.plannedDurationSec,
          step.plannedDistanceM,
          step.plannedMinPowerW,
          step.plannedMaxPowerW,
          step.inTargetPct,
        ],
      );
    }
  });

const buildRunInsertParams = (
  input: RecordRunInput,
  runLoad: number,
  signatureJson: string,
  changeSeq: number,
): ReadonlyArray<string | number | null> => [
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
  runLoad,
  signatureJson,
  input.sampleObjectKey,
  input.sampleSha256,
  input.originalObjectKey,
  input.originalSha256,
  changeSeq,
  input.family ?? null,
  input.title ?? null,
  input.shoeId ?? null,
  input.effort ?? null,
  input.note ?? null,
  input.surface ?? null,
  input.decouplingPct ?? null,
  input.efficiencyWPerBpm ?? null,
];

const insertRunAndUpdateFitness = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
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

    const runDate = isoDateOf(input.startedAt);
    const existingCurves = yield* loadDatedPowerCurves(sql);
    const allCurves: ReadonlyArray<DatedPowerCurve> = [
      ...existingCurves,
      {
        date: runDate,
        points: Arr.map(input.bestPowers, (bp) => ({
          durationSeconds: bp.durationSec,
          watts: bp.watts,
        })),
      },
    ];
    const cpFit = fitCriticalPowerFromWindow(allCurves, runDate);
    const leveretCpWatts = cpFit.status === "fitted" ? Math.round(cpFit.cpWatts * 10) / 10 : null;
    const runLoad = computeStoredRunLoad(input, leveretCpWatts);

    yield* sql.exec(
      `INSERT INTO runs (
        id, source_id, filename, started_at, duration_sec, distance_m,
        average_power_w, max_power_w, average_heart_rate_bpm, max_heart_rate_bpm,
        average_speed_mps, average_cadence_spm, elevation_gain_m, stryd_cp_watts,
        load, signature_64, sample_object_key, sample_sha256, original_object_key,
        original_sha256, change_seq, family, title, shoe_id, effort, note, surface,
        decoupling_pct, efficiency_w_per_bpm
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      buildRunInsertParams(input, runLoad, signatureJson, changeSeq),
    );

    yield* insertRunChildren(sql, input);

    yield* sql.exec(
      `INSERT INTO cp_history (id, date, run_id, leveret_cp_watts, stryd_cp_watts, change_seq)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [`cp:${input.id}`, runDate, input.id, leveretCpWatts, input.strydCpWatts, changeSeq],
    );

    yield* recomputeFitnessDaily(sql, changeSeq);
    return changeSeq;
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

      const changeSeq = yield* insertRunAndUpdateFitness(sql, input);
      return {
        runId: input.id,
        deduplicated: false,
        changeSeq,
      };
    }),
  );

/**
 * Idempotently records a watch recording upload keyed by `input.id` (ADR 0006):
 * - same `id` and same `originalSha256` -> `deduplicated` (no state mutation);
 * - same `id` and different `originalSha256` -> `conflict` (HTTP 409);
 * - new `id` -> inserts run, power curve, step results, CP history, and fitness.
 */
export const recordWatchRecording = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<RecordWatchRecordingResult, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existingRows = yield* sql.exec(
        "SELECT id, original_sha256, change_seq FROM runs WHERE id = ?",
        [input.id],
      );
      const existing = Arr.head(existingRows);
      if (Option.isSome(existing)) {
        const row = yield* decodeRow(
          RawExistingRunHashRow,
          "recordWatchRecording.existing",
          existing.value,
        );
        if (row.original_sha256 === input.originalSha256) {
          return {
            status: "deduplicated" as const,
            runId: row.id,
            sha256: row.original_sha256,
            changeSeq: row.change_seq,
          };
        }
        return {
          status: "conflict" as const,
          runId: row.id,
          existingSha256: row.original_sha256,
        };
      }

      const changeSeq = yield* insertRunAndUpdateFitness(sql, input);
      return {
        status: "created" as const,
        runId: input.id,
        sha256: input.originalSha256,
        changeSeq,
      };
    }),
  );

const toStepResult = (row: typeof RawStepResultRow.Type): RunStepResult => ({
  stepIndex: row.step_index,
  name: row.name,
  kind: row.kind,
  startedAtSec: row.started_at_sec,
  endedAtSec: row.ended_at_sec,
  actualDurationSec: row.actual_duration_sec,
  actualDistanceM: row.actual_distance_m,
  averagePowerW: row.average_power_w,
  averageHeartRateBpm: row.average_heart_rate_bpm,
  averageSpeedMps: row.average_speed_mps,
  plannedDurationSec: row.planned_duration_sec,
  plannedDistanceM: row.planned_distance_m,
  plannedMinPowerW: row.planned_min_power_w,
  plannedMaxPowerW: row.planned_max_power_w,
  inTargetPct: row.in_target_pct,
});

const hydrateRun = (
  raw: typeof RawRunRow.Type,
  bestPowers: ReadonlyArray<BestPowerInput>,
  stepResults: ReadonlyArray<RunStepResult>,
): Effect.Effect<StoredRun, UserStoreError> =>
  Effect.gen(function* () {
    const signature64 = yield* decodeRow(
      SignatureJsonSchema,
      "hydrateRun.signature64",
      raw.signature_64,
    );
    const originalSummary =
      raw.original_summary_json === null
        ? null
        : yield* decodeRow(
            OriginalRunSummaryJsonSchema,
            "hydrateRun.originalSummary",
            raw.original_summary_json,
          );
    const weather =
      raw.weather_json === null
        ? null
        : yield* decodeRow(WeatherJsonSchema, "hydrateRun.weather", raw.weather_json);
    return {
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
      load: raw.load,
      signature64,
      bestPowers,
      stepResults,
      family: raw.family,
      title: raw.title,
      shoeId: raw.shoe_id,
      effort: raw.effort,
      note: raw.note,
      surface: raw.surface,
      decouplingPct: raw.decoupling_pct,
      efficiencyWPerBpm: raw.efficiency_w_per_bpm,
      sampleObjectKey: raw.sample_object_key,
      sampleSha256: raw.sample_sha256,
      originalObjectKey: raw.original_object_key,
      originalSha256: raw.original_sha256,
      trimStartSec: raw.trim_start_sec,
      trimEndSec: raw.trim_end_sec,
      originalDurationSec: raw.original_duration_sec,
      originalSummary,
      weather,
      changeSeq: raw.change_seq,
    };
  });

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
    const stepRows = yield* sql.exec("SELECT * FROM run_step_results ORDER BY step_index ASC");

    const bpByRun = new Map<string, Array<BestPowerInput>>();
    for (const raw of bpRows) {
      const bp = yield* decodeRow(RawBestPowerRow, "listRuns.bestPowers", raw);
      const list = bpByRun.get(bp.run_id) ?? [];
      list.push({ durationSec: bp.duration_sec, watts: bp.watts });
      bpByRun.set(bp.run_id, list);
    }

    const stepsByRun = new Map<string, Array<RunStepResult>>();
    for (const raw of stepRows) {
      const step = yield* decodeRow(RawStepResultRow, "listRuns.stepResults", raw);
      const list = stepsByRun.get(step.run_id) ?? [];
      list.push(toStepResult(step));
      stepsByRun.set(step.run_id, list);
    }

    return yield* Effect.forEach(runRows, (raw) =>
      Effect.flatMap(decodeRow(RawRunRow, "listRuns.runs", raw), (decoded) =>
        hydrateRun(decoded, bpByRun.get(decoded.id) ?? [], stepsByRun.get(decoded.id) ?? []),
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
    const stepRows = yield* sql.exec(
      "SELECT * FROM run_step_results WHERE run_id = ? ORDER BY step_index ASC",
      [runId],
    );
    const stepResults = yield* Effect.forEach(stepRows, (raw) =>
      Effect.map(decodeRow(RawStepResultRow, "getRun.stepResults", raw), toStepResult),
    );
    return yield* hydrateRun(decoded, bestPowers, stepResults);
  });

const assertShoeExists = <R>(
  sql: UserStoreSql<R>,
  shoeId: string | null,
): Effect.Effect<void, UserStoreError, R> =>
  shoeId === null
    ? Effect.void
    : Effect.gen(function* () {
        const shoeRows = yield* sql.exec("SELECT id FROM shoes WHERE id = ?", [shoeId]);
        if (shoeRows.length === 0) {
          return yield* new UserStoreError({
            operation: "updateRun.shoeCheck",
            message: `Shoe ${shoeId} does not exist.`,
          });
        }
      });

/** Updates editable metadata fields on a run and advances `change_seq`. */
export const updateRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  patch: StoredRunPatch,
): Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const existing = yield* getRun(sql, runId);
      if (existing === null) {
        return null;
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      const next: StoredRun = {
        ...existing,
        title: patch.title !== undefined ? patch.title : existing.title,
        family: patch.family !== undefined ? patch.family : existing.family,
        shoeId: patch.shoeId !== undefined ? patch.shoeId : existing.shoeId,
        effort: patch.effort !== undefined ? patch.effort : existing.effort,
        note: patch.note !== undefined ? patch.note : existing.note,
        surface: patch.surface !== undefined ? patch.surface : existing.surface,
        changeSeq,
      };
      yield* assertShoeExists(sql, next.shoeId);

      yield* sql.exec(
        `UPDATE runs
         SET title = ?, family = ?, shoe_id = ?, effort = ?, note = ?, surface = ?, change_seq = ?
         WHERE id = ?`,
        [
          next.title,
          next.family,
          next.shoeId,
          next.effort,
          next.note,
          next.surface,
          changeSeq,
          runId,
        ],
      );

      return next;
    }),
  );

const RunCpRecomputeRow = Schema.Struct({
  id: Schema.String,
  started_at: Schema.Finite,
  load: Schema.Finite,
  leveret_cp_watts: Schema.NullOr(Schema.Finite),
});

const recomputeCpAndLoadFromDate = <R>(
  sql: UserStoreSql<R>,
  fromDate: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const curves = yield* loadDatedPowerCurves(sql);
    const runRows = yield* sql.exec(
      `SELECT r.id, r.started_at, r.load, c.leveret_cp_watts
       FROM runs r
       LEFT JOIN cp_history c ON c.run_id = r.id
       ORDER BY r.started_at ASC`,
    );

    for (const raw of runRows) {
      const row = yield* decodeRow(RunCpRecomputeRow, "deleteRun.recomputeCp", raw);
      const runDate = isoDateOf(row.started_at);
      if (runDate < fromDate) {
        continue;
      }
      const cpFit = fitCriticalPowerFromWindow(curves, runDate);
      const nextCp = cpFit.status === "fitted" ? Math.round(cpFit.cpWatts * 10) / 10 : null;
      yield* sql.exec(
        "UPDATE cp_history SET leveret_cp_watts = ?, change_seq = ? WHERE run_id = ?",
        [nextCp, changeSeq, row.id],
      );
      if (
        row.leveret_cp_watts !== null &&
        row.leveret_cp_watts > 0 &&
        nextCp !== null &&
        nextCp > 0 &&
        row.leveret_cp_watts !== nextCp
      ) {
        const ratio = row.leveret_cp_watts / nextCp;
        const nextLoad = Math.round(row.load * ratio * ratio * 10) / 10;
        yield* sql.exec("UPDATE runs SET load = ?, change_seq = ? WHERE id = ?", [
          nextLoad,
          changeSeq,
          row.id,
        ]);
      }
    }
  });

/** Deletes a run and its derived rows, recomputes CP, load, and fitness_daily, and advances `change_seq`. */
export const deleteRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<DeleteEntityResult | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existingRows = yield* sql.exec("SELECT id, started_at FROM runs WHERE id = ?", [runId]);
      if (existingRows.length === 0) {
        return null;
      }
      const deletedRow = yield* decodeRow(RunDateRow, "deleteRun.existing", existingRows[0]);
      const deletedDate = isoDateOf(deletedRow.started_at);
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("DELETE FROM stretch_attempts WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM best_efforts WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM run_best_powers WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM run_step_results WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM cp_history WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM runs WHERE id = ?", [runId]);
      yield* recomputeCpAndLoadFromDate(sql, deletedDate, changeSeq);
      yield* recomputeFitnessDaily(sql, changeSeq);
      return { deletedId: runId, changeSeq };
    }),
  );

const replaceRunDerivedTables = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  update: StoredRunMetricsUpdate,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    yield* sql.exec("DELETE FROM run_best_powers WHERE run_id = ?", [runId]);
    for (const bp of update.bestPowers) {
      yield* sql.exec(
        "INSERT OR REPLACE INTO run_best_powers (run_id, duration_sec, watts) VALUES (?, ?, ?)",
        [runId, bp.durationSec, bp.watts],
      );
    }
    yield* sql.exec("DELETE FROM best_efforts WHERE run_id = ?", [runId]);
    for (const effort of update.bestEfforts) {
      yield* sql.exec(
        `INSERT OR REPLACE INTO best_efforts (
          run_id, distance_m, elapsed_seconds, date, avg_power, avg_hr
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          runId,
          effort.distanceM,
          effort.elapsedSeconds,
          effort.date,
          effort.avgPower,
          effort.avgHr,
        ],
      );
    }
  });

const resolveUpdatedRunLoad = (
  existing: StoredRun,
  update: StoredRunMetricsUpdate,
  leveretCpWatts: number | null,
): number =>
  computeStoredRunLoad(
    {
      strydCpWatts: existing.strydCpWatts,
      averagePowerW: update.averagePowerW,
      powerW: update.powerW,
      durationSec: update.durationSec,
    },
    leveretCpWatts,
  );

/**
 * Applies recomputed run metrics from a non-destructive trim or restore,
 * replaces `run_best_powers` and `best_efforts`, and recomputes CP, load,
 * and `fitness_daily` while keeping the original recording references intact.
 */
export const applyRunMetricsUpdate = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  update: StoredRunMetricsUpdate,
): Effect.Effect<StoredRun | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const existing = yield* getRun(sql, runId);
      if (existing === null) {
        return null;
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      const signatureJson = yield* Schema.encodeUnknownEffect(SignatureJsonSchema)(
        update.signature64,
      ).pipe(
        Effect.mapError(
          (error) =>
            new UserStoreError({
              operation: "applyRunMetricsUpdate.encodeSignature",
              message: String(error),
            }),
        ),
      );

      yield* replaceRunDerivedTables(sql, runId, update);

      const runDate = isoDateOf(existing.startedAt);
      const curves = yield* loadDatedPowerCurves(sql);
      const cpFit = fitCriticalPowerFromWindow(curves, runDate);
      const leveretCpWatts = cpFit.status === "fitted" ? Math.round(cpFit.cpWatts * 10) / 10 : null;
      const nextLoad = resolveUpdatedRunLoad(existing, update, leveretCpWatts);

      const nextOriginalSummary =
        update.trimStartSec === null
          ? null
          : (existing.originalSummary ?? {
              durationSec: existing.durationSec,
              distanceM: existing.distanceM,
              averagePowerW: existing.averagePowerW,
              maxPowerW: existing.maxPowerW,
              averageHeartRateBpm: existing.averageHeartRateBpm,
              maxHeartRateBpm: existing.maxHeartRateBpm,
              averageSpeedMps: existing.averageSpeedMps,
              averageCadenceSpm: existing.averageCadenceSpm,
              elevationGainM: existing.elevationGainM,
              decouplingPct: existing.decouplingPct,
              efficiencyWPerBpm: existing.efficiencyWPerBpm,
            });
      const originalSummaryJson =
        nextOriginalSummary === null
          ? null
          : yield* Schema.encodeUnknownEffect(OriginalRunSummaryJsonSchema)(
              nextOriginalSummary,
            ).pipe(
              Effect.mapError(
                (error) =>
                  new UserStoreError({
                    operation: "applyRunMetricsUpdate.encodeOriginalSummary",
                    message: String(error),
                  }),
              ),
            );

      yield* sql.exec(
        `UPDATE runs
         SET duration_sec = ?,
             distance_m = ?,
             average_power_w = ?,
             max_power_w = ?,
             average_heart_rate_bpm = ?,
             max_heart_rate_bpm = ?,
             average_speed_mps = ?,
             average_cadence_spm = ?,
             elevation_gain_m = ?,
             load = ?,
             signature_64 = ?,
             decoupling_pct = ?,
             efficiency_w_per_bpm = ?,
             trim_start_sec = ?,
             trim_end_sec = ?,
             original_duration_sec = ?,
             original_summary_json = ?,
             change_seq = ?
         WHERE id = ?`,
        [
          update.durationSec,
          update.distanceM,
          update.averagePowerW,
          update.maxPowerW,
          update.averageHeartRateBpm,
          update.maxHeartRateBpm,
          update.averageSpeedMps,
          update.averageCadenceSpm,
          update.elevationGainM,
          nextLoad,
          signatureJson,
          update.decouplingPct,
          update.efficiencyWPerBpm,
          update.trimStartSec,
          update.trimEndSec,
          update.originalDurationSec,
          originalSummaryJson,
          changeSeq,
          runId,
        ],
      );

      yield* sql.exec(
        "UPDATE cp_history SET leveret_cp_watts = ?, change_seq = ? WHERE run_id = ?",
        [leveretCpWatts, changeSeq, runId],
      );
      yield* recomputeCpAndLoadFromDate(sql, runDate, changeSeq);
      yield* recomputeFitnessDaily(sql, changeSeq);

      return yield* getRun(sql, runId);
    }),
  );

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

/**
 * Stores the WeatherKit conditions at the start of a run and advances
 * `change_seq`. Returns `false` when the run does not exist.
 */
export const setRunWeather = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  weather: RunWeather,
): Effect.Effect<boolean, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existing = yield* sql.exec("SELECT id FROM runs WHERE id = ?", [runId]);
      if (existing.length === 0) {
        return false;
      }
      const weatherJson = yield* Schema.encodeUnknownEffect(WeatherJsonSchema)(weather).pipe(
        Effect.mapError(
          (error) => new UserStoreError({ operation: "setRunWeather", message: String(error) }),
        ),
      );
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("UPDATE runs SET weather_json = ?, change_seq = ? WHERE id = ?", [
        weatherJson,
        changeSeq,
        runId,
      ]);
      return true;
    }),
  );

/** Tables with a foreign key to another table of the store. The purge drops them first. */
const CHILD_TABLES: ReadonlyArray<string> = [
  "planned_runs",
  "run_best_powers",
  "run_step_results",
  "cp_history",
  "best_efforts",
  "stretch_attempts",
];

const TableNameRow = Schema.Struct({ name: Schema.String });

/**
 * Drops every table of the user store, the child tables first, and returns
 * the number of runs that the store held. A purged store is empty: the next
 * call that migrates it creates empty tables again.
 */
export const purgeUserStoreData = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<{ readonly runs: number }, UserStoreError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const rows = yield* sql.exec(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
      );
      const names = yield* Effect.forEach(rows, (row) =>
        Effect.map(decodeRow(TableNameRow, "purgeUserStoreData.tables", row), (r) => r.name),
      );
      const runs = Arr.contains(names, "runs")
        ? Arr.length(yield* sql.exec("SELECT id FROM runs"))
        : 0;
      const ordered = [
        ...Arr.filter(CHILD_TABLES, (name) => Arr.contains(names, name)),
        ...Arr.filter(names, (name) => !Arr.contains(CHILD_TABLES, name)),
      ];
      for (const name of ordered) {
        yield* sql.exec(`DROP TABLE IF EXISTS "${name}"`);
      }
      return { runs };
    }),
  );

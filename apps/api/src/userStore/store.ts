/**
 * Versioned SQLite migrations and monotonic change-sequence operations for a
 * single user store. All SQL runs through `UserStoreSql`, so the same logic
 * executes in the Durable Object and in unit tests.
 */
import { StepKind } from "@leveret/contract/PreparedRun";
import {
  RUN_TRASH_DAYS,
  RunEffort,
  RunLoadBasis,
  RunPowerSource,
  RunSignature64,
  RunStepResult,
  RunSurface,
  RunWeather,
} from "@leveret/contract/Runs";
import {
  isDuplicateRun,
  type RunTimeWindow,
  type SourceRun,
  takesPlaceOf,
} from "@leveret/ingest/Duplicate";
import {
  CRITICAL_POWER_MAX_DURATION_SECONDS,
  CRITICAL_POWER_MIN_DURATION_SECONDS,
  CRITICAL_POWER_WINDOW_DAYS,
  type DatedPowerCurve,
  isInCriticalPowerWindow,
} from "@leveret/models/CriticalPower";
import { computeFitnessSeries, type DailyLoadInput } from "@leveret/models/Fitness";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import { computeRunLoad } from "@leveret/models/Load";
import {
  chooseLoadBasis,
  isOnActiveScale,
  type LoadBasis,
  type MeasuredPowerSource,
} from "@leveret/models/PowerSource";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import {
  decodeRow,
  PlanWriteError,
  type BestPowerInput,
  type DeleteEntityResult,
  DeletedRunIdError,
  LATEST_SCHEMA_VERSION,
  type MigrateResult,
  type RecordRunInput,
  type RecordRunResult,
  type RecordWatchRecordingResult,
  RunFamily,
  type StoredCpHistory,
  type StoredFitnessDaily,
  type StoredFitnessReport,
  type StoredList,
  type StoredRun,
  type StoredRunList,
  type StoredRunMetricsUpdate,
  type StoredRunPatch,
  type SqlParam,
  type SqlRow,
  USER_STORE_MIGRATIONS,
  UserStoreError,
  UserStoreMigrationError,
  type UserStoreSnapshot,
  type UserStoreSql,
} from "./schema.ts";
import {
  type CpFits,
  makeCpFits,
  readActiveSource,
  type StoredFit,
  type StoredPowerCurve,
} from "./activeSource.ts";
import { effectiveCpWatts } from "../plan/effectiveCp.ts";
import { cpSettingOn, type DayCpSetting, FITTED_CP, readUsableCpSettings } from "./cpSettings.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale, recordCpSetting } from "./predictionState.ts";
import { isRaceRun, RaceChoice, type RaceGoal, raceMarkOf, readRaceGoal } from "./raceMark.ts";
import { closeUserStore } from "./closed.ts";
import { forgetRunMatches, queueRun, queueTrimmedRun, saveRunBox } from "./stretchQueue.ts";
import { linkRecording, moveLink, releaseRun } from "./runLink.ts";
import { readRunRows } from "./trashRows.ts";
import {
  addDays,
  DEFAULT_TIME_ZONE,
  isRecordingDay,
  isTimeZone,
  localDateOf,
  StoredMoment,
} from "../time/localDate.ts";

const MetaValueRow = Schema.Struct({ value: Schema.Finite });

const NullableFinite = Schema.NullOr(Schema.Finite);

const RawRunRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  filename: Schema.String,
  started_at: StoredMoment,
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
  scheduled_run_id: Schema.NullOr(Schema.String),
  time_zone: Schema.NullOr(Schema.String),
  local_date: Schema.NullOr(Schema.String),
  race_choice: Schema.NullOr(RaceChoice),
  power_source: RunPowerSource,
  load_basis: Schema.NullOr(RunLoadBasis),
  cp_watts: NullableFinite,
});

const RawRunCandidateRow = Schema.Struct({
  id: Schema.String,
  source_id: Schema.String,
  started_at: Schema.Finite,
  duration_sec: Schema.Finite,
  change_seq: Schema.Finite,
});

/** The values that the runner gives to a run. The title can also come from the export of an import. */
const RUNNER_VALUES = {
  title: Schema.NullOr(Schema.String),
  family: Schema.NullOr(RunFamily),
  shoe_id: Schema.NullOr(Schema.NonEmptyString),
  effort: Schema.NullOr(RunEffort),
  note: Schema.NullOr(Schema.String),
  surface: Schema.NullOr(RunSurface),
  race_choice: Schema.NullOr(RaceChoice),
};

const RUNNER_COLUMNS = Struct.keys(RUNNER_VALUES);

const RawImportRow = Schema.Struct({
  ...RawRunCandidateRow.fields,
  distance_m: Schema.Finite,
  trim_start_sec: NullableFinite,
  trim_end_sec: NullableFinite,
  ...RUNNER_VALUES,
});

/** The columns of `RawImportRow`. */
const IMPORT_COLUMNS = Arr.join(Struct.keys(RawImportRow.fields), ", ");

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
  is_lap: Schema.Finite,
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

const RawKnownRecordingRow = Schema.Struct({
  original_sha256: Schema.String,
  change_seq: Schema.Finite,
  deleted: Schema.Finite,
});

const RawDeletedRunRow = Schema.Struct({
  change_seq: Schema.Finite,
});

const RawFitnessDailyRow = Schema.Struct({
  date: Schema.String,
  load: Schema.Finite,
  fitness: Schema.Finite,
  fatigue: Schema.Finite,
  form: Schema.Finite,
});

export const RawCpHistoryRow = Schema.Struct({
  date: Schema.String,
  run_id: Schema.String,
  leveret_cp_watts: NullableFinite,
  stryd_cp_watts: NullableFinite,
  w_prime_joules: NullableFinite,
});

const SignatureJsonSchema = Schema.fromJsonString(RunSignature64);

const RunIdRow = Schema.Struct({ id: Schema.String });

/** The column with the identifiers of runs. */
export const RunIdsJson = Schema.fromJsonString(Schema.Array(Schema.String));

const encodeRunIds = (ids: ReadonlyArray<string>): Effect.Effect<string, UserStoreError> =>
  Effect.mapError(
    Schema.encodeEffect(RunIdsJson)(ids),
    (error) => new UserStoreError({ operation: "deleteRun.duplicates", message: String(error) }),
  );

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

/** The value of a read, or none for a read that fails. The log names the read, without stored data. */
export const orLogged = <A, E, R>(
  read: Effect.Effect<A, E | UserStoreError, R>,
): Effect.Effect<Option.Option<A>, E, R> =>
  read.pipe(
    Effect.asSome,
    Effect.catchIf(Schema.is(UserStoreError), ({ operation }) =>
      Effect.as(Effect.logError("A stored value does not read", { operation }), Option.none()),
    ),
  );

/** The value of a row, or none for a row that does not decode. */
export const readableRow = <A, R>(
  row: SqlRow,
  decode: (row: SqlRow) => Effect.Effect<A, UserStoreError, R>,
): Effect.Effect<Option.Option<A>, never, R> =>
  decode(row).pipe(
    Effect.asSome,
    Effect.catch(({ operation }) =>
      Effect.as(
        Effect.logError("A stored row does not decode", { operation, id: row["id"] }),
        Option.none(),
      ),
    ),
  );

/**
 * The rows of a list that decode. A row that does not decode leaves the list
 * and gives an error in the log, so one bad row never hides the others. Use
 * it only where another document names the row, and say which one. Else use
 * `readableList`.
 */
export const readableRows = <A, R>(
  rows: ReadonlyArray<SqlRow>,
  decode: (row: SqlRow) => Effect.Effect<A, UserStoreError, R>,
): Effect.Effect<ReadonlyArray<A>, never, R> =>
  Effect.map(
    Effect.forEach(rows, (row) => readableRow(row, decode)),
    Arr.getSomes,
  );

/** The text of a column, or an empty text for another type. */
export const textOf = (value: SqlParam | undefined): string =>
  Predicate.isString(value) ? value : "";

/** The rows of a list that decode, and the identifier of each row that does not. */
export const readableList = <A, R>(
  rows: ReadonlyArray<SqlRow>,
  decode: (row: SqlRow) => Effect.Effect<A, UserStoreError, R>,
  idColumn = "id",
): Effect.Effect<StoredList<A>, never, R> =>
  Effect.map(
    Effect.forEach(rows, (row) =>
      Effect.map(
        readableRow(row, decode),
        Result.fromOption(() => textOf(row[idColumn])),
      ),
    ),
    (results) => {
      const [items, unreadableIds] = Arr.partition(results, (result) => result);
      return { items, unreadableIds };
    },
  );

export const readMetaInteger = <R>(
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
        yield* completeMigration(
          sql,
          (version) => previousVersion < version && currentVersion >= version,
        );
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

const TimeZoneRow = Schema.Struct({ time_zone: Schema.String });

/** The time zone of the user settings. */
export const readTimeZone = <R>(sql: UserStoreSql<R>): Effect.Effect<string, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT time_zone FROM user_settings WHERE id = 1"));
    return Option.isNone(first)
      ? DEFAULT_TIME_ZONE
      : (yield* decodeRow(TimeZoneRow, "readTimeZone", first.value)).time_zone;
  });

interface RunDay {
  readonly started_at: number;
  readonly local_date: string | null;
}

/**
 * The day of a run. A run from before migration 10 has no stored day until
 * the first zone of the settings, and gets the day in the current zone.
 */
export const runDayOf = (row: RunDay, settingsZone: string): string =>
  row.local_date ?? localDateOf(row.started_at, settingsZone);

/** The zone that a new run stores: the zone of the client, else the zone of the settings. */
const resolveRunZone = <R>(
  sql: UserStoreSql<R>,
  clientZone: string | null,
): Effect.Effect<string, UserStoreError, R> =>
  clientZone !== null && isTimeZone(clientZone) ? Effect.succeed(clientZone) : readTimeZone(sql);

const RunDateRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
});

const RunStoredLoadRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  load: Schema.Finite,
});

/** The runs from a day on, and the runs without a stored day. `null` gives each run. */
const FROM_DAY = "(? IS NULL OR local_date IS NULL OR local_date >= ?)";

/**
 * The points of each power curve that a critical power fit can use. A point
 * that does not decode is not in its curve, so it never stops a write of
 * another run. `GET /fitness` names its run in `unreadableCpIds`. With a first
 * day, the runs before that day have no points.
 */
export const readCurvePoints = <R>(
  sql: UserStoreSql<R>,
  firstDay: string | null = null,
): Effect.Effect<ReadonlyMap<string, DatedPowerCurve["points"]>, UserStoreError, R> =>
  Effect.gen(function* () {
    const points = yield* readableRows(
      yield* sql.exec(
        `SELECT run_id AS id, run_id, duration_sec, watts FROM run_best_powers
         WHERE duration_sec BETWEEN ? AND ?
           AND run_id IN (SELECT id FROM runs WHERE ${FROM_DAY})
         ORDER BY duration_sec ASC`,
        [
          CRITICAL_POWER_MIN_DURATION_SECONDS,
          CRITICAL_POWER_MAX_DURATION_SECONDS,
          firstDay,
          firstDay,
        ],
      ),
      (raw) => decodeRow(RawBestPowerRow, "readCurvePoints", raw),
    );
    const byRun = new Map<string, Array<DatedPowerCurve["points"][number]>>();
    for (const point of points) {
      const list = byRun.get(point.run_id) ?? [];
      list.push({ durationSeconds: point.duration_sec, watts: point.watts });
      byRun.set(point.run_id, list);
    }
    return byRun;
  });

const CurveRunRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  power_source: RunPowerSource,
});

/**
 * The fits for the days from `firstDay` on, or for each day. A run whose day
 * or source does not read is not in them, and `GET /fitness` names it in
 * `unreadableIds`.
 */
const loadCpFits = <R>(
  sql: UserStoreSql<R>,
  active: MeasuredPowerSource | null,
  firstDay: string | null,
): Effect.Effect<CpFits, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    const from = firstDay === null ? null : addDays(firstDay, -CRITICAL_POWER_WINDOW_DAYS);
    const pointsByRun = yield* readCurvePoints(sql, from);
    const runs = yield* readableRows(
      yield* sql.exec(
        `SELECT id, started_at, local_date, power_source FROM runs WHERE ${FROM_DAY}`,
        [from, from],
      ),
      (raw) => decodeRow(CurveRunRow, "loadCpFits.runs", raw),
    );
    const curves: ReadonlyArray<StoredPowerCurve> = Arr.map(runs, (row) => ({
      runId: row.id,
      date: runDayOf(row, settingsZone),
      powerSource: row.power_source,
      points: pointsByRun.get(row.id) ?? [],
    }));
    return makeCpFits(curves, active);
  });

/** The load of a run without power: one for each minute. */
const durationLoad = (durationSec: number): number =>
  durationSec > 0 ? Math.round((durationSec / 60) * 10) / 10 : 0;

/**
 * The load of a run at 1 W of critical power, or `null` without power
 * samples. The load goes with one over the square of critical power, so this
 * base gives the load for each critical power without the samples.
 */
export const loadBaseOf = (powerW: ReadonlyArray<number | null>): number | null => {
  const { load, validSeconds } = computeRunLoad(powerW, 1);
  return validSeconds > 0 ? load : null;
};

/** The stored values of a run that give its load. */
interface StoredLoad {
  readonly loadBase: number | null;
  readonly durationSec: number;
  readonly powerSource: RunPowerSource;
  readonly strydCpWatts: number | null;
  readonly averagePowerW: number | null;
}

/** What gives the critical power of a run on its day. */
interface CpSources {
  readonly active: MeasuredPowerSource | null;
  readonly fits: CpFits;
  readonly settingOn: (date: string) => DayCpSetting;
}

/** Tells if two power sources have one scale. A source that is not known has each scale. */
const isSameScale = (one: MeasuredPowerSource | null, other: MeasuredPowerSource | null): boolean =>
  one === null || other === null || one === other;

/** The load of a run with one decimal, and what it comes from. */
interface RunLoad {
  readonly load: number;
  /** `null` before the first computation. */
  readonly basis: LoadBasis | null;
}

/**
 * The critical powers that can give the load of a run. A run of the source
 * that is not active uses the fit of its own source, and the active one only
 * as an estimate. The critical power of Stryd is on the scale of a pod.
 */
const loadCandidates = (
  { averagePowerW, powerSource, strydCpWatts }: StoredLoad,
  date: string,
  fits: CpFits,
  active: MeasuredPowerSource | null,
): Parameters<typeof chooseLoadBasis>[0] => {
  const activeCpWatts = fits.onActiveScale(date).cpWatts;
  const isOwnActive = isOnActiveScale(powerSource, active);
  const ownCpWatts =
    powerSource === "unknown" || isOwnActive
      ? activeCpWatts
      : fits.ofSource(powerSource, date).cpWatts;
  const otherCpWatts = isOwnActive
    ? powerSource === "unknown"
      ? null
      : fits.ofSource(powerSource === "pod" ? "watch" : "pod", date).cpWatts
    : activeCpWatts;
  return powerSource === "watch"
    ? {
        ownCpWatts,
        strydCpWatts: null,
        otherCpWatts: otherCpWatts ?? strydCpWatts,
        averagePowerW,
      }
    : { ownCpWatts, strydCpWatts, otherCpWatts, averagePowerW };
};

/**
 * The critical power in use on the day of a run, on the scale of its power
 * source: the manual value of that day when it has this scale, else the fit
 * of the source. `null` without one of these.
 */
const cpInUse = (
  stored: StoredLoad,
  date: string,
  { active, fits, settingOn }: CpSources,
): number | null => {
  const setting = settingOn(date);
  const runScale = stored.powerSource === "unknown" ? active : stored.powerSource;
  const { ownCpWatts } = loadCandidates(stored, date, fits, active);
  return effectiveCpWatts(
    isSameScale(runScale, setting.source ?? active) ? setting : FITTED_CP,
    ownCpWatts,
  );
};

/**
 * The load of a run. Each write uses this function on the unrounded base, so
 * an earlier critical power leaves no trace in the load. A run whose power
 * gives no load gets the load of its duration, so no run counts as rest.
 */
const storedRunLoad = (
  stored: StoredLoad,
  date: string,
  fits: CpFits,
  active: MeasuredPowerSource | null,
): RunLoad => {
  const chosen = chooseLoadBasis(loadCandidates(stored, date, fits, active));
  const load =
    chosen === null || stored.loadBase === null
      ? 0
      : Math.round((stored.loadBase / chosen.watts ** 2) * 10) / 10;
  return chosen === null || load <= 0
    ? { load: durationLoad(stored.durationSec), basis: "duration" }
    : { load, basis: chosen.basis };
};

/**
 * The load of each run with its day. The series has a row for each day, so a
 * run with an impossible day counts as unreadable.
 */
const readRunLoads = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredList<DailyLoadInput>, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    return yield* readableList(
      yield* sql.exec("SELECT id, started_at, local_date, load FROM runs ORDER BY started_at ASC"),
      (raw) =>
        decodeRow(RunStoredLoadRow, "readRunLoads", raw).pipe(
          Effect.map((row) => ({ date: runDayOf(row, settingsZone), load: row.load })),
          Effect.filterOrFail(
            ({ date }) => isRecordingDay(date),
            () => new UserStoreError({ operation: "readRunLoads", message: "Impossible day" }),
          ),
        ),
    );
  });

/**
 * Computes the daily load, fitness, fatigue and form again, from the runs that
 * read. `GET /fitness` names the other runs in `unreadableIds`.
 */
const recomputeFitnessDaily = <R>(
  sql: UserStoreSql<R>,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const { items: dailyLoads } = yield* readRunLoads(sql);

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
  runDate: string,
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
        [input.id, effort.distanceM, effort.elapsedSeconds, runDate, effort.avgPower, effort.avgHr],
      );
    }

    for (const step of input.stepResults ?? []) {
      yield* sql.exec(
        `INSERT OR REPLACE INTO run_step_results (
          run_id, step_index, name, kind, is_lap, started_at_sec, ended_at_sec,
          actual_duration_sec, actual_distance_m, average_power_w,
          average_heart_rate_bpm, average_speed_mps, planned_duration_sec,
          planned_distance_m, planned_min_power_w, planned_max_power_w, in_target_pct
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.id,
          step.stepIndex,
          step.name,
          step.kind,
          step.isLap === true ? 1 : 0,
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

/** The fields that the runner can set, in the order of the INSERT. */
const runLabelParams = (input: RecordRunInput): ReadonlyArray<string | number | null> => [
  input.family ?? null,
  input.title ?? null,
  input.shoeId ?? null,
  input.effort ?? null,
  input.note ?? null,
  input.surface ?? null,
];

const buildRunInsertParams = (
  input: RecordRunInput,
  signatureJson: string,
  changeSeq: number,
  timeZone: string,
  localDate: string,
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
  signatureJson,
  input.sampleObjectKey,
  input.sampleSha256,
  input.originalObjectKey,
  input.originalSha256,
  changeSeq,
  ...runLabelParams(input),
  input.decouplingPct ?? null,
  input.efficiencyWPerBpm ?? null,
  timeZone,
  localDate,
  loadBaseOf(input.powerW),
  input.powerSource ?? "unknown",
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

    const timeZone = yield* resolveRunZone(sql, input.timeZone ?? null);
    const runDate = localDateOf(input.startedAt, timeZone);
    const activeBefore = yield* readActiveSource(sql);

    yield* sql.exec(
      `INSERT INTO runs (
        id, source_id, filename, started_at, duration_sec, distance_m,
        average_power_w, max_power_w, average_heart_rate_bpm, max_heart_rate_bpm,
        average_speed_mps, average_cadence_spm, elevation_gain_m, stryd_cp_watts,
        load, signature_64, sample_object_key, sample_sha256, original_object_key,
        original_sha256, change_seq, family, title, shoe_id, effort, note, surface,
        decoupling_pct, efficiency_w_per_bpm, time_zone, local_date, load_base, power_source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      buildRunInsertParams(input, signatureJson, changeSeq, timeZone, runDate),
    );

    yield* insertRunChildren(sql, input, runDate);

    yield* sql.exec(
      `INSERT INTO cp_history (
         id, date, run_id, leveret_cp_watts, w_prime_joules, stryd_cp_watts, change_seq
       ) VALUES (?, ?, ?, NULL, NULL, ?, ?)`,
      [`cp:${input.id}`, runDate, input.id, input.strydCpWatts, changeSeq],
    );
    yield* recomputeModels(sql, { activeBefore, fromDate: runDate, changeSeq });
    if (input.box !== undefined) {
      yield* saveRunBox(sql, input.id, input.box);
    }
    yield* queueRun(sql, input.id);
    return changeSeq;
  });

/** The tombstone of a deleted run, or `null` when no run with this identifier was deleted. */
const findDeletedRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<DeleteEntityResult | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec("SELECT change_seq FROM deleted_runs WHERE id = ?", [runId]),
    );
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawDeletedRunRow, "findDeletedRun", first.value);
    return {
      deletedId: runId,
      changeSeq: row.change_seq,
    };
  });

/**
 * The identifier for an import: `baseId`, or after a delete the first of
 * `<baseId>_2`, `<baseId>_3` and so on without a tombstone. The same store
 * gives the same identifier.
 */
export const getImportRunId = <R>(
  sql: UserStoreSql<R>,
  baseId: string,
): Effect.Effect<string, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      let runId = baseId;
      for (let next = 2; (yield* findDeletedRun(sql, runId)) !== null; next += 1) {
        runId = `${baseId}_${next}`;
      }
      return runId;
    }),
  );

const windowOf = (row: typeof RawRunCandidateRow.Type): RunTimeWindow => ({
  sourceId: row.source_id,
  startedAtMs: row.started_at,
  durationSec: row.duration_sec,
});

/**
 * The runs of the store that are the same activity as `run`. A run that does
 * not read is no duplicate, so its file can come in again. The list of runs
 * names it.
 */
export const findDuplicates = <R>(
  sql: UserStoreSql<R>,
  run: RunTimeWindow,
): Effect.Effect<ReadonlyArray<typeof RawRunCandidateRow.Type>, UserStoreError, R> =>
  Effect.map(
    Effect.flatMap(
      sql.exec("SELECT id, source_id, started_at, duration_sec, change_seq FROM runs"),
      (rows) => readableRows(rows, (raw) => decodeRow(RawRunCandidateRow, "findDuplicates", raw)),
    ),
    Arr.filter((candidate) => isDuplicateRun(windowOf(candidate), run)),
  );

/** The time window of the stored row of a run. */
export const decodeRunWindow = (raw: SqlRow): Effect.Effect<RunTimeWindow, UserStoreError> =>
  Effect.map(decodeRow(RawRunCandidateRow, "runWindow", raw), windowOf);

/**
 * The identifiers of the other runs that are the same activity as a stored
 * run, also of a run in the trash that was beside it. So each of them can come
 * back, in any order.
 */
const otherDuplicates = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    const [window] = yield* readableRows(
      yield* sql.exec(
        "SELECT id, source_id, started_at, duration_sec, change_seq FROM runs WHERE id = ?",
        [runId],
      ),
      decodeRunWindow,
    );
    const same = window === undefined ? [] : yield* findDuplicates(sql, window);
    const trashed = yield* Effect.forEach(
      yield* sql.exec(
        `SELECT id FROM deleted_runs
         WHERE EXISTS (SELECT 1 FROM json_each(duplicate_ids_json) WHERE value = ?)`,
        [runId],
      ),
      (raw) => decodeRow(RunIdRow, "deleteRun.duplicates", raw),
    );
    return Arr.filter(
      Arr.map([...same, ...trashed], ({ id }) => id),
      (id) => id !== runId,
    );
  });

/**
 * Records a parsed run inside the user store, applying the ADR 0008 duplicate
 * matching rule (identical `source_id`, or within 60 seconds with overlap).
 * When a duplicate already exists, returns its id and `deduplicated: true`
 * without mutating state. The identifier of a deleted run is refused before the
 * duplicate rule, so the caller always removes the objects under it.
 */
export const recordRun = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<
  RecordRunResult,
  DeletedRunIdError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      if ((yield* findDeletedRun(sql, input.id)) !== null) {
        return yield* new DeletedRunIdError({ runId: input.id });
      }
      const [duplicate] = yield* findDuplicates(sql, {
        sourceId: input.sourceId,
        startedAtMs: input.startedAt,
        durationSec: input.durationSec,
      });
      if (duplicate !== undefined) {
        return {
          runId: duplicate.id,
          deduplicated: true,
          changeSeq: duplicate.change_seq,
        };
      }

      const changeSeq = yield* insertRunAndUpdateFitness(sql, input);
      return {
        runId: input.id,
        deduplicated: false,
        changeSeq,
      };
    }),
  );

/** The original of a run that the store holds, or that the runner deleted. */
interface KnownRecording {
  readonly sha256: string;
  readonly changeSeq: number;
  readonly deleted: boolean;
}

/** Finds an identifier in the runs or in the tombstones. It is never in both. */
const findRecording = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<KnownRecording | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec(
        `SELECT original_sha256, change_seq, 0 AS deleted FROM runs WHERE id = ?
         UNION ALL
         SELECT original_sha256, change_seq, 1 AS deleted FROM deleted_runs WHERE id = ?`,
        [runId, runId],
      ),
    );
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawKnownRecordingRow, "findRecording", first.value);
    return {
      sha256: row.original_sha256,
      changeSeq: row.change_seq,
      deleted: row.deleted !== 0,
    };
  });

/** The hash of the original of a stored or a deleted run, or `null` for an unknown identifier. */
export const getRecordingHash = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<string | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    return (yield* findRecording(sql, runId))?.sha256 ?? null;
  });

/**
 * The imports whose place a recording takes. An import that does not read keeps
 * its place, because the trash cannot give it back.
 */
const findReplacedImports = <R>(
  sql: UserStoreSql<R>,
  recording: SourceRun,
): Effect.Effect<
  ReadonlyArray<typeof RawImportRow.Type>,
  UserStoreError | UserStoreMigrationError,
  R
> =>
  Effect.gen(function* () {
    const rows = yield* readableRows(yield* sql.exec(`SELECT ${IMPORT_COLUMNS} FROM runs`), (raw) =>
      decodeRow(RawImportRow, "findReplacedImports", raw),
    );
    const replaced = Arr.filter(rows, (row) =>
      takesPlaceOf(recording, {
        ...windowOf(row),
        distanceM: row.distance_m,
        trimStartSec: row.trim_start_sec,
        trimEndSec: row.trim_end_sec,
      }),
    );
    return yield* Effect.filter(replaced, ({ id }) =>
      Effect.map(orLogged(getRun(sql, id)), Option.isSome),
    );
  });

/** Gives a run each value of the runner that is not null. */
const SET_RUNNER_VALUES = `UPDATE runs SET ${Arr.join(
  Arr.map(RUNNER_COLUMNS, (column) => `${column} = COALESCE(?, ${column})`),
  ", ",
)} WHERE id = ?`;

/**
 * Puts a new recording in the place of an import of its activity (ADR 0008).
 * The recording takes the values that the runner gave to the import, and its
 * scheduled run. The import goes to the trash. Its tombstone names the
 * recording, so a restore brings the import back beside it.
 */
const replaceImport = <R>(
  sql: UserStoreSql<R>,
  imported: typeof RawImportRow.Type,
  recordingId: string,
  changeSeq: number,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const values = Arr.map(RUNNER_COLUMNS, (column) => imported[column]);
    yield* sql.exec(SET_RUNNER_VALUES, [...values, recordingId]);
    yield* moveLink(sql, imported.id, recordingId, changeSeq);
    yield* deleteRun(sql, imported.id);
  });

/**
 * Idempotently records a watch recording upload keyed by `input.id` (ADR 0006):
 * - same `id` and same `originalSha256` -> `deduplicated` (no state mutation);
 * - same `id` and different `originalSha256` -> `conflict` (HTTP 409);
 * - new `id` -> inserts run, power curve, step results, CP history, and fitness,
 *   and takes the place of the imports of the same activity.
 *
 * The first two rules also hold for a run that the runner deleted, so a late
 * repeat of an upload does not bring it back.
 */
export const recordWatchRecording = <R>(
  sql: UserStoreSql<R>,
  input: RecordRunInput,
): Effect.Effect<RecordWatchRecordingResult, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const known = yield* findRecording(sql, input.id);
      if (known !== null) {
        const { changeSeq, deleted, sha256 } = known;
        return sha256 === input.originalSha256
          ? { status: "deduplicated" as const, deleted, runId: input.id, sha256, changeSeq }
          : { status: "conflict" as const, deleted, runId: input.id, existingSha256: sha256 };
      }

      const replaced = yield* findReplacedImports(sql, {
        sourceId: input.sourceId,
        startedAtMs: input.startedAt,
        durationSec: input.durationSec,
        distanceM: input.distanceM,
      });
      const changeSeq = yield* insertRunAndUpdateFitness(sql, input);
      for (const imported of replaced) {
        yield* replaceImport(sql, imported, input.id, changeSeq);
      }
      yield* linkRecording(sql, input.id, input.preparedRunId ?? null, changeSeq);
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
  ...(row.is_lap === 1 ? { isLap: true } : {}),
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

/** Reads a step of a run and checks it against the contract. */
export const decodeStepResult = (raw: SqlRow): Effect.Effect<RunStepResult, UserStoreError> =>
  Effect.flatMap(decodeRow(RawStepResultRow, "stepResults.row", raw), (row) =>
    decodeRow(Schema.toType(RunStepResult), "stepResults.document", toStepResult(row)),
  );

const hydrateRun = (
  raw: typeof RawRunRow.Type,
  goal: RaceGoal | null,
  bestPowers: ReadonlyArray<BestPowerInput>,
  stepResults: ReadonlyArray<RunStepResult>,
  settingsZone: string,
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
    const localDate = runDayOf(raw, settingsZone);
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
      powerSource: raw.power_source,
      load: raw.load,
      loadBasis: raw.load_basis,
      cpWatts: raw.cp_watts,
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
      isRace: isRaceRun(
        { choice: raw.race_choice, date: localDate, distanceM: raw.distance_m },
        goal,
      ),
      raceMark: raceMarkOf(raw.race_choice),
      scheduledRunId: raw.scheduled_run_id,
      timeZone: raw.time_zone ?? settingsZone,
      localDate,
      changeSeq: raw.change_seq,
    };
  });

/**
 * Lists all runs for the user, newest first, with their 64-point signature and
 * best powers. A run stays in the list without a best power or a step that
 * does not decode, and `incompleteIds` then names the run.
 */
export const listRuns = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredRunList, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const runRows = yield* sql.exec("SELECT * FROM runs ORDER BY started_at DESC");
    const bpRows = yield* sql.exec(
      `SELECT run_id AS id, run_id, duration_sec, watts FROM run_best_powers
       ORDER BY duration_sec ASC`,
    );
    const stepRows = yield* sql.exec(
      "SELECT *, run_id AS id FROM run_step_results ORDER BY step_index ASC",
    );
    const settingsZone = yield* readTimeZone(sql);
    const goal = yield* readRaceGoal(sql);

    const bpByRun = new Map<string, Array<BestPowerInput>>();
    const bestPowers = yield* readableList(bpRows, (raw) =>
      decodeRow(RawBestPowerRow, "listRuns.bestPowers", raw),
    );
    for (const bp of bestPowers.items) {
      const list = bpByRun.get(bp.run_id) ?? [];
      list.push({ durationSec: bp.duration_sec, watts: bp.watts });
      bpByRun.set(bp.run_id, list);
    }

    const stepsByRun = new Map<string, Array<RunStepResult>>();
    const steps = yield* readableList(stepRows, (raw) =>
      Effect.map(decodeStepResult(raw), (step) => ({ runId: textOf(raw["run_id"]), step })),
    );
    for (const { runId, step } of steps.items) {
      const list = stepsByRun.get(runId) ?? [];
      list.push(step);
      stepsByRun.set(runId, list);
    }

    const runs = yield* readableList(runRows, (raw) =>
      Effect.flatMap(decodeRow(RawRunRow, "listRuns.runs", raw), (decoded) =>
        hydrateRun(
          decoded,
          goal,
          bpByRun.get(decoded.id) ?? [],
          stepsByRun.get(decoded.id) ?? [],
          settingsZone,
        ),
      ),
    );
    return {
      ...runs,
      incompleteIds: Arr.dedupe([...bestPowers.unreadableIds, ...steps.unreadableIds]),
    };
  });

/**
 * Reads a single run by id from the user store, or `null` when absent. A best
 * power or a step that does not decode is not in the run. `GET /runs` names
 * the run in `incompleteIds`.
 */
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
    const bestPowers = yield* readableRows(bpRows, (raw) =>
      Effect.map(decodeRow(RawBestPowerRow, "getRun.bestPowers", raw), (bp) => ({
        durationSec: bp.duration_sec,
        watts: bp.watts,
      })),
    );
    const stepRows = yield* sql.exec(
      "SELECT * FROM run_step_results WHERE run_id = ? ORDER BY step_index ASC",
      [runId],
    );
    const stepResults = yield* readableRows(stepRows, decodeStepResult);
    return yield* hydrateRun(
      decoded,
      yield* readRaceGoal(sql),
      bestPowers,
      stepResults,
      yield* readTimeZone(sql),
    );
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

/** The race choice after a patch: a new one, none for the automatic mark, or the stored one. */
const raceChoiceOf = (
  { isRace, raceMark }: StoredRunPatch,
  existing: StoredRun,
): "yes" | "no" | null => {
  if (isRace !== undefined) {
    return isRace ? "yes" : "no";
  }
  if (raceMark === "automatic" || existing.raceMark === "automatic") {
    return null;
  }
  return existing.isRace ? "yes" : "no";
};

/** The run with the values of the patch. An absent key keeps the stored value. */
const patchedRun = (
  existing: StoredRun,
  patch: StoredRunPatch,
): Omit<StoredRun, "isRace" | "raceMark" | "changeSeq"> => ({
  ...existing,
  title: patch.title !== undefined ? patch.title : existing.title,
  family: patch.family !== undefined ? patch.family : existing.family,
  shoeId: patch.shoeId !== undefined ? patch.shoeId : existing.shoeId,
  effort: patch.effort !== undefined ? patch.effort : existing.effort,
  note: patch.note !== undefined ? patch.note : existing.note,
  surface: patch.surface !== undefined ? patch.surface : existing.surface,
  powerSource: patch.powerSource ?? existing.powerSource,
});

/** Fails when a client names another change number than the stored run has. */
const assertRunBase = (
  { id, changeSeq }: StoredRun,
  baseChangeSeq: number | undefined,
): Effect.Effect<void, PlanWriteError> =>
  baseChangeSeq === undefined || baseChangeSeq === changeSeq
    ? Effect.void
    : Effect.fail(
        new PlanWriteError({
          code: "conflict",
          message: `Run ${id} changed since this client read it. Read it again.`,
        }),
      );

/**
 * Updates the editable fields of a run and advances `change_seq`. Another
 * power source computes the models again. With a base change number, a run that has another number conflicts.
 */
export const updateRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  { baseChangeSeq, ...patch }: StoredRunPatch,
): Effect.Effect<StoredRun | null, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const existing = yield* getRun(sql, runId);
      if (existing === null) {
        return null;
      }
      yield* assertRunBase(existing, baseChangeSeq);
      const changeSeq = yield* incrementChangeSeq(sql);
      const choice = raceChoiceOf(patch, existing);
      const next: StoredRun = {
        ...patchedRun(existing, patch),
        isRace: isRaceRun(
          { choice, date: existing.localDate, distanceM: existing.distanceM },
          yield* readRaceGoal(sql),
        ),
        raceMark: raceMarkOf(choice),
        changeSeq,
      };
      yield* assertShoeExists(sql, next.shoeId);
      const activeBefore = yield* readActiveSource(sql);

      yield* sql.exec(
        `UPDATE runs
         SET title = ?, family = ?, shoe_id = ?, effort = ?, note = ?, surface = ?,
             race_choice = ?, power_source = ?, change_seq = ?
         WHERE id = ?`,
        [
          next.title,
          next.family,
          next.shoeId,
          next.effort,
          next.note,
          next.surface,
          choice,
          next.powerSource,
          changeSeq,
          runId,
        ],
      );
      if (next.isRace !== existing.isRace) {
        yield* markPredictionsStale(sql, existing.localDate);
      }
      if (next.powerSource === existing.powerSource) {
        return next;
      }
      yield* recomputeModels(sql, { activeBefore, fromDate: existing.localDate, changeSeq });
      return yield* getRun(sql, runId);
    }),
  );

/** The values of a run that critical power, load and the active source read. */
const ModelRunRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  load_base: NullableFinite,
  duration_sec: Schema.Finite,
  stryd_cp_watts: NullableFinite,
  average_power_w: NullableFinite,
  power_source: RunPowerSource,
  load: Schema.Finite,
  load_basis: Schema.NullOr(RunLoadBasis),
});

/** The columns of `ModelRunRow`. */
const MODEL_COLUMNS = Arr.join(Struct.keys(ModelRunRow.fields), ", ");

const RunCpRecomputeRow = Schema.Struct({
  ...ModelRunRow.fields,
  leveret_cp_watts: NullableFinite,
  w_prime_joules: NullableFinite,
  cp_watts: NullableFinite,
});

const writeStoredFit = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  fit: StoredFit,
  changeSeq: number,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `UPDATE cp_history SET leveret_cp_watts = ?, w_prime_joules = ?, change_seq = ?
       WHERE run_id = ?`,
      [fit.cpWatts, fit.wPrimeJoules, changeSeq, runId],
    ),
  );

/** Tells if the window of a run on `date` holds `fromDate`. `null` stands for each day. */
const isReachedFrom = (date: string, fromDate: string | null): boolean =>
  fromDate === null ||
  isInCriticalPowerWindow(
    parseIsoDateToEpochDay(fromDate) ?? Number.NaN,
    parseIsoDateToEpochDay(date) ?? Number.NaN,
  );

/** The values of a run that a computation gives. */
interface RunModelValues extends RunLoad {
  readonly cpWatts: number | null;
}

/**
 * Stores the fit of a run, its load and its critical power when one of them
 * changed, and gives `true` then. The run document holds the load, its basis,
 * the critical power and the effect on the prediction, which uses the fit. So
 * another value of these gives the run the new `change_seq`. No run document
 * holds W'.
 */
const writeRefit = <R>(
  sql: UserStoreSql<R>,
  row: typeof RunCpRecomputeRow.Type,
  fit: StoredFit,
  { basis, cpWatts, load }: RunModelValues,
  changeSeq: number,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    const sameCp = fit.cpWatts === row.leveret_cp_watts;
    const sameFit = sameCp && fit.wPrimeJoules === row.w_prime_joules;
    if (!sameFit) {
      yield* writeStoredFit(sql, row.id, fit, changeSeq);
    }
    const sameRun =
      sameCp && load === row.load && basis === row.load_basis && cpWatts === row.cp_watts;
    if (!sameRun) {
      yield* sql.exec(
        "UPDATE runs SET load = ?, load_basis = ?, cp_watts = ?, change_seq = ? WHERE id = ?",
        [load, basis, cpWatts, changeSeq, row.id],
      );
    }
    return !(sameFit && sameRun);
  });

/**
 * Fits critical power again for the runs that a change on `fromDate` reaches:
 * the runs whose window holds that day, or each run for `null`. Each fit uses
 * all runs up to its day, so the order of the imports does not change it.
 * A migration keeps a load above zero whose critical power stays, because an
 * older store does not tell how it got each load. Gives `true` when a stored
 * value changed. A run or a fit that does not decode stays as it is, and
 * `GET /fitness` names it.
 */
export const recomputeCpAndLoadFromDate = <R>(
  sql: UserStoreSql<R>,
  active: MeasuredPowerSource | null,
  fromDate: string | null,
  changeSeq: number,
  isMigration = false,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    const fits = yield* loadCpFits(sql, active, fromDate);
    const settingOn = cpSettingOn(yield* readUsableCpSettings(sql));
    const runRows = yield* sql.exec(
      `SELECT r.id, r.started_at, r.local_date, r.load_base, r.duration_sec, r.stryd_cp_watts,
              r.average_power_w, r.power_source, r.load, r.load_basis, c.leveret_cp_watts,
              c.w_prime_joules, r.cp_watts
       FROM runs r
       LEFT JOIN cp_history c ON c.run_id = r.id
       WHERE ${FROM_DAY}
       ORDER BY r.started_at ASC`,
      [fromDate, fromDate],
    );
    const rows = yield* readableRows(runRows, (raw) =>
      decodeRow(RunCpRecomputeRow, "recomputeCpAndLoadFromDate", raw),
    );
    let changed = false;
    for (const row of rows) {
      const runDate = runDayOf(row, settingsZone);
      if (isReachedFrom(runDate, fromDate)) {
        const stored: StoredLoad = {
          loadBase: row.load_base,
          durationSec: row.duration_sec,
          powerSource: row.power_source,
          strydCpWatts: row.stryd_cp_watts,
          averagePowerW: row.average_power_w,
        };
        const fit = fits.onActiveScale(runDate);
        const keepsLoad = isMigration && fit.cpWatts === row.leveret_cp_watts && row.load > 0;
        const load = keepsLoad
          ? { load: row.load, basis: row.load_basis }
          : storedRunLoad(stored, runDate, fits, active);
        const cpWatts = cpInUse(stored, runDate, { active, fits, settingOn });
        const wrote = yield* writeRefit(sql, row, fit, { ...load, cpWatts }, changeSeq);
        changed = changed || wrote;
      }
    }
    return changed;
  });

/** A write that changed the runs or the active source. */
interface ModelChange {
  /** The active source before the write. */
  readonly activeBefore: MeasuredPowerSource | null;
  /** The day of the changed run, or `null` when each day can change. */
  readonly fromDate: string | null;
  readonly changeSeq: number;
}

/**
 * Computes critical power, load and fitness again after a write, and makes
 * the predictions old. Another active source changes each day.
 */
export const recomputeModels = <R>(
  sql: UserStoreSql<R>,
  { activeBefore, changeSeq, fromDate }: ModelChange,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const active = yield* readActiveSource(sql);
    const from = active === activeBefore ? fromDate : null;
    yield* recomputeCpAndLoadFromDate(sql, active, from, changeSeq);
    yield* markPredictionsStale(sql, from ?? FIRST_PREDICTION_DAY);
    yield* recomputeFitnessDaily(sql, changeSeq);
  });

const GoalRunRow = Schema.Struct({
  id: Schema.String,
  started_at: StoredMoment,
  local_date: Schema.NullOr(Schema.String),
  distance_m: Schema.Finite,
  race_choice: Schema.NullOr(RaceChoice),
});

/**
 * Gives `changeSeq` to each run whose race mark changes with another goal.
 * Gives `true` when there is such a run. A run that does not decode has no
 * race mark in an answer, and the list of runs names it.
 */
export const advanceGoalRuns = <R>(
  sql: UserStoreSql<R>,
  previous: RaceGoal | null,
  next: RaceGoal | null,
  changeSeq: number,
): Effect.Effect<boolean, UserStoreError, R> =>
  Effect.gen(function* () {
    const settingsZone = yield* readTimeZone(sql);
    const rows = yield* readableRows(
      yield* sql.exec("SELECT id, started_at, local_date, distance_m, race_choice FROM runs"),
      (raw) => decodeRow(GoalRunRow, "advanceGoalRuns", raw),
    );
    let changed = false;
    for (const row of rows) {
      const run = {
        choice: row.race_choice,
        date: runDayOf(row, settingsZone),
        distanceM: row.distance_m,
      };
      if (isRaceRun(run, previous) !== isRaceRun(run, next)) {
        yield* sql.exec("UPDATE runs SET change_seq = ? WHERE id = ?", [changeSeq, row.id]);
        changed = true;
      }
    }
    return changed;
  });

const LoadBaseRow = Schema.Struct({
  id: Schema.String,
  load: Schema.Finite,
  duration_sec: Schema.Finite,
  stryd_cp_watts: NullableFinite,
  average_power_w: NullableFinite,
  leveret_cp_watts: NullableFinite,
});

/**
 * Gives each run of an older store a load base from its rounded load and the
 * critical power of that load. The base keeps this one rounding of at most
 * 0.05, and no later change adds another. A trim, a restore or a zone fill
 * with the samples writes the exact base. A row that does not decode keeps
 * no base, and `GET /fitness` names its run.
 */
const fillLoadBases = <R>(sql: UserStoreSql<R>): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      `SELECT r.id, r.load, r.duration_sec, r.stryd_cp_watts, r.average_power_w, c.leveret_cp_watts
       FROM runs r LEFT JOIN cp_history c ON c.run_id = r.id`,
    );
    for (const row of yield* readableRows(rows, (raw) =>
      decodeRow(LoadBaseRow, "fillLoadBases", raw),
    )) {
      const chosen = chooseLoadBasis({
        ownCpWatts: row.leveret_cp_watts,
        strydCpWatts: row.stryd_cp_watts,
        otherCpWatts: null,
        averagePowerW: row.average_power_w,
      });
      const isDurationLoad =
        row.average_power_w === null && row.load === durationLoad(row.duration_sec);
      if (chosen !== null && !isDurationLoad) {
        yield* sql.exec("UPDATE runs SET load_base = ? WHERE id = ?", [
          row.load * chosen.watts ** 2,
          row.id,
        ]);
      }
    }
  });

const ManualCpRow = Schema.Struct({ manual_cp_watts: NullableFinite });

/** The settings of an older store tell no day for the manual value, so it starts today. */
const dateManualCp = <R>(sql: UserStoreSql<R>): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(
      yield* sql.exec(
        "SELECT manual_cp_watts FROM user_settings WHERE id = 1 AND cp_mode = 'manual'",
      ),
    );
    if (Option.isSome(first)) {
      const row = yield* decodeRow(ManualCpRow, "dateManualCp", first.value);
      const today = localDateOf(yield* Clock.currentTimeMillis, yield* readTimeZone(sql));
      yield* recordCpSetting(sql, today, { cpMode: "manual", manualCpWatts: row.manual_cp_watts });
    }
  });

/** The version that adds the predictions. */
const PREDICTION_VERSION = 11;

/** The version that adds the power source and the load basis. */
const POWER_SOURCE_VERSION = 14;

/** The version that adds the critical power of each run. */
const RUN_CP_VERSION = 15;

/**
 * Names the basis of each stored load from the order of `chooseLoadBasis`.
 * An older store has one scale, so no load is an estimate from another one.
 * The document of a run gets a new key and keeps its `change_seq`.
 */
const fillLoadBasis = <R>(sql: UserStoreSql<R>): Effect.Effect<void, UserStoreError, R> =>
  Effect.asVoid(
    sql.exec(
      `UPDATE runs SET load_basis = CASE
         WHEN load_base IS NULL OR load <= 0 THEN 'duration'
         WHEN (SELECT leveret_cp_watts FROM cp_history WHERE run_id = runs.id) > 0
           THEN 'critical-power'
         WHEN stryd_cp_watts > 0 THEN 'stryd'
         WHEN average_power_w > 0 THEN 'average-power'
         ELSE 'duration'
       END`,
    ),
  );

/** An older store tells no source for a manual critical power, so it gets the active one. */
const fillManualCpSource = <R>(
  sql: UserStoreSql<R>,
  active: MeasuredPowerSource | null,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    for (const table of ["user_settings", "cp_settings"]) {
      yield* sql.exec(
        `UPDATE ${table} SET manual_cp_source = ? WHERE manual_cp_watts IS NOT NULL`,
        [active],
      );
    }
  });

/**
 * Fills the values that need code. Version 11 gets the load bases, the day of
 * a manual critical power, and the change numbers of the runs that match the
 * stored goal. Version 14 gets the load bases by name, the fit of each run and the source of
 * a manual critical power. Version 15 gets the critical power of each run.
 */
const completeMigration = <R>(
  sql: UserStoreSql<R>,
  crosses: (version: number) => boolean,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const nextChangeSeq = (yield* readMetaInteger(sql, "change_seq")) + 1;
    let changed = false;
    if (crosses(PREDICTION_VERSION)) {
      yield* fillLoadBases(sql);
      yield* dateManualCp(sql);
      changed = yield* advanceGoalRuns(sql, null, yield* readRaceGoal(sql), nextChangeSeq);
    }
    if (crosses(POWER_SOURCE_VERSION)) {
      yield* fillLoadBasis(sql);
      yield* fillManualCpSource(sql, yield* readActiveSource(sql));
    }
    if (crosses(RUN_CP_VERSION)) {
      const active = yield* readActiveSource(sql);
      if (yield* recomputeCpAndLoadFromDate(sql, active, null, nextChangeSeq, true)) {
        yield* markPredictionsStale(sql, FIRST_PREDICTION_DAY);
        changed = true;
      }
    }
    if (changed) {
      yield* recomputeFitnessDaily(sql, yield* incrementChangeSeq(sql));
    }
  });

/** The time that a deleted run stays in the trash. */
const TRASH_KEEP_MS = RUN_TRASH_DAYS * 24 * 60 * 60 * 1000;

/**
 * Moves a run and its derived rows to the trash, plans its scheduled run
 * again, recomputes CP, load, and `fitness_daily`, and advances `change_seq`.
 * The tombstone keeps the rows for a restore, and the hash of the original
 * for a late repeat of the upload. The files stay until the purge. A
 * repeated delete writes nothing and gives the result of the first one.
 */
export const deleteRun = <R>(
  sql: UserStoreSql<R>,
  runId: string,
): Effect.Effect<DeleteEntityResult | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existingRows = yield* sql.exec(
        "SELECT id, started_at, local_date FROM runs WHERE id = ?",
        [runId],
      );
      if (existingRows.length === 0) {
        return yield* findDeletedRun(sql, runId);
      }
      const settingsZone = yield* readTimeZone(sql);
      const [deletedRow] = yield* readableRows(existingRows, (raw) =>
        decodeRow(RunDateRow, "deleteRun.existing", raw),
      );
      // A run whose day does not read can touch each day.
      const deletedDate = deletedRow === undefined ? null : runDayOf(deletedRow, settingsZone);
      const activeBefore = yield* readActiveSource(sql);
      const changeSeq = yield* incrementChangeSeq(sql);
      const deletedAtMs = yield* Clock.currentTimeMillis;
      const rowsJson = yield* readRunRows(sql, runId);
      const duplicateIds = yield* otherDuplicates(sql, runId);
      yield* releaseRun(sql, runId, localDateOf(deletedAtMs, settingsZone), changeSeq);
      yield* forgetRunMatches(sql, runId);
      yield* sql.exec("DELETE FROM best_efforts WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM run_best_powers WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM run_step_results WHERE run_id = ?", [runId]);
      yield* sql.exec("DELETE FROM cp_history WHERE run_id = ?", [runId]);
      yield* sql.exec(
        `INSERT INTO deleted_runs (
           id, original_sha256, original_object_key, sample_object_key, deleted_at, change_seq,
           purge_after, rows_json, duplicate_ids_json, scheduled_revision
         )
         SELECT id, original_sha256, original_object_key, sample_object_key, ?, ?, ?, ?, ?,
           (SELECT revision FROM scheduled_runs WHERE id = runs.scheduled_run_id)
         FROM runs WHERE id = ?`,
        [
          deletedAtMs,
          changeSeq,
          deletedAtMs + TRASH_KEEP_MS,
          rowsJson,
          yield* encodeRunIds(duplicateIds),
          runId,
        ],
      );
      yield* sql.exec("DELETE FROM runs WHERE id = ?", [runId]);
      yield* recomputeModels(sql, { activeBefore, fromDate: deletedDate, changeSeq });
      return yield* findDeletedRun(sql, runId);
    }),
  );

const replaceRunDerivedTables = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  runDate: string,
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
        [runId, effort.distanceM, effort.elapsedSeconds, runDate, effort.avgPower, effort.avgHr],
      );
    }
  });

/**
 * Applies recomputed run metrics from a non-destructive trim or restore,
 * replaces `run_best_powers` and `best_efforts`, and recomputes CP, load,
 * and `fitness_daily` while keeping the original recording references intact.
 * With a base change number, a run that has another number conflicts.
 */
export const applyRunMetricsUpdate = <R>(
  sql: UserStoreSql<R>,
  runId: string,
  update: StoredRunMetricsUpdate,
  baseChangeSeq?: number,
): Effect.Effect<StoredRun | null, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const existing = yield* getRun(sql, runId);
      if (existing === null) {
        return null;
      }
      yield* assertRunBase(existing, baseChangeSeq);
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

      const runDate = existing.localDate;
      const activeBefore = yield* readActiveSource(sql);
      yield* replaceRunDerivedTables(sql, runId, runDate, update);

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
             load_base = ?,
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
          loadBaseOf(update.powerW),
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

      yield* recomputeModels(sql, { activeBefore, fromDate: runDate, changeSeq });
      yield* queueTrimmedRun(
        sql,
        runId,
        update.trimStartSec === null || update.trimEndSec === null
          ? null
          : { startSec: update.trimStartSec, endSec: update.trimEndSec },
      );

      return yield* getRun(sql, runId);
    }),
  );

/** The fitted critical power of the latest run that has one. */
export const latestFittedCpWatts = (history: ReadonlyArray<StoredCpHistory>): number | null =>
  Option.match(
    Arr.findLast(history, (entry) => entry.leveretCpWatts !== null),
    { onNone: () => null, onSome: (entry) => entry.leveretCpWatts },
  );

/** The entries of `cp_history` that read, by date, and the runs of the other ones. */
const readCpRows = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredList<typeof RawCpHistoryRow.Type>, UserStoreError, R> =>
  Effect.flatMap(
    sql.exec(
      `SELECT run_id AS id, date, run_id, leveret_cp_watts, stryd_cp_watts, w_prime_joules FROM cp_history
       ORDER BY date ASC, change_seq ASC, rowid ASC`,
    ),
    (rows) => readableList(rows, (raw) => decodeRow(RawCpHistoryRow, "readCpHistory", raw)),
  );

/**
 * The critical power of each run, by date. An entry that does not read leaves
 * an earlier critical power in use. `GET /fitness` names it in `unreadableCpIds`.
 */
export const readCpHistory = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredCpHistory>, UserStoreError, R> =>
  Effect.map(readCpRows(sql), ({ items }) =>
    Arr.map(items, (row) => ({
      date: row.date,
      runId: row.run_id,
      leveretCpWatts: row.leveret_cp_watts,
      strydCpWatts: row.stryd_cp_watts,
    })),
  );

/** The runs without a readable critical power, or with a power curve that lacks a point. */
const readUnreadableCpIds = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    const { unreadableIds: fits } = yield* readCpRows(sql);
    const { unreadableIds: points } = yield* readableList(
      yield* sql.exec(
        "SELECT run_id AS id, run_id, duration_sec, watts FROM run_best_powers ORDER BY rowid ASC",
      ),
      (raw) => decodeRow(RawBestPowerRow, "readUnreadableCpIds", raw),
    );
    return Arr.dedupe([...fits, ...points]);
  });

/**
 * The daily series. A row that does not decode comes back from the stored
 * runs. The repair adds nothing new, so the change number stays the same.
 */
export const readFitnessDaily = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredFitnessDaily>, UserStoreError, R> =>
  Effect.gen(function* () {
    const read = Effect.flatMap(
      sql.exec(
        "SELECT date AS id, date, load, fitness, fatigue, form FROM fitness_daily ORDER BY date ASC",
      ),
      (rows) => readableList(rows, (raw) => decodeRow(RawFitnessDailyRow, "readFitnessDaily", raw)),
    );
    const stored = yield* read;
    if (stored.unreadableIds.length === 0) {
      return stored.items;
    }
    yield* recomputeFitnessDaily(sql, yield* readMetaInteger(sql, "change_seq"));
    return (yield* read).items;
  });

/** The W' of the entry that gives the latest critical power. */
export const readLatestWPrime = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<number | null, UserStoreError, R> =>
  Effect.map(readCpRows(sql), ({ items }) =>
    Option.match(
      Arr.findLast(items, (row) => row.leveret_cp_watts !== null),
      { onNone: () => null, onSome: (row) => row.w_prime_joules },
    ),
  );

/**
 * The runs without a readable day, load, or value that the models read. Such
 * a run gives no critical power and does not count for the active source.
 */
const readUnreadableModelIds = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<string>, UserStoreError, R> =>
  Effect.gen(function* () {
    const { unreadableIds: loads } = yield* readRunLoads(sql);
    const { unreadableIds: values } = yield* readableList(
      yield* sql.exec(`SELECT ${MODEL_COLUMNS} FROM runs ORDER BY started_at ASC`),
      (raw) => decodeRow(ModelRunRow, "readUnreadableModelIds", raw),
    );
    return Arr.dedupe([...loads, ...values]);
  });

const readFitnessReport = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredFitnessReport, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const series = yield* readFitnessDaily(sql);
    const cpHistory = yield* readCpHistory(sql);

    return {
      latestCpWatts: latestFittedCpWatts(cpHistory),
      latestWPrimeJoules: yield* readLatestWPrime(sql),
      powerSource: yield* readActiveSource(sql),
      series,
      cpHistory,
      unreadableIds: yield* readUnreadableModelIds(sql),
      unreadableCpIds: yield* readUnreadableCpIds(sql),
      changeSeq: yield* readMetaInteger(sql, "change_seq"),
    };
  });

/** Reads the latest CP with its W', the fitness/fatigue/form series, and the CP history. */
export const getFitnessReport = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredFitnessReport, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(readFitnessReport(sql));

/**
 * Reads the current schema version and the monotonic change counter.
 * Automatically upgrades the store to `targetVersion` on access.
 */
export const readSnapshot = <R>(
  sql: UserStoreSql<R>,
  targetVersion: number = LATEST_SCHEMA_VERSION,
): Effect.Effect<UserStoreSnapshot, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    const { currentVersion } = yield* migrateStore(sql, targetVersion);
    const changeSeq = yield* readMetaInteger(sql, "change_seq");
    return { schemaVersion: currentVersion, changeSeq };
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
  "run_best_powers",
  "run_step_results",
  "cp_history",
  "best_efforts",
  "stretch_attempts",
  "stretch_matches",
  "run_boxes",
];

const TableNameRow = Schema.Struct({ name: Schema.String });

/**
 * Closes the user store, drops its tables, the child tables first, and gives
 * the number of runs that it held. Only the time of the close stays, in
 * `store_meta`. A repeated purge finds no other table and does nothing.
 */
export const purgeUserStoreData = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<{ readonly runs: number }, UserStoreError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* closeUserStore(sql, yield* Clock.currentTimeMillis);
      const rows = yield* sql.exec(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name <> 'store_meta'
           AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`,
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
      yield* sql.exec("DELETE FROM store_meta WHERE key <> 'closed_at'");
      return { runs };
    }),
  );

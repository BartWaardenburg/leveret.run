/**
 * UserStore v6 entity operations: Best Efforts records, shoe garage, saved GPX
 * routes, Personal Stretches, and per-user settings.
 */
import { GoalRace, PlanAdaptation, PlanBlockWeek } from "@leveret/contract/Plan";
import type { BestEffortRecord } from "@leveret/contract/Records";
import { RouteBreakdownEntry, RouteShape } from "@leveret/contract/Routes";
import { ElevationProfile, RouteCoordinate } from "@leveret/contract/Routing";
import {
  CpMode,
  DEFAULT_ZONE_BOUNDARIES_PCT,
  DistanceUnit,
  PowerDisplay,
  PowerSmoothingSec,
  TempUnit,
} from "@leveret/contract/Settings";
import type { StretchAttempt } from "@leveret/contract/Stretches";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { rankBestEfforts } from "@leveret/models/bestEfforts";
import { computeEfficiency } from "@leveret/models/Load";
import { decodePolyline, encodePolyline, simplifyPolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  type DeleteEntityResult,
  LATEST_SCHEMA_VERSION,
  type StoredAccountCounts,
  type StoredAccountDeletionState,
  type StoredCreateRouteInput,
  type StoredCreateShoeInput,
  type StoredCreateStretchInput,
  type StoredPlan,
  type StoredPutPlanInput,
  type StoredRecordsReport,
  type StoredRoute,
  type StoredSettings,
  type StoredShoe,
  type StoredStretch,
  type StoredUpdateSettingsInput,
  type StoredUpdateShoeInput,
  UserStoreError,
  type StaleZoneFillError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import { DEFAULT_TIME_ZONE, localDateOf } from "../time/localDate.ts";
import { FIRST_PREDICTION_DAY, markPredictionsStale, recordCpSetting } from "./predictionState.ts";
import { releaseRoute } from "./runLink.ts";
import {
  advanceGoalRuns,
  decodeRow,
  incrementChangeSeq,
  migrateStore,
  readableRows,
  readTimeZone,
} from "./store.ts";
import { fillRunZones, freshFillRuns, type ZoneFill } from "./zoneFill.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);
const NullableString = Schema.NullOr(Schema.String);

const FamiliesJsonSchema = Schema.fromJsonString(Schema.Array(WorkoutFamily));
const BreakdownJsonSchema = Schema.fromJsonString(Schema.Array(RouteBreakdownEntry));
const ControlPointsJsonSchema = Schema.fromJsonString(Schema.Array(RouteCoordinate));
const ElevationJsonSchema = Schema.fromJsonString(ElevationProfile);
const ZoneBoundariesJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Finite));
const GoalRaceJsonSchema = Schema.fromJsonString(GoalRace);
const BlockWeeksJsonSchema = Schema.fromJsonString(Schema.Array(PlanBlockWeek));
const AdaptationsJsonSchema = Schema.fromJsonString(Schema.Array(PlanAdaptation));

const RawPlanRow = Schema.Struct({
  goal_race: NullableString,
  block_weeks: Schema.String,
  adaptations: Schema.String,
  updated_at: Schema.Finite,
  change_seq: Schema.Finite,
});

const RawAccountDeletionRow = Schema.Struct({
  scheduled_for: NullableFinite,
});

const RawCountRow = Schema.Struct({
  count: Schema.Finite,
});

const RawBestEffortRow = Schema.Struct({
  run_id: Schema.String,
  distance_m: Schema.Finite,
  elapsed_seconds: Schema.Finite,
  date: Schema.String,
  avg_power: NullableFinite,
  avg_hr: NullableFinite,
});

const RawShoeRow = Schema.Struct({
  id: Schema.String,
  brand: Schema.String,
  model: Schema.String,
  custom_name: NullableString,
  starting_km: Schema.Finite,
  limit_km: NullableFinite,
  default_families: Schema.String,
  retired_at: NullableFinite,
  change_seq: Schema.Finite,
});

const RawShoeMileageRow = Schema.Struct({
  shoe_id: Schema.String,
  total_distance_m: Schema.Finite,
});

const RawRouteRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  distance_m: Schema.Finite,
  elevation_gain_m: Schema.Finite,
  shape: RouteShape,
  surface_breakdown: Schema.String,
  waytype_breakdown: Schema.String,
  polyline: Schema.String,
  control_points: Schema.String,
  watch_polyline: Schema.String,
  elevation_profile: NullableString,
  change_seq: Schema.Finite,
});

const RawStretchRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  route_id: NullableString,
  distance_m: Schema.Finite,
  elevation_gain_m: Schema.Finite,
  avg_grade_pct: Schema.Finite,
  change_seq: Schema.Finite,
});

const RawStretchAttemptRow = Schema.Struct({
  id: Schema.String,
  stretch_id: Schema.String,
  run_id: Schema.String,
  date: Schema.String,
  elapsed_seconds: Schema.Finite,
  average_power_w: NullableFinite,
  average_heart_rate_bpm: NullableFinite,
  efficiency_w_per_bpm: NullableFinite,
});

const RawSettingsRow = Schema.Struct({
  distance_unit: DistanceUnit,
  power_display: PowerDisplay,
  temp_unit: TempUnit,
  power_smoothing_sec: PowerSmoothingSec,
  auto_pause_easy: Schema.Finite,
  cp_mode: CpMode,
  manual_cp_watts: NullableFinite,
  time_zone: Schema.String,
  zone_boundaries_pct: ZoneBoundariesJsonSchema,
  change_seq: Schema.Finite,
});

/** The settings of a runner who never changed them. */
export const DEFAULT_USER_SETTINGS: StoredSettings = {
  distanceUnit: "km",
  powerDisplay: "watts",
  tempUnit: "c",
  powerSmoothingSec: 3,
  autoPauseEasy: true,
  cpMode: "auto",
  manualCpWatts: null,
  timeZone: DEFAULT_TIME_ZONE,
  zoneBoundariesPct: DEFAULT_ZONE_BOUNDARIES_PCT,
  changeSeq: 0,
};

export const encodeJsonField = <S extends Schema.Top>(
  schema: S,
  operation: string,
  value: S["Type"],
): Effect.Effect<string, UserStoreError, S["EncodingServices"]> =>
  Schema.encodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(
      (error) =>
        new UserStoreError({
          operation,
          message: String(error),
        }),
    ),
    Effect.map((encoded) => String(encoded)),
  );

/** Returns ranked all-time and current-year Best Efforts per standard distance. */
/** The records of all time and of the current year of the runner. */
export const getRecords = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<StoredRecordsReport, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const yearKey = Str.slice(0, 4)(localDateOf(nowMs, yield* readTimeZone(sql)));
    const rows = yield* sql.exec(
      "SELECT run_id, distance_m, elapsed_seconds, date, avg_power, avg_hr FROM best_efforts",
    );
    const entries: ReadonlyArray<BestEffortRecord> = yield* Effect.forEach(rows, (raw) =>
      Effect.map(decodeRow(RawBestEffortRow, "getRecords.row", raw), (row) => ({
        distanceM: row.distance_m,
        runId: row.run_id,
        elapsedSeconds: row.elapsed_seconds,
        date: row.date,
        avgPower: row.avg_power,
        avgHr: row.avg_hr,
      })),
    );

    const ranked = rankBestEfforts(entries);
    return {
      year: Number(yearKey),
      distances: Arr.map(ranked.distances, (bucket) => ({
        distanceM: bucket.distanceM,
        allTime: Arr.fromIterable(bucket.allTime),
        currentYear: Arr.fromIterable(bucket.byYear[yearKey] ?? []),
      })),
    };
  });

const loadShoeMileageById = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<Map<string, number>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      "SELECT shoe_id, SUM(distance_m) AS total_distance_m FROM runs WHERE shoe_id IS NOT NULL GROUP BY shoe_id",
    );
    const map = new Map<string, number>();
    for (const raw of rows) {
      const decoded = yield* decodeRow(RawShoeMileageRow, "loadShoeMileageById", raw);
      map.set(decoded.shoe_id, Math.round((decoded.total_distance_m / 1000) * 100) / 100);
    }
    return map;
  });

const hydrateShoe = (
  row: typeof RawShoeRow.Type,
  loggedKm: number,
): Effect.Effect<StoredShoe, UserStoreError> =>
  Effect.map(
    decodeRow(FamiliesJsonSchema, "hydrateShoe.defaultFamilies", row.default_families),
    (defaultFamilies): StoredShoe => ({
      id: row.id,
      brand: row.brand,
      model: row.model,
      customName: row.custom_name,
      startingKm: row.starting_km,
      limitKm: row.limit_km,
      loggedKm,
      defaultFamilies: Arr.fromIterable(defaultFamilies),
      retiredAt: row.retired_at,
      changeSeq: row.change_seq,
    }),
  );

/** Lists all shoes in the user's garage with computed logged mileage. */
export const listShoes = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredShoe>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM shoes ORDER BY change_seq ASC");
    const mileageById = yield* loadShoeMileageById(sql);
    return yield* readableRows(rows, (raw) =>
      Effect.flatMap(decodeRow(RawShoeRow, "listShoes.row", raw), (row) =>
        hydrateShoe(row, mileageById.get(row.id) ?? 0),
      ),
    );
  });

/** Creates a new shoe in the user's garage. */
export const createShoe = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateShoeInput,
): Effect.Effect<StoredShoe, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const changeSeq = yield* incrementChangeSeq(sql);
      const defaultFamilies = input.defaultFamilies ?? [];
      const familiesJson = yield* encodeJsonField(
        FamiliesJsonSchema,
        "createShoe.encodeFamilies",
        defaultFamilies,
      );
      const startingKm = input.startingKm ?? 0;
      const customName = input.customName ?? null;
      const limitKm = input.limitKm ?? null;

      yield* sql.exec(
        `INSERT INTO shoes (
          id, brand, model, custom_name, starting_km, limit_km,
          default_families, retired_at, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.brand,
          input.model,
          customName,
          startingKm,
          limitKm,
          familiesJson,
          null,
          changeSeq,
        ],
      );

      return {
        id,
        brand: input.brand,
        model: input.model,
        customName,
        startingKm,
        limitKm,
        loggedKm: 0,
        defaultFamilies: Arr.fromIterable(defaultFamilies),
        retiredAt: null,
        changeSeq,
      };
    }),
  );

const mergeShoePatch = (
  existing: StoredShoe,
  patch: StoredUpdateShoeInput,
  changeSeq: number,
): StoredShoe => ({
  id: existing.id,
  brand: patch.brand ?? existing.brand,
  model: patch.model ?? existing.model,
  customName: patch.customName !== undefined ? patch.customName : existing.customName,
  startingKm: patch.startingKm ?? existing.startingKm,
  limitKm: patch.limitKm !== undefined ? patch.limitKm : existing.limitKm,
  loggedKm: existing.loggedKm,
  defaultFamilies: Arr.fromIterable(patch.defaultFamilies ?? existing.defaultFamilies),
  retiredAt: patch.retiredAt !== undefined ? patch.retiredAt : existing.retiredAt,
  changeSeq,
});

/** Updates fields on an existing shoe and returns the updated shoe, or `null` if missing. */
export const updateShoe = <R>(
  sql: UserStoreSql<R>,
  shoeId: string,
  patch: StoredUpdateShoeInput,
): Effect.Effect<StoredShoe | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const rows = yield* sql.exec("SELECT * FROM shoes WHERE id = ?", [shoeId]);
      const first = Arr.head(rows);
      if (Option.isNone(first)) {
        return null;
      }
      const existingRaw = yield* decodeRow(RawShoeRow, "updateShoe.existing", first.value);
      const mileageById = yield* loadShoeMileageById(sql);
      const existing = yield* hydrateShoe(existingRaw, mileageById.get(shoeId) ?? 0);
      const changeSeq = yield* incrementChangeSeq(sql);
      const next = mergeShoePatch(existing, patch, changeSeq);

      const familiesJson = yield* encodeJsonField(
        FamiliesJsonSchema,
        "updateShoe.encodeFamilies",
        next.defaultFamilies,
      );

      yield* sql.exec(
        `UPDATE shoes
         SET brand = ?, model = ?, custom_name = ?, starting_km = ?, limit_km = ?,
             default_families = ?, retired_at = ?, change_seq = ?
         WHERE id = ?`,
        [
          next.brand,
          next.model,
          next.customName,
          next.startingKm,
          next.limitKm,
          familiesJson,
          next.retiredAt,
          changeSeq,
          shoeId,
        ],
      );

      return next;
    }),
  );

const hydrateRoute = (row: typeof RawRouteRow.Type): Effect.Effect<StoredRoute, UserStoreError> =>
  Effect.gen(function* () {
    const surfaceBreakdown = yield* decodeRow(
      BreakdownJsonSchema,
      "hydrateRoute.surfaceBreakdown",
      row.surface_breakdown,
    );
    const waytypeBreakdown = yield* decodeRow(
      BreakdownJsonSchema,
      "hydrateRoute.waytypeBreakdown",
      row.waytype_breakdown,
    );
    const controlPoints = yield* decodeRow(
      ControlPointsJsonSchema,
      "hydrateRoute.controlPoints",
      row.control_points,
    );
    const elevation =
      row.elevation_profile === null
        ? null
        : yield* decodeRow(ElevationJsonSchema, "hydrateRoute.elevation", row.elevation_profile);
    return {
      id: row.id,
      name: row.name,
      distanceM: row.distance_m,
      elevationGainM: row.elevation_gain_m,
      shape: row.shape,
      surfaceBreakdown: Arr.fromIterable(surfaceBreakdown),
      waytypeBreakdown: Arr.fromIterable(waytypeBreakdown),
      polyline: row.polyline,
      controlPoints: Arr.fromIterable(controlPoints),
      watchPolyline: row.watch_polyline,
      elevation,
      changeSeq: row.change_seq,
    };
  });

/** Lists all saved GPX routes for the user. */
export const listRoutes = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredRoute>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM routes ORDER BY change_seq DESC");
    return yield* readableRows(rows, (raw) =>
      Effect.flatMap(decodeRow(RawRouteRow, "listRoutes.row", raw), hydrateRoute),
    );
  });

/** The climb that a route stores. A synthetic profile is not terrain, so it stores no climb. */
const storedClimbM = (input: StoredCreateRouteInput): number =>
  input.elevation?.source === "synthetic" ? 0 : input.elevationGainM;

/** Creates a saved GPX route. */
export const createRoute = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateRouteInput,
): Effect.Effect<StoredRoute, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const changeSeq = yield* incrementChangeSeq(sql);
      const surfaceBreakdown = input.surfaceBreakdown ?? [];
      const waytypeBreakdown = input.waytypeBreakdown ?? [];
      const surfaceJson = yield* encodeJsonField(
        BreakdownJsonSchema,
        "createRoute.surfaceBreakdown",
        surfaceBreakdown,
      );
      const waytypeJson = yield* encodeJsonField(
        BreakdownJsonSchema,
        "createRoute.waytypeBreakdown",
        waytypeBreakdown,
      );
      const controlPoints = input.controlPoints ?? [];
      const controlPointsJson = yield* encodeJsonField(
        ControlPointsJsonSchema,
        "createRoute.controlPoints",
        controlPoints,
      );
      const elevation = input.elevation ?? null;
      const elevationGainM = storedClimbM(input);
      const elevationJson =
        elevation === null
          ? null
          : yield* encodeJsonField(ElevationJsonSchema, "createRoute.elevation", elevation);
      const watchPolyline =
        input.watchPolyline ?? encodePolyline(simplifyPolyline(decodePolyline(input.polyline)));

      yield* sql.exec(
        `INSERT INTO routes (
          id, name, distance_m, elevation_gain_m, shape,
          surface_breakdown, waytype_breakdown, polyline,
          control_points, watch_polyline, elevation_profile, preference, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.name,
          input.distanceM,
          elevationGainM,
          input.shape,
          surfaceJson,
          waytypeJson,
          input.polyline,
          controlPointsJson,
          watchPolyline,
          elevationJson,
          input.preference ?? null,
          changeSeq,
        ],
      );

      return {
        id,
        name: input.name,
        distanceM: input.distanceM,
        elevationGainM,
        shape: input.shape,
        surfaceBreakdown: Arr.fromIterable(surfaceBreakdown),
        waytypeBreakdown: Arr.fromIterable(waytypeBreakdown),
        polyline: input.polyline,
        controlPoints: Arr.fromIterable(controlPoints),
        watchPolyline,
        elevation,
        changeSeq,
      };
    }),
  );

/** Deletes a saved route by id and takes it from each scheduled run, returning `null` if absent. */
export const deleteRoute = <R>(
  sql: UserStoreSql<R>,
  routeId: string,
): Effect.Effect<DeleteEntityResult | null, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const existing = yield* sql.exec("SELECT id FROM routes WHERE id = ?", [routeId]);
      if (existing.length === 0) {
        return null;
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec("UPDATE stretches SET route_id = NULL, change_seq = ? WHERE route_id = ?", [
        changeSeq,
        routeId,
      ]);
      yield* releaseRoute(sql, routeId, changeSeq);
      yield* sql.exec("DELETE FROM routes WHERE id = ?", [routeId]);
      return { deletedId: routeId, changeSeq };
    }),
  );

const toStretchAttempt = (row: typeof RawStretchAttemptRow.Type): StretchAttempt => ({
  id: row.id,
  stretchId: row.stretch_id,
  runId: row.run_id,
  date: row.date,
  elapsedSeconds: row.elapsed_seconds,
  averagePowerW: row.average_power_w,
  averageHeartRateBpm: row.average_heart_rate_bpm,
  efficiencyWPerBpm: row.efficiency_w_per_bpm,
});

/** Lists all Personal Stretches and their matched attempts. */
export const listStretches = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<ReadonlyArray<StoredStretch>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const stretchRows = yield* sql.exec("SELECT * FROM stretches ORDER BY change_seq DESC");
    const attemptRows = yield* sql.exec(
      "SELECT * FROM stretch_attempts ORDER BY date DESC, change_seq DESC",
    );

    const attemptsByStretch = new Map<string, Array<StretchAttempt>>();
    for (const raw of attemptRows) {
      const decoded = yield* decodeRow(RawStretchAttemptRow, "listStretches.attempt", raw);
      const list = attemptsByStretch.get(decoded.stretch_id) ?? [];
      list.push(toStretchAttempt(decoded));
      attemptsByStretch.set(decoded.stretch_id, list);
    }

    return yield* Effect.forEach(stretchRows, (raw) =>
      Effect.map(decodeRow(RawStretchRow, "listStretches.row", raw), (row): StoredStretch => ({
        id: row.id,
        name: row.name,
        routeId: row.route_id,
        distanceM: row.distance_m,
        elevationGainM: row.elevation_gain_m,
        avgGradePct: row.avg_grade_pct,
        attempts: attemptsByStretch.get(row.id) ?? [],
        changeSeq: row.change_seq,
      })),
    );
  });

const validateStretchRefs = <R>(
  sql: UserStoreSql<R>,
  routeId: string | null,
  attempts: ReadonlyArray<NonNullable<StoredCreateStretchInput["attempts"]>[number]>,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    if (routeId !== null) {
      const routeRows = yield* sql.exec("SELECT id FROM routes WHERE id = ?", [routeId]);
      if (routeRows.length === 0) {
        return yield* new UserStoreError({
          operation: "createStretch.routeCheck",
          message: `Route ${routeId} does not exist.`,
        });
      }
    }
    for (const attempt of attempts) {
      const runRows = yield* sql.exec("SELECT id FROM runs WHERE id = ?", [attempt.runId]);
      if (runRows.length === 0) {
        return yield* new UserStoreError({
          operation: "createStretch.runCheck",
          message: `Run ${attempt.runId} does not exist.`,
        });
      }
    }
  });

const insertStretchAttempt = <R>(
  sql: UserStoreSql<R>,
  stretchId: string,
  index: number,
  attempt: NonNullable<StoredCreateStretchInput["attempts"]>[number],
  changeSeq: number,
): Effect.Effect<StretchAttempt, UserStoreError, R> =>
  Effect.gen(function* () {
    const attemptId = `${stretchId}_att_${index + 1}`;
    const rawEfficiency =
      attempt.averagePowerW !== null && attempt.averageHeartRateBpm !== null
        ? computeEfficiency(attempt.averagePowerW, attempt.averageHeartRateBpm)
        : null;
    const efficiencyWPerBpm =
      rawEfficiency !== null ? Math.round(rawEfficiency * 1000) / 1000 : null;

    yield* sql.exec(
      `INSERT INTO stretch_attempts (
        id, stretch_id, run_id, date, elapsed_seconds,
        average_power_w, average_heart_rate_bpm, efficiency_w_per_bpm, change_seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        attemptId,
        stretchId,
        attempt.runId,
        attempt.date,
        attempt.elapsedSeconds,
        attempt.averagePowerW,
        attempt.averageHeartRateBpm,
        efficiencyWPerBpm,
        changeSeq,
      ],
    );

    return {
      id: attemptId,
      stretchId,
      runId: attempt.runId,
      date: attempt.date,
      elapsedSeconds: attempt.elapsedSeconds,
      averagePowerW: attempt.averagePowerW,
      averageHeartRateBpm: attempt.averageHeartRateBpm,
      efficiencyWPerBpm,
    };
  });

/** Creates a Personal Stretch along with optional initial attempts and W/bpm efficiency. */
export const createStretch = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateStretchInput,
): Effect.Effect<StoredStretch, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const changeSeq = yield* incrementChangeSeq(sql);
      const routeId = input.routeId ?? null;
      const inputAttempts = input.attempts ?? [];
      yield* validateStretchRefs(sql, routeId, inputAttempts);

      yield* sql.exec(
        `INSERT INTO stretches (
          id, name, route_id, distance_m, elevation_gain_m, avg_grade_pct, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.name,
          routeId,
          input.distanceM,
          input.elevationGainM,
          input.avgGradePct,
          changeSeq,
        ],
      );

      const attempts = yield* Effect.forEach(inputAttempts, (attempt, index) =>
        insertStretchAttempt(sql, id, index, attempt, changeSeq),
      );

      return {
        id,
        name: input.name,
        routeId,
        distanceM: input.distanceM,
        elevationGainM: input.elevationGainM,
        avgGradePct: input.avgGradePct,
        attempts,
        changeSeq,
      };
    }),
  );

/** Reads the user's persisted settings, returning defaults when unset. */
export const getSettings = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredSettings, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM user_settings WHERE id = 1");
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return DEFAULT_USER_SETTINGS;
    }
    const row = yield* decodeRow(RawSettingsRow, "getSettings.row", first.value);
    return {
      distanceUnit: row.distance_unit,
      powerDisplay: row.power_display,
      tempUnit: row.temp_unit,
      powerSmoothingSec: row.power_smoothing_sec,
      autoPauseEasy: row.auto_pause_easy !== 0,
      cpMode: row.cp_mode,
      manualCpWatts: row.manual_cp_watts,
      timeZone: row.time_zone,
      zoneBoundariesPct: Arr.fromIterable(row.zone_boundaries_pct),
      changeSeq: row.change_seq,
    };
  });

/** The value of a patch field, or the current value for an absent field. `null` is a value. */
const patched = <A>(value: A | undefined, current: A): A => (value === undefined ? current : value);

const mergeSettings = (
  current: StoredSettings,
  patch: StoredUpdateSettingsInput,
  changeSeq: number,
): StoredSettings => ({
  distanceUnit: patched(patch.distanceUnit, current.distanceUnit),
  powerDisplay: patched(patch.powerDisplay, current.powerDisplay),
  tempUnit: patched(patch.tempUnit, current.tempUnit),
  powerSmoothingSec: patched(patch.powerSmoothingSec, current.powerSmoothingSec),
  autoPauseEasy: patched(patch.autoPauseEasy, current.autoPauseEasy),
  cpMode: patched(patch.cpMode, current.cpMode),
  manualCpWatts: patched(patch.manualCpWatts, current.manualCpWatts),
  timeZone: patched(patch.timeZone, current.timeZone),
  zoneBoundariesPct: patched(patch.zoneBoundariesPct, current.zoneBoundariesPct),
  changeSeq,
});

/**
 * Merges partial settings updates into the singleton `user_settings` row. A
 * patch with a time zone also gives that zone to each run without one.
 * `fill` holds the loads that the caller computed from the samples. The
 * write fails when the store changed after the caller read it.
 */
export const updateSettings = <R>(
  sql: UserStoreSql<R>,
  patch: StoredUpdateSettingsInput,
  fill: ZoneFill | null = null,
): Effect.Effect<
  StoredSettings,
  StaleZoneFillError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      const current = yield* getSettings(sql);
      const fillRuns =
        patch.timeZone === undefined ? [] : yield* freshFillRuns(sql, patch.timeZone, fill);
      const changeSeq = yield* incrementChangeSeq(sql);
      const next = mergeSettings(current, patch, changeSeq);
      const zoneBoundariesJson = yield* encodeJsonField(
        ZoneBoundariesJsonSchema,
        "updateSettings.zoneBoundaries",
        next.zoneBoundariesPct,
      );

      yield* sql.exec(
        `INSERT INTO user_settings (
          id, distance_unit, power_display, temp_unit, power_smoothing_sec,
          auto_pause_easy, cp_mode, manual_cp_watts, time_zone, zone_boundaries_pct, change_seq
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          distance_unit = excluded.distance_unit,
          power_display = excluded.power_display,
          temp_unit = excluded.temp_unit,
          power_smoothing_sec = excluded.power_smoothing_sec,
          auto_pause_easy = excluded.auto_pause_easy,
          cp_mode = excluded.cp_mode,
          manual_cp_watts = excluded.manual_cp_watts,
          time_zone = excluded.time_zone,
          zone_boundaries_pct = excluded.zone_boundaries_pct,
          change_seq = excluded.change_seq`,
        [
          next.distanceUnit,
          next.powerDisplay,
          next.tempUnit,
          next.powerSmoothingSec,
          next.autoPauseEasy ? 1 : 0,
          next.cpMode,
          next.manualCpWatts,
          next.timeZone,
          zoneBoundariesJson,
          changeSeq,
        ],
      );
      yield* fillRunZones(sql, fillRuns, next.timeZone, changeSeq, fill?.loads ?? []);
      if (next.cpMode !== current.cpMode || next.manualCpWatts !== current.manualCpWatts) {
        const today = localDateOf(yield* Clock.currentTimeMillis, next.timeZone);
        yield* recordCpSetting(sql, today, next);
      }

      return next;
    }),
  );

/** Reads the user's persisted training plan, or `null` when none is saved. */
export const getPlan = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredPlan | null, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM training_plan WHERE id = 1");
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawPlanRow, "getPlan.row", first.value);
    const goalRace =
      row.goal_race === null
        ? null
        : yield* decodeRow(GoalRaceJsonSchema, "getPlan.goalRace", row.goal_race);
    const blockWeeks = yield* decodeRow(
      BlockWeeksJsonSchema,
      "getPlan.blockWeeks",
      row.block_weeks,
    );
    const adaptations = yield* decodeRow(
      AdaptationsJsonSchema,
      "getPlan.adaptations",
      row.adaptations,
    );
    return {
      goalRace,
      blockWeeks: Arr.fromIterable(blockWeeks),
      adaptations: Arr.fromIterable(adaptations),
      updatedAt: row.updated_at,
      changeSeq: row.change_seq,
    };
  });

/** Two goals with the same day and distance. The target time and the name can differ. */
const isSameRace = (a: StoredPlan["goalRace"], b: StoredPlan["goalRace"]): boolean =>
  a?.date === b?.date && a?.distanceKm === b?.distanceKm;

/** Replaces the user's persisted training plan and advances `change_seq`. */
export const putPlan = <R>(
  sql: UserStoreSql<R>,
  input: StoredPutPlanInput,
  nowMs: number,
): Effect.Effect<StoredPlan, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      const previousGoal = (yield* getPlan(sql))?.goalRace ?? null;
      const changeSeq = yield* incrementChangeSeq(sql);
      const goalRaceJson =
        input.goalRace === null
          ? null
          : yield* encodeJsonField(GoalRaceJsonSchema, "putPlan.goalRace", input.goalRace);
      const blockWeeksJson = yield* encodeJsonField(
        BlockWeeksJsonSchema,
        "putPlan.blockWeeks",
        input.blockWeeks,
      );
      const adaptationsJson = yield* encodeJsonField(
        AdaptationsJsonSchema,
        "putPlan.adaptations",
        input.adaptations,
      );

      yield* sql.exec(
        `INSERT INTO training_plan (
          id, goal_race, block_weeks, adaptations, updated_at, change_seq
        ) VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          goal_race = excluded.goal_race,
          block_weeks = excluded.block_weeks,
          adaptations = excluded.adaptations,
          updated_at = excluded.updated_at,
          change_seq = excluded.change_seq`,
        [goalRaceJson, blockWeeksJson, adaptationsJson, nowMs, changeSeq],
      );
      if (!isSameRace(input.goalRace, previousGoal)) {
        yield* advanceGoalRuns(sql, previousGoal, input.goalRace, changeSeq);
        yield* markPredictionsStale(sql, FIRST_PREDICTION_DAY);
      }

      return {
        goalRace: input.goalRace,
        blockWeeks: Arr.fromIterable(input.blockWeeks),
        adaptations: Arr.fromIterable(input.adaptations),
        updatedAt: nowMs,
        changeSeq,
      };
    }),
  );

const readTableCount = <R>(
  sql: UserStoreSql<R>,
  table:
    | "runs"
    | "routes"
    | "stretches"
    | "shoes"
    | "scheduled_runs"
    | "workouts WHERE deleted_at IS NULL",
): Effect.Effect<number, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(`SELECT COUNT(*) AS count FROM ${table}`);
    const first = Arr.head(rows);
    if (Option.isNone(first)) {
      return 0;
    }
    const decoded = yield* decodeRow(RawCountRow, `readTableCount.${table}`, first.value);
    return decoded.count;
  });

const readAccountCounts = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredAccountCounts, UserStoreError, R> =>
  Effect.gen(function* () {
    const runs = yield* readTableCount(sql, "runs");
    const routes = yield* readTableCount(sql, "routes");
    const stretches = yield* readTableCount(sql, "stretches");
    const shoes = yield* readTableCount(sql, "shoes");
    const workouts = yield* readTableCount(sql, "workouts WHERE deleted_at IS NULL");
    const scheduledRuns = yield* readTableCount(sql, "scheduled_runs");
    return { runs, routes, stretches, shoes, workouts, scheduledRuns };
  });

/** Reads the user's scheduled account deletion timestamp and stored item counts. */
export const getAccountDeletion = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredAccountDeletionState, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT scheduled_for FROM account_deletion WHERE id = 1");
    const first = Arr.head(rows);
    let scheduledForMs: number | null = null;
    if (Option.isSome(first)) {
      const decoded = yield* decodeRow(
        RawAccountDeletionRow,
        "getAccountDeletion.row",
        first.value,
      );
      scheduledForMs = decoded.scheduled_for;
    }
    const counts = yield* readAccountCounts(sql);
    return { scheduledForMs, counts };
  });

/** Sets or clears the scheduled account deletion timestamp and returns updated state. */
export const setAccountDeletion = <R>(
  sql: UserStoreSql<R>,
  scheduledForMs: number | null,
  nowMs: number,
): Effect.Effect<StoredAccountDeletionState, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec(
        `INSERT INTO account_deletion (id, scheduled_for, updated_at, change_seq)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scheduled_for = excluded.scheduled_for,
           updated_at = excluded.updated_at,
           change_seq = excluded.change_seq`,
        [scheduledForMs, nowMs, changeSeq],
      );
      const counts = yield* readAccountCounts(sql);
      return { scheduledForMs, counts };
    }),
  );

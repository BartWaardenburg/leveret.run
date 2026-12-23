/**
 * UserStore v6 entity operations: Best Efforts records, shoe garage, saved GPX
 * routes, Personal Stretches, and per-user settings.
 */
import { PowerSource } from "@leveret/contract/Recording";
import { BestEffortRecord } from "@leveret/contract/Records";
import { RouteBreakdownEntry, RouteShape } from "@leveret/contract/Routes";
import { ElevationProfile, RouteCoordinate } from "@leveret/contract/Routing";
import {
  CpMode,
  DEFAULT_ZONE_BOUNDARIES_PCT,
  DistanceUnit,
  PowerDisplay,
  PowerSourceMode,
  PowerSmoothingSec,
  TempUnit,
} from "@leveret/contract/Settings";
import { type CreateStretchAttemptInput, StretchAttempt } from "@leveret/contract/Stretches";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { rankBestEfforts } from "@leveret/models/bestEfforts";
import { computeEfficiency } from "@leveret/models/Load";
import { decodePolyline, encodePolyline, simplifyPolyline } from "@leveret/models/Route";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import { usableCpWatts } from "../plan/effectiveCp.ts";
import {
  decodeRow,
  type DeleteEntityResult,
  LATEST_SCHEMA_VERSION,
  PlanWriteError,
  type StoredAccountCounts,
  type StoredAccountDeletionState,
  type StoredCreateRouteInput,
  type StoredCreateShoeInput,
  type StoredCreateStretchInput,
  type StoredList,
  type StoredPartList,
  type StoredRecordsReport,
  type StoredRoute,
  type StoredSettings,
  type StoredShoe,
  type StoredStretch,
  type StoredUpdateSettingsInput,
  type StoredUpdateShoeInput,
  UserStoreError,
  type SqlParam,
  type SqlRow,
  type StaleZoneFillError,
  type UserStoreMigrationError,
  type UserStoreSql,
} from "./schema.ts";
import { DEFAULT_TIME_ZONE, localDateOf } from "../time/localDate.ts";
import { recordCpSetting, recordManualCpSource } from "./predictionState.ts";
import { releaseRoute } from "./runLink.ts";
import {
  incrementChangeSeq,
  migrateStore,
  readableList,
  readableRow,
  readMetaInteger,
  readTimeZone,
  recomputeCpAndLoadFromDate,
  recomputeModels,
  textOf,
} from "./store.ts";
import { readActiveSource } from "./activeSource.ts";
import { fillRunZones, freshFillRuns, type ZoneFill } from "./zoneFill.ts";

const NullableFinite = Schema.NullOr(Schema.Finite);
const NullableString = Schema.NullOr(Schema.String);

const FamiliesJsonSchema = Schema.fromJsonString(Schema.Array(WorkoutFamily));
const BreakdownJsonSchema = Schema.fromJsonString(Schema.Array(RouteBreakdownEntry));
const ControlPointsJsonSchema = Schema.fromJsonString(Schema.Array(RouteCoordinate));
const ElevationJsonSchema = Schema.fromJsonString(ElevationProfile);
const ZoneBoundariesJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Finite));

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

const RawPreferenceRow = Schema.Struct({ preference: NullableString });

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
  manual_cp_source: Schema.NullOr(PowerSource),
  power_source_mode: PowerSourceMode,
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
  powerSourceMode: "auto",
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

/** Reads a best effort and checks it against the contract. */
export const decodeBestEffort = (raw: SqlRow): Effect.Effect<BestEffortRecord, UserStoreError> =>
  Effect.flatMap(decodeRow(RawBestEffortRow, "bestEfforts.row", raw), (row) =>
    decodeRow(Schema.toType(BestEffortRecord), "bestEfforts.document", {
      distanceM: row.distance_m,
      runId: row.run_id,
      elapsedSeconds: row.elapsed_seconds,
      date: row.date,
      avgPower: row.avg_power,
      avgHr: row.avg_hr,
    }),
  );

/** The records of all time and of the current year of the runner. */
export const getRecords = <R>(
  sql: UserStoreSql<R>,
  nowMs: number,
): Effect.Effect<StoredRecordsReport, UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const yearKey = Str.slice(0, 4)(localDateOf(nowMs, yield* readTimeZone(sql)));
      const rows = yield* sql.exec(
        "SELECT run_id, distance_m, elapsed_seconds, date, avg_power, avg_hr FROM best_efforts",
      );
      const [entries, unreadable] = Arr.partition(
        yield* Effect.forEach(rows, (row) =>
          Effect.map(
            readableRow(row, decodeBestEffort),
            Result.fromOption(() => ({
              distanceM: row["distance_m"],
              runId: textOf(row["run_id"]),
            })),
          ),
        ),
        (result) => result,
      );
      const { distances } = rankBestEfforts(entries);
      const runIdsAt = (isAt: (distance: SqlParam | undefined) => boolean): ReadonlyArray<string> =>
        Arr.dedupe(
          Arr.flatMap(unreadable, ({ distanceM, runId }) => (isAt(distanceM) ? [runId] : [])),
        );
      return {
        year: Number(yearKey),
        distances: Arr.map(distances, ({ allTime, byYear, distanceM }) => {
          const unreadableIds = runIdsAt((distance) => distance === distanceM);
          return {
            distanceM,
            allTime: Arr.fromIterable(allTime),
            currentYear: Arr.fromIterable(byYear[yearKey] ?? []),
            ...(unreadableIds.length === 0 ? {} : { unreadableIds }),
          };
        }),
        unreadableIds: runIdsAt(
          (distance) => !Arr.some(distances, ({ distanceM }) => distanceM === distance),
        ),
        changeSeq: yield* readMetaInteger(sql, "change_seq"),
      };
    }),
  );

const loadShoeMileageById = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<Map<string, number>, UserStoreError, R> =>
  Effect.gen(function* () {
    const rows = yield* sql.exec(
      // An infinite distance would hide each shoe.
      `SELECT shoe_id, SUM(distance_m) AS total_distance_m FROM runs
       WHERE shoe_id IS NOT NULL AND abs(distance_m) < 9e999 GROUP BY shoe_id`,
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
): Effect.Effect<StoredList<StoredShoe>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM shoes ORDER BY change_seq ASC");
    const mileageById = yield* loadShoeMileageById(sql);
    return yield* readableList(rows, (raw) =>
      Effect.flatMap(decodeRow(RawShoeRow, "listShoes.row", raw), (row) =>
        hydrateShoe(row, mileageById.get(row.id) ?? 0),
      ),
    );
  });

const itemConflict = (item: string, id: string): PlanWriteError =>
  new PlanWriteError({
    code: "conflict",
    message: `${item} ${id} exists with other content, or it is deleted.`,
  });

/** The new shoe of a request. */
const shoeOf = (id: string, input: StoredCreateShoeInput): Omit<StoredShoe, "changeSeq"> => ({
  id,
  brand: input.brand,
  model: input.model,
  customName: input.customName ?? null,
  startingKm: input.startingKm ?? 0,
  limitKm: input.limitKm ?? null,
  loggedKm: 0,
  defaultFamilies: Arr.fromIterable(input.defaultFamilies ?? []),
  retiredAt: null,
});

const readShoe = <R>(
  sql: UserStoreSql<R>,
  shoeId: string,
): Effect.Effect<StoredShoe | null, UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM shoes WHERE id = ?", [shoeId]));
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawShoeRow, "readShoe.row", first.value);
    const mileageById = yield* loadShoeMileageById(sql);
    return yield* hydrateShoe(row, mileageById.get(shoeId) ?? 0);
  });

/**
 * Creates a new shoe in the user's garage. A repeat with the same identifier
 * and content gives the stored shoe. Other content conflicts.
 */
export const createShoe = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateShoeInput,
): Effect.Effect<StoredShoe, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const shoe = shoeOf(id, input);
      const stored = yield* readShoe(sql, id);
      if (stored !== null) {
        const { changeSeq, loggedKm } = stored;
        return Equal.equals(stored, { ...shoe, loggedKm, changeSeq })
          ? stored
          : yield* itemConflict("Shoe", id);
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec(
        `INSERT INTO shoes (
          id, brand, model, custom_name, starting_km, limit_km,
          default_families, retired_at, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          shoe.brand,
          shoe.model,
          shoe.customName,
          shoe.startingKm,
          shoe.limitKm,
          yield* encodeJsonField(
            FamiliesJsonSchema,
            "createShoe.encodeFamilies",
            shoe.defaultFamilies,
          ),
          null,
          changeSeq,
        ],
      );
      return { ...shoe, changeSeq };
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
      const existing = yield* readShoe(sql, shoeId);
      if (existing === null) {
        return null;
      }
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
): Effect.Effect<StoredList<StoredRoute>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const rows = yield* sql.exec("SELECT * FROM routes ORDER BY change_seq DESC");
    return yield* readableList(rows, (raw) =>
      Effect.flatMap(decodeRow(RawRouteRow, "listRoutes.row", raw), hydrateRoute),
    );
  });

/** The climb that a route stores. A synthetic profile is not terrain, so it stores no climb. */
const storedClimbM = (input: StoredCreateRouteInput): number =>
  input.elevation?.source === "synthetic" ? 0 : input.elevationGainM;

/** The new route of a request. */
const routeOf = (id: string, input: StoredCreateRouteInput): Omit<StoredRoute, "changeSeq"> => ({
  id,
  name: input.name,
  distanceM: input.distanceM,
  elevationGainM: storedClimbM(input),
  shape: input.shape,
  surfaceBreakdown: Arr.fromIterable(input.surfaceBreakdown ?? []),
  waytypeBreakdown: Arr.fromIterable(input.waytypeBreakdown ?? []),
  polyline: input.polyline,
  controlPoints: Arr.fromIterable(input.controlPoints ?? []),
  watchPolyline:
    input.watchPolyline ?? encodePolyline(simplifyPolyline(decodePolyline(input.polyline))),
  elevation: input.elevation ?? null,
});

/** The `store_meta` key that marks a deleted route, so a late repeat of its create does not restore it. */
const deletedRouteKey = (routeId: string): string => `deleted_route:${routeId}`;

/** The stored route of a repeated create, or `null` for a new identifier. */
const repeatedRoute = <R>(
  sql: UserStoreSql<R>,
  route: Omit<StoredRoute, "changeSeq">,
  preference: string | null,
): Effect.Effect<StoredRoute | null, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM routes WHERE id = ?", [route.id]));
    if (Option.isNone(first)) {
      const deleted = yield* sql.exec("SELECT value FROM store_meta WHERE key = ?", [
        deletedRouteKey(route.id),
      ]);
      return deleted.length === 0 ? null : yield* itemConflict("Route", route.id);
    }
    const stored = yield* Effect.flatMap(
      decodeRow(RawRouteRow, "createRoute.stored", first.value),
      hydrateRoute,
    );
    const row = yield* decodeRow(RawPreferenceRow, "createRoute.preference", first.value);
    return row.preference === preference &&
      Equal.equals(stored, { ...route, changeSeq: stored.changeSeq })
      ? stored
      : yield* itemConflict("Route", route.id);
  });

/**
 * Creates a saved GPX route. A repeat with the same identifier and content
 * gives the stored route. Other content or a deleted route conflicts.
 */
export const createRoute = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateRouteInput,
): Effect.Effect<StoredRoute, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const route = routeOf(id, input);
      const preference = input.preference ?? null;
      const stored = yield* repeatedRoute(sql, route, preference);
      if (stored !== null) {
        return stored;
      }
      const changeSeq = yield* incrementChangeSeq(sql);
      yield* sql.exec(
        `INSERT INTO routes (
          id, name, distance_m, elevation_gain_m, shape,
          surface_breakdown, waytype_breakdown, polyline,
          control_points, watch_polyline, elevation_profile, preference, change_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          route.name,
          route.distanceM,
          route.elevationGainM,
          route.shape,
          yield* encodeJsonField(
            BreakdownJsonSchema,
            "createRoute.surfaceBreakdown",
            route.surfaceBreakdown,
          ),
          yield* encodeJsonField(
            BreakdownJsonSchema,
            "createRoute.waytypeBreakdown",
            route.waytypeBreakdown,
          ),
          route.polyline,
          yield* encodeJsonField(
            ControlPointsJsonSchema,
            "createRoute.controlPoints",
            route.controlPoints,
          ),
          route.watchPolyline,
          route.elevation === null
            ? null
            : yield* encodeJsonField(ElevationJsonSchema, "createRoute.elevation", route.elevation),
          preference,
          changeSeq,
        ],
      );
      return { ...route, changeSeq };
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
      yield* sql.exec("INSERT OR REPLACE INTO store_meta (key, value) VALUES (?, ?)", [
        deletedRouteKey(routeId),
        changeSeq,
      ]);
      return { deletedId: routeId, changeSeq };
    }),
  );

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
    }),
  );

const storedStretchOf = (
  row: typeof RawStretchRow.Type,
  attempts: ReadonlyArray<StretchAttempt>,
): StoredStretch => ({
  id: row.id,
  name: row.name,
  routeId: row.route_id,
  distanceM: row.distance_m,
  elevationGainM: row.elevation_gain_m,
  avgGradePct: row.avg_grade_pct,
  attempts,
  changeSeq: row.change_seq,
});

/**
 * Lists all Personal Stretches with the matched attempts that read.
 * `incompleteIds` names the stretches of the other attempts.
 */
export const listStretches = <R>(
  sql: UserStoreSql<R>,
): Effect.Effect<StoredPartList<StoredStretch>, UserStoreError | UserStoreMigrationError, R> =>
  Effect.gen(function* () {
    yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
    const stretchRows = yield* sql.exec("SELECT * FROM stretches ORDER BY change_seq DESC");
    const attemptRows = yield* sql.exec(
      "SELECT * FROM stretch_attempts ORDER BY date DESC, change_seq DESC",
    );

    const attemptsByStretch = new Map<string, Array<StretchAttempt>>();
    const attempts = yield* readableList(attemptRows, decodeStretchAttempt, "stretch_id");
    for (const attempt of attempts.items) {
      const list = attemptsByStretch.get(attempt.stretchId) ?? [];
      list.push(attempt);
      attemptsByStretch.set(attempt.stretchId, list);
    }

    const stretches = yield* readableList(stretchRows, (raw) =>
      Effect.map(decodeRow(RawStretchRow, "listStretches.row", raw), (row) =>
        storedStretchOf(row, attemptsByStretch.get(row.id) ?? []),
      ),
    );
    return { ...stretches, incompleteIds: Arr.dedupe(attempts.unreadableIds) };
  });

/** A new stretch, and the route and the runs that it names and that do not exist. */
interface NewStretch {
  /** The stretch without the missing route and without the attempts of missing runs. */
  readonly stretch: Omit<StoredStretch, "changeSeq">;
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
    const attempts = Arr.map(input.attempts ?? [], (attempt, index) =>
      attemptOf(id, index, attempt),
    );
    const runIds = new Set(
      yield* Effect.filter(Arr.dedupe(Arr.map(attempts, ({ runId }) => runId)), (runId) =>
        Effect.map(
          sql.exec("SELECT id FROM runs WHERE id = ?", [runId]),
          (rows) => rows.length > 0,
        ),
      ),
    );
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

/**
 * The stored stretch of a repeated create, or `null` for a new identifier. The
 * delete of a route or a run also changes the stretch, so the comparison leaves
 * out what does not exist any more.
 */
const repeatedStretch = <R>(
  sql: UserStoreSql<R>,
  stretch: NewStretch["stretch"],
): Effect.Effect<StoredStretch | null, PlanWriteError | UserStoreError, R> =>
  Effect.gen(function* () {
    const first = Arr.head(yield* sql.exec("SELECT * FROM stretches WHERE id = ?", [stretch.id]));
    if (Option.isNone(first)) {
      return null;
    }
    const row = yield* decodeRow(RawStretchRow, "createStretch.stored", first.value);
    const attemptRows = yield* sql.exec(
      "SELECT * FROM stretch_attempts WHERE stretch_id = ? ORDER BY date DESC, change_seq DESC",
      [stretch.id],
    );
    const attempts = yield* Effect.forEach(attemptRows, decodeStretchAttempt);
    const stored = storedStretchOf(row, attempts);
    return Equal.equals(
      { ...stored, attempts: byAttemptId(attempts) },
      { ...stretch, attempts: byAttemptId(stretch.attempts), changeSeq: stored.changeSeq },
    )
      ? stored
      : yield* itemConflict("Stretch", stretch.id);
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

/**
 * Creates a Personal Stretch with its first attempts. A repeat with the same
 * identifier and content gives the stored stretch. Other content conflicts.
 */
export const createStretch = <R>(
  sql: UserStoreSql<R>,
  id: string,
  input: StoredCreateStretchInput,
): Effect.Effect<StoredStretch, PlanWriteError | UserStoreError | UserStoreMigrationError, R> =>
  sql.transaction(
    Effect.gen(function* () {
      yield* migrateStore(sql, LATEST_SCHEMA_VERSION);
      const { stretch, missing } = yield* newStretchOf(sql, id, input);
      const stored = yield* repeatedStretch(sql, stretch);
      if (stored !== null) {
        return stored;
      }
      if (missing[0] !== undefined) {
        return yield* new PlanWriteError({
          code: "invalid",
          message: `${missing[0]} does not exist.`,
        });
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
      yield* Effect.forEach(
        stretch.attempts,
        (attempt) => insertStretchAttempt(sql, attempt, changeSeq),
        { discard: true },
      );
      return { ...stretch, changeSeq };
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
      manualCpWatts: usableCpWatts(row.manual_cp_watts),
      ...(row.manual_cp_source === null ? {} : { manualCpSource: row.manual_cp_source }),
      powerSourceMode: row.power_source_mode,
      timeZone: row.time_zone,
      zoneBoundariesPct: Arr.fromIterable(row.zone_boundaries_pct),
      changeSeq: row.change_seq,
    };
  });

/** The value of a patch field, or the current value for an absent field. `null` is a value. */
const patched = <A>(value: A | undefined, current: A): A => (value === undefined ? current : value);

/** The settings with this source of the manual critical power, or without the key for `null`. */
const withManualCpSource = (settings: StoredSettings, source: PowerSource | null): StoredSettings =>
  source === null
    ? Struct.omit(settings, ["manualCpSource"])
    : { ...settings, manualCpSource: source };

const mergeSettings = (
  current: StoredSettings,
  patch: StoredUpdateSettingsInput,
  changeSeq: number,
): StoredSettings => {
  const manualCpWatts = patched(patch.manualCpWatts, current.manualCpWatts);
  const source = patch.manualCpSource ?? current.manualCpSource ?? null;
  return withManualCpSource(
    {
      distanceUnit: patched(patch.distanceUnit, current.distanceUnit),
      powerDisplay: patched(patch.powerDisplay, current.powerDisplay),
      tempUnit: patched(patch.tempUnit, current.tempUnit),
      powerSmoothingSec: patched(patch.powerSmoothingSec, current.powerSmoothingSec),
      autoPauseEasy: patched(patch.autoPauseEasy, current.autoPauseEasy),
      cpMode: patched(patch.cpMode, current.cpMode),
      manualCpWatts,
      powerSourceMode: patch.powerSourceMode ?? current.powerSourceMode ?? "auto",
      timeZone: patched(patch.timeZone, current.timeZone),
      zoneBoundariesPct: patched(patch.zoneBoundariesPct, current.zoneBoundariesPct),
      changeSeq,
    },
    manualCpWatts === null ? null : source,
  );
};

/** Tells if a patch gives a manual critical power that the settings do not use yet. */
const isNewManualCp = (current: StoredSettings, patch: StoredUpdateSettingsInput): boolean =>
  typeof patch.manualCpWatts === "number" &&
  (patch.manualCpWatts !== current.manualCpWatts || current.cpMode !== "manual");

/**
 * The power source of the manual critical power after a write. The source of
 * the client counts first. A new value, or a change to manual mode without a
 * stored source, gets the active one. Each other write keeps the source.
 */
const manualCpSourceOf = (
  current: StoredSettings,
  patch: StoredUpdateSettingsInput,
  active: PowerSource | null,
): PowerSource | null => {
  if (patch.manualCpSource !== undefined) {
    return patch.manualCpSource;
  }
  if (isNewManualCp(current, patch)) {
    return active;
  }
  return current.manualCpSource ?? (patch.cpMode === "manual" ? active : null);
};

/** Stores the source of the manual critical power, and logs a change of the critical power for today. */
const writeManualCp = <R>(
  sql: UserStoreSql<R>,
  current: StoredSettings,
  patch: StoredUpdateSettingsInput,
  next: StoredSettings,
  changeSeq: number,
): Effect.Effect<StoredSettings, UserStoreError, R> =>
  Effect.gen(function* () {
    const source =
      next.manualCpWatts === null
        ? null
        : manualCpSourceOf(current, patch, yield* readActiveSource(sql));
    yield* sql.exec("UPDATE user_settings SET manual_cp_source = ? WHERE id = 1", [source]);
    if (
      next.cpMode !== current.cpMode ||
      next.manualCpWatts !== current.manualCpWatts ||
      source !== (current.manualCpSource ?? null)
    ) {
      const today = localDateOf(yield* Clock.currentTimeMillis, next.timeZone);
      yield* recordCpSetting(sql, today, next);
      yield* recordManualCpSource(sql, today, source);
      // The runs from today on have the critical power of the new setting.
      yield* recomputeCpAndLoadFromDate(sql, yield* readActiveSource(sql), today, changeSeq);
    }
    return withManualCpSource(next, source);
  });

/** Tells if a patch sets the time zone and no other value. */
const isOnlyTimeZone = ({ timeZone, ...others }: StoredUpdateSettingsInput): boolean =>
  timeZone !== undefined && Arr.every(Struct.keys(others), (key) => others[key] === undefined);

/**
 * Tells if the settings already hold a change, so nothing is left to write. A
 * change from another number conflicts when it has other values. A time zone
 * always writes, because it also fills the runs without one.
 */
const isStoredChange = (
  current: StoredSettings,
  patch: StoredUpdateSettingsInput,
  baseChangeSeq: number,
): Effect.Effect<boolean, PlanWriteError> => {
  const holds = Equal.equals(current, mergeSettings(current, patch, current.changeSeq));
  return holds || baseChangeSeq === current.changeSeq
    ? Effect.succeed(holds && patch.timeZone === undefined)
    : Effect.fail(
        new PlanWriteError({
          code: "conflict",
          message: "The settings changed since this client read them. Read them again.",
        }),
      );
};

const writeSettings = <R>(
  sql: UserStoreSql<R>,
  next: StoredSettings,
): Effect.Effect<void, UserStoreError, R> =>
  Effect.gen(function* () {
    const zoneBoundariesJson = yield* encodeJsonField(
      ZoneBoundariesJsonSchema,
      "updateSettings.zoneBoundaries",
      next.zoneBoundariesPct,
    );

    yield* sql.exec(
      `INSERT INTO user_settings (
        id, distance_unit, power_display, temp_unit, power_smoothing_sec,
        auto_pause_easy, cp_mode, manual_cp_watts, time_zone, zone_boundaries_pct, change_seq,
        power_source_mode
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        change_seq = excluded.change_seq,
        power_source_mode = excluded.power_source_mode`,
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
        next.changeSeq,
        next.powerSourceMode ?? "auto",
      ],
    );
  });

/**
 * Merges partial settings updates into the singleton `user_settings` row. A
 * patch with a time zone also gives that zone to each run without one.
 * With a base change number, settings with another number and other values
 * conflict, and a repeat of stored values writes nothing. The browser sends the
 * time zone by itself, so a change of only the zone keeps the number.
 * `fill` holds the loads that the caller computed from the samples. The
 * write fails when the store changed after the caller read it.
 */
export const updateSettings = <R>(
  sql: UserStoreSql<R>,
  { baseChangeSeq, ...patch }: StoredUpdateSettingsInput,
  fill: ZoneFill | null = null,
): Effect.Effect<
  StoredSettings,
  PlanWriteError | StaleZoneFillError | UserStoreError | UserStoreMigrationError,
  R
> =>
  sql.transaction(
    Effect.gen(function* () {
      const current = yield* getSettings(sql);
      if (baseChangeSeq !== undefined && (yield* isStoredChange(current, patch, baseChangeSeq))) {
        return current;
      }
      const fillRuns =
        patch.timeZone === undefined ? [] : yield* freshFillRuns(sql, patch.timeZone, fill);
      const activeBefore = yield* readActiveSource(sql);
      const changeSeq = yield* incrementChangeSeq(sql);
      const next = mergeSettings(
        current,
        patch,
        isOnlyTimeZone(patch) ? current.changeSeq : changeSeq,
      );
      yield* writeSettings(sql, next);
      if ((yield* readActiveSource(sql)) !== activeBefore) {
        yield* recomputeModels(sql, { activeBefore, fromDate: null, changeSeq });
      }
      yield* fillRunZones(sql, fillRuns, next.timeZone, changeSeq, fill?.loads ?? []);
      return yield* writeManualCp(sql, current, patch, next, changeSeq);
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

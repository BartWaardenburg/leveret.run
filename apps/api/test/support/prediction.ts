/** A made prediction model, made runs and table reads for the prediction tests. */
import type { GoalRace } from "@leveret/contract/Plan";
import type { PredictionModel } from "@leveret/models/Prediction";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { putPlan } from "../../src/userStore/plan.ts";
import type {
  RecordRunInput,
  SqlRow,
  StoredPlan,
  StoredRunMetricsUpdate,
  UserStoreError,
  UserStoreMigrationError,
  UserStoreSql,
} from "../../src/userStore/schema.ts";
import { migrateStore, recordRun } from "../../src/userStore/store.ts";
import { addDays } from "../../src/time/localDate.ts";
import { clockAt } from "./plan.ts";
import { runInput } from "./runs.ts";

/** Made numbers. They test the arithmetic and say nothing about a runner. */
export const MADE_MODEL: PredictionModel = {
  version: "made-v1",
  calibration: {
    tenKmShareOfCp: 1,
    publishedErrorShare: { toHalfMarathon: 0.02, aboveHalfMarathon: 0.04 },
  },
};

/** The first day of the made season. */
const SEASON_START = "2026-06-01";

export const seasonDay = (index: number): string => addDays(SEASON_START, index);

/** A made run on day `index` whose critical power and speed change a little with the day. */
export const seasonRun = (
  index: number,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput => {
  const cp = 270 + (index % 7);
  return runInput(`run-${index}`, `${seasonDay(index)}T07:00:00Z`, {
    averagePowerW: 240,
    averageSpeedMps: 3 + (index % 5) / 100,
    bestPowers: Arr.map([120, 300, 600, 900], (durationSec) => ({
      durationSec,
      watts: cp + 15_000 / durationSec,
    })),
    bestEfforts: [
      {
        distanceM: 3000,
        runId: `run-${index}`,
        elapsedSeconds: 800 - (index % 4),
        date: SEASON_START,
        avgPower: 270,
        avgHr: 160,
      },
    ],
    powerW: [240, 240],
    ...overrides,
  });
};

/** A made 10 km race on day `index`. */
export const seasonRace = (
  index: number,
  durationSec: number,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput =>
  seasonRun(index, {
    durationSec,
    distanceM: 10_000,
    averagePowerW: 275,
    averageSpeedMps: 10_000 / durationSec,
    ...overrides,
  });

export const recordAll = (
  sql: UserStoreSql,
  inputs: ReadonlyArray<RecordRunInput>,
): Effect.Effect<void> =>
  Effect.orDie(Effect.forEach(inputs, (input) => recordRun(sql, input), { discard: true }));

interface PredictionTables {
  readonly predictions: ReadonlyArray<SqlRow>;
  readonly races: ReadonlyArray<SqlRow>;
}

/** Each stored row of the two tables with all its columns. */
export const predictionTables = (sql: UserStoreSql): Effect.Effect<PredictionTables> =>
  Effect.orDie(
    Effect.all({
      predictions: sql.exec(
        "SELECT * FROM predictions ORDER BY date, started_at, run_id, distance_m",
      ),
      races: sql.exec("SELECT * FROM race_predictions ORDER BY run_id"),
    }),
  );

/** The moment of the reads. */
export const NOW = Date.parse("2026-08-20T12:00:00Z");

/** A made goal race after the season. */
export const GOAL: GoalRace = {
  name: "Goal",
  date: "2026-10-18",
  distanceKm: 15,
  targetMinSec: 4500,
  targetMaxSec: 4700,
};

/** Stores a plan with only a goal race. */
export const setGoal = (
  sql: UserStoreSql,
  goalRace: GoalRace | null,
): Effect.Effect<StoredPlan, UserStoreError | UserStoreMigrationError> =>
  putPlan(sql, { goalRace, blockWeeks: [], adaptations: [] }, NOW).pipe(
    Effect.catchTag("@leveret/api/PlanWriteError", Effect.die),
  );

/** Runs an effect with the clock at `moment`. */
export const at =
  (moment: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, Clock.Clock, clockAt(Date.parse(moment)));

/** The metrics of a run as a trim or a restore writes them. */
export const updateOf = (input: RecordRunInput): StoredRunMetricsUpdate => ({
  durationSec: input.durationSec,
  distanceM: input.distanceM,
  averagePowerW: input.averagePowerW,
  maxPowerW: input.maxPowerW,
  averageHeartRateBpm: input.averageHeartRateBpm,
  maxHeartRateBpm: input.maxHeartRateBpm,
  averageSpeedMps: input.averageSpeedMps,
  averageCadenceSpm: input.averageCadenceSpm,
  elevationGainM: input.elevationGainM,
  signature64: input.signature64,
  bestPowers: input.bestPowers,
  bestEfforts: input.bestEfforts ?? [],
  decouplingPct: null,
  efficiencyWPerBpm: null,
  powerW: input.powerW,
  trimStartSec: null,
  trimEndSec: null,
  originalDurationSec: input.durationSec,
});

const NamedRow = Schema.Struct({ name: Schema.String });

const namesOf = (sql: UserStoreSql, query: string) =>
  Effect.gen(function* () {
    const rows = yield* Schema.decodeUnknownEffect(Schema.Array(NamedRow))(yield* sql.exec(query));
    return Arr.map(rows, (row) => row.name);
  });

/** Copies each row of a current store to an empty store of version 10. */
export const copyToVersion10 = (
  from: UserStoreSql,
  to: UserStoreSql,
): Effect.Effect<void, UserStoreError | UserStoreMigrationError | Schema.SchemaError> =>
  Effect.gen(function* () {
    yield* migrateStore(to, 10);
    yield* to.exec("PRAGMA foreign_keys = OFF");
    const tables = yield* namesOf(
      to,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'store_meta'",
    );
    for (const table of tables) {
      const columns = yield* namesOf(to, `SELECT name FROM pragma_table_info('${table}')`);
      const list = Arr.join(columns, ", ");
      const marks = Arr.join(
        Arr.map(columns, () => "?"),
        ", ",
      );
      for (const row of yield* from.exec(`SELECT ${list} FROM ${table} ORDER BY rowid`)) {
        yield* to.exec(
          `INSERT INTO ${table} (${list}) VALUES (${marks})`,
          Arr.map(columns, (column) => row[column] ?? null),
        );
      }
    }
  });

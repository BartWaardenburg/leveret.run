/** A made prediction model, made runs and table reads for the prediction tests. */
import type { PredictionModel } from "@leveret/models/Prediction";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type { RecordRunInput, SqlRow, UserStoreSql } from "../../src/userStore/schema.ts";
import { recordRun } from "../../src/userStore/store.ts";
import { addDays } from "../../src/time/localDate.ts";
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
      predictions: sql.exec("SELECT * FROM predictions ORDER BY id"),
      races: sql.exec("SELECT * FROM race_predictions ORDER BY run_id"),
    }),
  );

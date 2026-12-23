/** Made runs of a pod and of a watch, each with an own critical power. */
import type { RunPowerSource } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type {
  RecordRunInput,
  StoredFitnessReport,
  UserStoreSql,
} from "../../src/userStore/schema.ts";
import { getFitnessReport } from "../../src/userStore/store.ts";
import { seasonDay } from "./prediction.ts";
import { runInput } from "./runs.ts";

/** A power curve whose fit is `cpWatts`. */
export const curveOf = (cpWatts: number): RecordRunInput["bestPowers"] =>
  Arr.map([120, 300, 600, 900], (durationSec) => ({
    durationSec,
    watts: cpWatts + 15_000 / durationSec,
  }));

/** A made half-hour run on day `index` with a power curve of `cpWatts`, at 80 % of it. */
export const sourceRun = (
  index: number,
  powerSource: RunPowerSource,
  cpWatts: number,
  overrides: Partial<RecordRunInput> = {},
): RecordRunInput =>
  runInput(`run-${index}`, `${seasonDay(index)}T07:00:00Z`, {
    powerSource,
    averagePowerW: cpWatts * 0.8,
    bestPowers: curveOf(cpWatts),
    powerW: Arr.makeBy(1800, () => cpWatts * 0.8),
    ...overrides,
  });

/** An easy half-hour run whose curve holds no hard effort, so its fit is close to its average. */
export const easySourceRun = (
  index: number,
  powerSource: RunPowerSource,
  watts: number,
): RecordRunInput =>
  sourceRun(index, powerSource, watts + 1.6, {
    averagePowerW: watts,
    powerW: Arr.makeBy(1800, () => watts),
    bestPowers: Arr.map([120, 300, 600, 900], (durationSec) => ({
      durationSec,
      watts: watts + 1.6 + 1500 / durationSec,
    })),
  });

/** The active source and its latest critical power. */
export const latestOf = (
  sql: UserStoreSql,
): Effect.Effect<
  Pick<StoredFitnessReport, "latestCpWatts" | "powerSource">,
  Effect.Error<ReturnType<typeof getFitnessReport<never>>>
> =>
  Effect.map(getFitnessReport(sql), ({ latestCpWatts, powerSource }) => ({
    latestCpWatts,
    powerSource,
  }));

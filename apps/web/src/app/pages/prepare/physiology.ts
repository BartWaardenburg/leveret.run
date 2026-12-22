import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { AsyncResult } from "effect/reactivity";
import { type EffectiveCp, effectiveCp } from "../../criticalPower.ts";
import { shownRuns, shownSettings, shownValue } from "../../leveret.ts";
import { finite } from "../../format.ts";
import { mainPrediction, speedPerWatt } from "../../prediction.ts";

/** The CP inputs of the workout builder and of the workouts ribbon. */
export interface RunnerPhysiology {
  /** The runs of the runner, or `null` while they load. */
  readonly runs: ReadonlyArray<RunSummary> | null;
  /** The critical power that the pages use, or `null` without one. */
  readonly cp: EffectiveCp | null;
  /** The W' of the fitness report in joules, or `null` without one. */
  readonly fittedWPrimeJ: number | null;
  /** The metres per second for each watt, or `null` without a prediction. */
  readonly speedPerWatt: number | null;
}

/**
 * The CP, the W' and the speed of the runner. The CP follows the shared
 * effective CP rule. The W' comes from the fitness report, and the speed from
 * the race prediction.
 */
export const runnerPhysiology = (
  runs: AsyncResult.AsyncResult<{ readonly runs: ReadonlyArray<RunSummary> }, unknown>,
  fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>,
  prediction: AsyncResult.AsyncResult<PredictionDocument, unknown>,
  settings: AsyncResult.AsyncResult<{ readonly settings: UserSettings }, unknown>,
): RunnerPhysiology => {
  const report = shownValue(fitness);
  return {
    runs: shownRuns(runs),
    cp: effectiveCp(shownSettings(settings), report === null ? null : finite(report.latestCpWatts)),
    fittedWPrimeJ: report === null ? null : finite(report.latestWPrimeJoules),
    speedPerWatt: speedPerWatt(mainPrediction(shownValue(prediction))),
  };
};

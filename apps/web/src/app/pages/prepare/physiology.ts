import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { AsyncResult } from "effect/reactivity";
import { type EffectiveCp, effectiveCp } from "../../criticalPower.ts";
import { finite } from "../../format.ts";
import { criticalPowerFit } from "../../runStats.ts";

/** The CP inputs of the workout builder and of the workouts ribbon. */
export interface RunnerPhysiology {
  /** The runs of the runner, or `null` while they load. */
  readonly runs: ReadonlyArray<RunSummary> | null;
  /** The critical power that the pages use, or `null` without one. */
  readonly cp: EffectiveCp | null;
  /** The W' of the critical power fit in joules, or `null` without a usable fit. */
  readonly fittedWPrimeJ: number | null;
}

/** The value of a query that has loaded, or `null`. */
const loaded = <A>(result: AsyncResult.AsyncResult<A, unknown>): A | null =>
  AsyncResult.isSuccess(result) ? result.value : null;

/**
 * The CP and the W' of the runner from the loaded runs, fitness report and
 * settings. The CP follows the shared effective CP rule. The W' comes from
 * the critical power fit of the runs, only when the fitness report has a
 * fitted CP.
 */
export const runnerPhysiology = (
  runs: AsyncResult.AsyncResult<{ readonly runs: ReadonlyArray<RunSummary> }, unknown>,
  fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>,
  settings: AsyncResult.AsyncResult<{ readonly settings: UserSettings }, unknown>,
): RunnerPhysiology => {
  const runList = loaded(runs)?.runs ?? null;
  const report = loaded(fitness);
  const fittedCp = report === null ? null : finite(report.latestCpWatts);
  const fit = runList === null || fittedCp === null ? null : criticalPowerFit(runList);
  return {
    runs: runList,
    cp: effectiveCp(loaded(settings)?.settings ?? null, fittedCp),
    fittedWPrimeJ:
      fit !== null && Number.isFinite(fit.wPrimeKj) && fit.wPrimeKj > 0
        ? Math.round(fit.wPrimeKj * 1000)
        : null,
  };
};

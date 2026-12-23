/**
 * The start of a runner without a critical power: the efforts that the fit
 * has and misses, the planned CP test, and the CP that the runner types.
 */
import type { RunSummary } from "@leveret/contract/Runs";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import { MAX_MANUAL_CP_WATTS, MIN_MANUAL_CP_WATTS } from "@leveret/contract/Settings";
import {
  CRITICAL_POWER_MAX_DURATION_SECONDS,
  CRITICAL_POWER_MAX_STANDARD_ERROR_PCT,
  CRITICAL_POWER_MIN_DURATION_SECONDS,
  type CriticalPowerResult,
  isInCriticalPowerWindow,
} from "@leveret/models/CriticalPower";
import { parseIsoDateToEpochDay } from "@leveret/models/IsoDate";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { runDay } from "./days.ts";
import { numberText } from "./format.ts";
import { addDays } from "./plan.ts";
import { AppRoute } from "./routes.ts";
import { type BestEffort, bestEfforts, criticalPowerResult, newestDay } from "./runStats.ts";

/** The catalogue template of the CP test. */
const CP_TEST_ID = "cp-test";

/** The page that plans the CP test: its sheet opens with the test. */
export const CP_TEST_HREF: string = AppRoute.Plan.href({ search: { workout: CP_TEST_ID } });

/** The days after today on which a planned CP test counts. */
const TEST_AHEAD_DAYS = 365;

/** The read of the scheduled runs that can hold the CP test, or none without today. */
export const testDaysArgs = (
  userId: string,
  today: string | null,
): { readonly userId: string; readonly from: string; readonly to: string } | undefined =>
  today === null ? undefined : { userId, from: today, to: addDays(today, TEST_AHEAD_DAYS) };

/**
 * The first CP test in a list of scheduled runs that is still to come, or
 * `null`. The family `test` also holds other tests, so the template decides.
 */
export const plannedTest = (runs: ReadonlyArray<ScheduledRun>): ScheduledRun | null =>
  Option.getOrNull(
    Arr.findFirst(
      runs,
      ({ status, source }) =>
        status === "planned" && source.type === "template" && source.templateId === CP_TEST_ID,
    ),
  );

/** The runs in the window of the fit, which ends on the day of the newest run. */
const runsInWindow = (runs: ReadonlyArray<RunSummary>): ReadonlyArray<RunSummary> => {
  const last = parseIsoDateToEpochDay(newestDay(runs) ?? "");
  return Arr.filter(runs, (run) => {
    const day = parseIsoDateToEpochDay(runDay(run) ?? "");
    return last !== null && day !== null && isInCriticalPowerWindow(day, last);
  });
};

/** Why the model gives no CP for efforts at each duration, or `null`. */
const refusalText = (result: CriticalPowerResult | null): string | null => {
  if (result === null || result.status === "fitted") {
    return null;
  }
  switch (result.reason) {
    case "non-physical-fit":
      return "Power too even";
    case "standard-error-too-high":
      return result.standardErrorPct === null
        ? "Fit error too high"
        : `Fit error ${numberText(result.standardErrorPct, 1)}%, limit ${CRITICAL_POWER_MAX_STANDARD_ERROR_PCT}%`;
    case "too-few-efforts":
    case "degenerate-durations":
    case "invalid-date":
      return null;
  }
};

/** The efforts for the first fitted CP. */
interface CpEfforts {
  /** The best at each standard duration that the fit uses. A missing one has no power and no run. */
  readonly efforts: ReadonlyArray<BestEffort>;
  /** Why the efforts give no CP while none is missing, or `null`. */
  readonly refusal: string | null;
}

/** The efforts of the runs on one power scale at 3, 5 and 12 minutes, and why they give no CP. */
export const cpEfforts = (runs: ReadonlyArray<RunSummary>): CpEfforts => {
  const efforts = Arr.filter(
    bestEfforts(runsInWindow(runs)),
    ({ seconds }) =>
      seconds >= CRITICAL_POWER_MIN_DURATION_SECONDS &&
      seconds <= CRITICAL_POWER_MAX_DURATION_SECONDS,
  );
  return {
    efforts,
    refusal: Arr.some(efforts, ({ watts }) => watts === null)
      ? null
      : refusalText(criticalPowerResult(runs)),
  };
};

/** The typed CP, or `null` for a text that is not a whole number of watts in the range of the server. */
export const startWatts = (text: string): number | null => {
  const digits = Str.trim(text);
  const watts = /^\d+$/u.test(digits) ? Number(digits) : Number.NaN;
  return watts >= MIN_MANUAL_CP_WATTS && watts <= MAX_MANUAL_CP_WATTS ? watts : null;
};

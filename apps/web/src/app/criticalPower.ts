/**
 * The critical power that the zones, the workout builder and the race plan
 * use. One rule picks it, so every page shows the same CP.
 */
import type { PowerSource } from "@leveret/contract/Recording";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { finite } from "./format.ts";
import { type PowerDisplay, powerDisplayOf } from "./units.ts";

/** Where the CP comes from: the manual CP of the settings, or the fit of the runs. */
export type CpSource = "manual" | "fitted";

/** The CP of the runner in watts, with its source. */
export interface EffectiveCp {
  readonly watts: number;
  readonly source: CpSource;
}

/**
 * The CP of the runner: the manual CP in manual mode, else the fitted CP.
 * Without settings, or in manual mode without a manual CP, the fitted CP
 * counts. The result is `null` when there is no CP at all.
 */
export const effectiveCp = (
  settings: Pick<UserSettings, "cpMode" | "manualCpWatts"> | null,
  fittedCp: number | null,
): EffectiveCp | null => {
  if (settings !== null && settings.cpMode === "manual" && settings.manualCpWatts !== null) {
    return { watts: settings.manualCpWatts, source: "manual" };
  }
  return fittedCp === null ? null : { watts: fittedCp, source: "fitted" };
};

/**
 * The display of the powers of a done run. The server gives each run the CP in
 * use on its day, on the scale of its power source.
 */
export const runPowerDisplay = (
  { cpWatts }: Pick<RunSummary, "cpWatts">,
  settings: Pick<UserSettings, "powerDisplay"> | null,
): PowerDisplay => powerDisplayOf(settings, cpWatts ?? null);

/** The smallest change of the fitted CP against the manual CP that the Fitness page offers, in watts. */
export const CP_CHANGE_MIN_W = 3;

/** A fitted CP that differs from the manual CP: both values and the change. */
export interface CpChange {
  readonly fittedWatts: number;
  readonly currentWatts: number;
  readonly deltaWatts: number;
}

/** Tells if two critical powers can share a scale. A source that is not known fits each source. */
const isOneScale = (one: PowerSource | undefined, other: PowerSource | undefined): boolean =>
  one === undefined || other === undefined || one === other;

/**
 * The fitted CP that the runner can accept as the new manual CP: in manual
 * mode with a manual CP, when the rounded fit differs by `CP_CHANGE_MIN_W`
 * or more. `null` in auto mode, where the fit already counts, without a fit,
 * or when the two values come from two power sources, which have two scales.
 */
export const cpChange = (
  settings: Pick<UserSettings, "cpMode" | "manualCpWatts" | "manualCpSource"> | null,
  report: Pick<FitnessReportDocument, "latestCpWatts" | "powerSource"> | null,
): CpChange | null => {
  const fittedCp = report === null ? null : finite(report.latestCpWatts);
  if (
    settings?.cpMode !== "manual" ||
    settings.manualCpWatts === null ||
    fittedCp === null ||
    fittedCp <= 0 ||
    !isOneScale(settings.manualCpSource, report?.powerSource)
  ) {
    return null;
  }
  const fittedWatts = Math.round(fittedCp);
  const deltaWatts = fittedWatts - settings.manualCpWatts;
  return Math.abs(deltaWatts) >= CP_CHANGE_MIN_W
    ? { fittedWatts, currentWatts: settings.manualCpWatts, deltaWatts }
    : null;
};

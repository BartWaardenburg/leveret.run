/**
 * The critical power that the zones, the workout builder and the race plan
 * use. One rule picks it, so every page shows the same CP.
 */
import type { UserSettings } from "@leveret/contract/Settings";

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

/** The smallest change of the fitted CP against the manual CP that the Fitness page offers, in watts. */
export const CP_CHANGE_MIN_W = 3;

/** A fitted CP that differs from the manual CP: both values and the change. */
export interface CpChange {
  readonly fittedWatts: number;
  readonly currentWatts: number;
  readonly deltaWatts: number;
}

/**
 * The fitted CP that the runner can accept as the new manual CP: in manual
 * mode with a manual CP, when the rounded fit differs by `CP_CHANGE_MIN_W`
 * or more. `null` in auto mode, where the fit already counts, or without a
 * fit.
 */
export const cpChange = (
  settings: Pick<UserSettings, "cpMode" | "manualCpWatts"> | null,
  fittedCp: number | null,
): CpChange | null => {
  if (
    settings === null ||
    settings.cpMode !== "manual" ||
    settings.manualCpWatts === null ||
    fittedCp === null ||
    !Number.isFinite(fittedCp) ||
    fittedCp <= 0
  ) {
    return null;
  }
  const fittedWatts = Math.round(fittedCp);
  const deltaWatts = fittedWatts - settings.manualCpWatts;
  return Math.abs(deltaWatts) >= CP_CHANGE_MIN_W
    ? { fittedWatts, currentWatts: settings.manualCpWatts, deltaWatts }
    : null;
};

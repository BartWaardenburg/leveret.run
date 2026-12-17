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

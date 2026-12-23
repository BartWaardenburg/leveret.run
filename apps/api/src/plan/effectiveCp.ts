/**
 * The critical power that sets the targets of a runner. The web and the
 * phone apply the same rule, so a workout has one set of targets on each
 * screen and on the watch.
 */
import { type CpMode, MAX_MANUAL_CP_WATTS, MIN_MANUAL_CP_WATTS } from "@leveret/contract/Settings";

/** The settings that choose between the fitted and the manual critical power. */
interface CpSettings {
  readonly cpMode: CpMode;
  readonly manualCpWatts: number | null;
}

/** A stored value outside the range counts as none, because its targets are not usable. */
export const usableCpWatts = (watts: number | null): number | null =>
  watts !== null && watts >= MIN_MANUAL_CP_WATTS && watts <= MAX_MANUAL_CP_WATTS ? watts : null;

/** The manual critical power that sets the targets, or `null` when the fitted one does. */
export const manualCpInUse = (settings: CpSettings): number | null =>
  settings.cpMode === "manual" ? usableCpWatts(settings.manualCpWatts) : null;

/** The manual critical power in manual mode, else the fitted one. `null` when the runner has none. */
export const effectiveCpWatts = (
  settings: CpSettings,
  fittedCpWatts: number | null,
): number | null => manualCpInUse(settings) ?? usableCpWatts(fittedCpWatts);

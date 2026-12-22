/**
 * The critical power that sets the targets of a runner. The web and the
 * phone apply the same rule, so a workout has one set of targets on each
 * screen and on the watch.
 */
import type { CpMode } from "@leveret/contract/Settings";

/** The settings that choose between the fitted and the manual critical power. */
interface CpSettings {
  readonly cpMode: CpMode;
  readonly manualCpWatts: number | null;
}

const positive = (watts: number | null): number | null =>
  watts !== null && watts > 0 ? watts : null;

/** The manual critical power in manual mode, else the fitted one. `null` when the runner has none. */
export const effectiveCpWatts = (
  settings: CpSettings,
  fittedCpWatts: number | null,
): number | null =>
  settings.cpMode === "manual"
    ? (positive(settings.manualCpWatts) ?? positive(fittedCpWatts))
    : positive(fittedCpWatts);

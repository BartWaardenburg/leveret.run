/**
 * The power source of the runs. A foot pod and a watch do not give the same
 * watts for the same run, so one source is active, and the models use its
 * runs (docs/architecture/decisions/0010-models.md).
 */

/** A device that measures running power. */
export type MeasuredPowerSource = "pod" | "watch";

/** The power source of a run. `unknown` for a run whose file does not tell it. */
export type RunPowerSource = MeasuredPowerSource | "unknown";

/** The choice of the runner. `auto` takes the source with the most runs in the window. */
export type PowerSourceMode = "auto" | MeasuredPowerSource;

/**
 * Tells if the power of a run is on the scale of the active source. A run
 * with an unknown source counts, so a runner keeps the runs of an import.
 */
export const isOnActiveScale = (
  source: RunPowerSource,
  active: MeasuredPowerSource | null,
): boolean => source === "unknown" || active === null || source === active;

/** The days of the window whose runs choose the active source, with its last day. */
export const SOURCE_WINDOW_DAYS = 42;

/** The runs in the window that a source needs to become active. */
export const MIN_SOURCE_RUNS = 5;

/**
 * The runs that a source needs above the active source to replace it. A
 * runner who uses two devices in turn has at most one run more of a source in
 * each window, so the active source does not change with each run.
 */
export const MIN_SWITCH_LEAD = 2;

/**
 * The share of critical power that a runner holds on average in a race of a
 * marathon or shorter (`RACE_POWER_TABLE`, with 10 km power at critical power).
 */
const RACE_SHARE = 0.9;

/**
 * Tells if a critical power comes from easy runs only. A runner does not race
 * in most runs. So when half of the runs or more have an average power of at
 * least a race, the critical power is too low for the runner.
 */
export const isFromEasyRuns = (averagePowersW: ReadonlyArray<number>, cpWatts: number): boolean => {
  let near = 0;
  for (const watts of averagePowersW) {
    near += watts >= RACE_SHARE * cpWatts ? 1 : 0;
  }
  return averagePowersW.length > 0 && near * 2 >= averagePowersW.length;
};

/** The critical power that a run load uses, or what it uses without one. */
export type LoadBasis =
  /** The fitted critical power on the scale of the run. */
  | "critical-power"
  /** The critical power of Stryd from the file or the import of the run. */
  | "stryd"
  /** The fitted critical power of the other source: an estimate. */
  | "other-source"
  /** The average power of the run itself, without a critical power. */
  | "average-power"
  /** The duration, for a run without power. */
  | "duration";

/** The values of a run that can give its load, each in watts or `null`. */
export interface LoadCandidates {
  /** The fitted critical power from runs on the scale of this run. */
  readonly ownCpWatts: number | null;
  readonly strydCpWatts: number | null;
  /** The fitted critical power from runs of the other source. */
  readonly otherCpWatts: number | null;
  readonly averagePowerW: number | null;
}

/** The best basis for the load of a run with power, and its watts. */
export const chooseLoadBasis = ({
  averagePowerW,
  otherCpWatts,
  ownCpWatts,
  strydCpWatts,
}: LoadCandidates): { readonly basis: LoadBasis; readonly watts: number } | null => {
  const candidates: ReadonlyArray<readonly [LoadBasis, number | null]> = [
    ["critical-power", ownCpWatts],
    ["stryd", strydCpWatts],
    ["other-source", otherCpWatts],
    ["average-power", averagePowerW],
  ];
  for (const [basis, watts] of candidates) {
    if (watts !== null && watts > 0) {
      return { basis, watts };
    }
  }
  return null;
};

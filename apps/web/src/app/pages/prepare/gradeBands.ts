/** The five grade bands of a route profile. The map line and the elevation strip share them. */
import { routeLensRamps, routeToneColors } from "@leveret/tokens/mapTheme";
import { gradeSteps } from "@leveret/ui/geometry/routeLens";
import * as Arr from "effect/Array";

/** The two columns of a profile. */
export interface ProfileLine {
  readonly distanceM: ReadonlyArray<number>;
  readonly elevationM: ReadonlyArray<number>;
}

/** The colour of each band, from the steepest descent to the steepest climb. */
export const GRADE_COLORS = routeLensRamps.light.grade;

/** The name of each band, in the order of `GRADE_COLORS`. */
export const GRADE_NAMES = ["Under -5%", "-5 to -2%", "-2 to 2%", "2 to 5%", "Over 5%"];

/** The colour of a part that is too short for a grade. */
const NO_GRADE = routeToneColors.light.easy;

/** The band of each sample of a profile, or `null` for a part without a grade. */
const profileSteps = ({ distanceM, elevationM }: ProfileLine): ReadonlyArray<number | null> =>
  gradeSteps(distanceM.slice(0, elevationM.length), elevationM);

/** Tells if a profile has a grade. A route shorter than the window of a grade has none. */
export const hasGradeBands = (profile: ProfileLine): boolean =>
  Arr.some(profileSteps(profile), (step) => step !== null);

/** A row of profile samples in one band. The band goes from sample `from` to sample `to`. */
interface GradeRun {
  readonly color: string;
  readonly from: number;
  readonly to: number;
}

/**
 * The bands of a profile in order. The part between two samples has the band
 * of its first sample, as on the map of a run.
 */
export const gradeRuns = (profile: ProfileLine): ReadonlyArray<GradeRun> => {
  const steps = profileSteps(profile);
  const runs: Array<GradeRun> = [];
  for (const [from, step] of steps.slice(0, -1).entries()) {
    const color = step === null ? NO_GRADE : (GRADE_COLORS[step] ?? NO_GRADE);
    const last = Arr.last(runs);
    if (last._tag === "Some" && last.value.color === color) {
      runs[runs.length - 1] = { ...last.value, to: from + 1 };
    } else {
      runs.push({ color, from, to: from + 1 });
    }
  }
  return runs;
};

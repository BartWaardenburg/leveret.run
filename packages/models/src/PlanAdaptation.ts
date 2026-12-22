/**
 * The effect of a vacation, an illness, a missed week or a B-race on the
 * weeks of a plan (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 * The rules are those of `PlanAdaptationModel.apply` on the iPhone.
 */
import { parseIsoDateToEpochDay } from "./IsoDate.ts";

/** The kinds of a plan adaptation. */
export type AdaptationKind = "vacation" | "illness" | "missed_week" | "b_race";

/** One adaptation of a plan. Both days count. */
export interface Adaptation {
  readonly kind: AdaptationKind;
  readonly startDate: string;
  readonly endDate: string;
  /** The part of the normal load that stays on the days of the adaptation, in percent. */
  readonly capacityPct: number;
}

/** What the adaptations change in one week. */
export interface WeekAdaptation {
  /** The part of the normal load and of the normal long run that stays. */
  readonly factor: number;
  readonly isBRace: boolean;
}

/** The part of the load in the weeks after the last adapted week, nearest week first. */
const RETURN_FACTORS: Readonly<Record<AdaptationKind, ReadonlyArray<number>>> = {
  vacation: [0.85],
  illness: [0.7, 0.9],
  missed_week: [0.85],
  b_race: [0.9],
};

/** The days that an adaptation covers in the week that starts on `weekStart`. */
const overlapDays = (weekStart: number, first: number, last: number): number =>
  Math.max(0, Math.min(last, weekStart + 6) - Math.max(first, weekStart) + 1);

const NOT_ADAPTED: WeekAdaptation = { factor: 1, isBRace: false };

/** The effect of one adaptation on the week that starts on `weekStart`. */
const adaptWeek = (adaptation: Adaptation, weekStart: number): WeekAdaptation => {
  const first = parseIsoDateToEpochDay(adaptation.startDate);
  const last = parseIsoDateToEpochDay(adaptation.endDate);
  if (first === null || last === null || first > last) {
    return NOT_ADAPTED;
  }
  const days = overlapDays(weekStart, first, last);
  if (days > 0) {
    const lost = 1 - Math.min(100, Math.max(0, adaptation.capacityPct)) / 100;
    return {
      factor: 1 - (days / 7) * lost,
      isBRace: adaptation.kind === "b_race" && first >= weekStart,
    };
  }
  const weeksAfter = Math.ceil((weekStart - last) / 7);
  return weeksAfter > 0
    ? { factor: RETURN_FACTORS[adaptation.kind][weeksAfter - 1] ?? 1, isBRace: false }
    : NOT_ADAPTED;
};

/**
 * The effect of all adaptations on the week that starts on `weekStart`, the
 * epoch day of a Monday. The factors of two adaptations on one week multiply.
 */
export const adaptationOfWeek = (
  adaptations: ReadonlyArray<Adaptation>,
  weekStart: number,
): WeekAdaptation => {
  let effect = NOT_ADAPTED;
  for (const adaptation of adaptations) {
    const { factor, isBRace } = adaptWeek(adaptation, weekStart);
    effect = { factor: effect.factor * factor, isBRace: effect.isBRace || isBRace };
  }
  return effect;
};

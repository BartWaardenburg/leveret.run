import type { PlanBlockWeek } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import { addDays } from "../src/app/plan.ts";

const PHASES = ["base", "base", "base", "base", "build", "build", "build", "build"] as const;

/** Twelve weeks of base, build, peak and taper, with a deload in weeks 4 and 8. Week 1 has a load of 300. */
export const blockWeeks = (start: string): ReadonlyArray<PlanBlockWeek> =>
  Arr.makeBy(12, (index) => ({
    weekNumber: index + 1,
    startDate: addDays(start, index * 7),
    phase: PHASES[index] ?? (index === 8 ? "peak" : "taper"),
    loadBudget: 300 + index * 20,
    longRunKm: 16,
    isDeload: index === 3 || index === 7,
    isBRace: false,
  }));

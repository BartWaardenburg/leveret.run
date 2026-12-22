/**
 * A runner who follows a plan and builds it again. The store of the API is
 * played by plain values, so the replay checks the rules alone.
 */
import type { Adaptation } from "@leveret/models/PlanAdaptation";
import { DAYS_PER_WEEK, fitnessAfter } from "@leveret/models/PlanLoad";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { mondayOf } from "../../src/generate/Calendar.ts";
import { distanceKmOf } from "../../src/generate/LongRun.ts";
import type { RecordedRun } from "../../src/generate/Marks.ts";
import {
  buildPlan,
  type BuiltPlan,
  type GeneratedRun,
  type GeneratedWeek,
  type PlanInput,
} from "../../src/generate/Plan.ts";
import type { TemplateRun } from "../../src/generate/Progress.ts";
import { isHardTemplate, isLongSlot } from "./generation.ts";

interface DoneRun extends RecordedRun, TemplateRun {
  readonly slot: string;
  readonly km: number;
}

interface ReplayOptions {
  /** The days of the week on which the plan is built again, 0 for Monday. */
  readonly rebuildOn: ReadonlyArray<number>;
  /** The part of a planned run that the runner does. 0 is no run. */
  readonly shareOf: (run: GeneratedRun) => number;
  /** The adaptations that the runner entered up to a day. */
  readonly adaptationsOn?: (today: number) => ReadonlyArray<Adaptation>;
  /** Changes to the input of a later day, for example another race or older runs. */
  readonly changesOn?: (today: number, input: PlanInput) => Partial<PlanInput>;
}

export interface Rebuild {
  readonly today: number;
  readonly plan: BuiltPlan;
}

const doneRun = (run: GeneratedRun, share: number): DoneRun => ({
  slot: run.slot,
  day: run.day,
  load: run.load * share,
  km: distanceKmOf(run.totals) * share,
  isHard: isHardTemplate(run.templateId),
  isLong: isLongSlot(run),
  templateId: run.templateId,
  values: run.values,
  inTargetShare: null,
});

const sumOf = (runs: ReadonlyArray<DoneRun>): number =>
  Arr.reduce(runs, 0, (total, run) => total + run.load);

/** The input of a later day, from the first input, the done runs and the last plan. */
const laterInput = (
  first: PlanInput,
  today: number,
  done: ReadonlyArray<DoneRun>,
  { course, weeks }: BuiltPlan,
  missed: ReadonlyArray<string>,
): PlanInput => {
  const start = mondayOf(first.today);
  const monday = mondayOf(today);
  const between = (from: number, to: number): ReadonlyArray<DoneRun> =>
    Arr.filter(done, ({ day }) => day >= from && day < to);
  const mondays = Arr.makeBy(
    (monday - start) / DAYS_PER_WEEK + 1,
    (index) => start + index * DAYS_PER_WEEK,
  );
  const ended = mondays.slice(0, -1);
  const ends = [...first.weekEndFitness];
  for (const week of ended) {
    const loads = Arr.makeBy(DAYS_PER_WEEK, (day) => sumOf(between(week + day, week + day + 1)));
    ends.push(fitnessAfter(ends.at(-1) ?? 0, loads));
  }
  const weekLoads = [
    ...Arr.makeBy(4, () => first.meanWeeklyLoad ?? 0),
    ...Arr.map(ended, (week) => sumOf(between(week, week + DAYS_PER_WEEK))),
  ].slice(-4);
  const doneSlots = Arr.map(done, (run) => run.slot);
  return {
    ...first,
    today,
    weekEndFitness: ends.slice(-4),
    meanWeeklyLoad: Arr.reduce(weekLoads, 0, (total, load) => total + load) / 4,
    past: [
      ...first.past,
      ...Arr.map(mondays, (week) => {
        const runs = between(week, week + DAYS_PER_WEEK);
        return {
          start: week,
          load: sumOf(runs),
          longestKm: Math.max(0, ...Arr.map(runs, (run) => run.km)),
        };
      }),
    ],
    recentRuns: between(monday - 28, monday).length + (monday - start < 28 ? first.recentRuns : 0),
    trainedDays: [...first.trainedDays, ...Arr.map(done, (run) => run.day)],
    recorded: between(monday - DAYS_PER_WEEK, today),
    kept: Arr.map(between(monday, today), ({ day, isHard, isLong, slot }) => ({
      day,
      load: 0,
      isHard,
      isLong,
      isSkipped: false,
      isOver: true,
      slot,
    })),
    history: done,
    usedSlots: [...doneSlots, ...missed],
    open: Arr.filter(
      Arr.flatMap(weeks, (week) => week.runs),
      ({ day }) => day >= today,
    ),
    course,
  };
};

/** Builds a plan, lets the runner do each run on its day, and builds it again on the chosen days. */
export const replay = (
  first: PlanInput,
  { adaptationsOn = () => [], changesOn = () => ({}), rebuildOn, shareOf }: ReplayOptions,
): Arr.NonEmptyReadonlyArray<Rebuild> => {
  let plan = Effect.runSync(buildPlan(first));
  const rebuilds: Arr.NonEmptyArray<Rebuild> = [{ today: first.today, plan }];
  const done: Array<DoneRun> = [];
  const missed: Array<string> = [];
  for (const today of Arr.range(first.today, first.raceDay)) {
    if (today > first.today && Arr.contains(rebuildOn, (today - mondayOf(today)) % DAYS_PER_WEEK)) {
      const input = laterInput(first, today, done, plan, missed);
      plan = Effect.runSync(
        buildPlan({ ...input, adaptations: adaptationsOn(today), ...changesOn(today, input) }),
      );
      rebuilds.push({ today, plan });
    }
    for (const run of Arr.flatMap(plan.weeks, (week) => week.runs)) {
      if (run.day === today) {
        const share = shareOf(run);
        if (share === 0) {
          missed.push(run.slot);
        } else {
          done.push(doneRun(run, share));
        }
      }
    }
  }
  return rebuilds;
};

/** What a runner sees of a week: its phase, its load, its long run and each run from a day on. */
export const shapeOf = (
  { isDeload, loadBudget, longRunKm, phase, runs, weekNumber }: GeneratedWeek,
  from: number,
): unknown => ({
  weekNumber,
  phase,
  isDeload,
  loadBudget,
  longRunKm,
  runs: Arr.map(
    Arr.filter(runs, ({ day }) => day >= from),
    ({ day, slot, templateId, values }) => ({ day, slot, templateId, values }),
  ),
});

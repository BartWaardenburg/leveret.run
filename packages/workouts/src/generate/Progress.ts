/**
 * The templates that a generation picks from, and how their parameters rise
 * and fall (docs/architecture/decisions/0011-workouts-catalogue-and-generation.md).
 */
import type { PlanPhase } from "@leveret/contract/Plan";
import type { TemplateParam } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import { TEMPLATES } from "../catalogue/index.ts";

/** The values of a template. An absent value takes the default. */
export type TemplateValues = Readonly<Record<string, number>>;

/** A catalogue template with its values. */
export interface TemplateChoice {
  readonly templateId: string;
  readonly values: TemplateValues;
}

/** An earlier run of a template. */
export interface TemplateRun extends TemplateChoice {
  /** The epoch day of the run. */
  readonly day: number;
  /** The part of the work steps inside their target, from 0 to 1. `null` when it is not known. */
  readonly inTargetShare: number | null;
}

/** The parameters that rise, the first one first. */
const PROGRESS_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  easy: ["minutes"],
  recovery: ["minutes"],
  long: ["km"],
  tempo: ["minutes"],
  "steady-reps": ["count"],
  "reps-threshold": ["count", "workMinutes"],
  "reps-vo2": ["count"],
};

/** The hard templates of each phase. The race week has none. */
const PHASE_TEMPLATES: Readonly<Record<PlanPhase, ReadonlyArray<string>>> = {
  base: ["tempo", "steady-reps"],
  build: ["reps-threshold", "steady-reps"],
  peak: ["reps-vo2", "reps-threshold"],
  taper: ["reps-threshold"],
  race: [],
};

/** The days after which an earlier run of a template no longer sets its values. */
const MEMORY_DAYS = 28;

/** Tells if an earlier run of a template still sets the values of a run on `day`. */
export const isRemembered = (lastDay: number, day: number): boolean => lastDay >= day - MEMORY_DAYS;

/** The in-target shares that raise and lower the next run of a template. */
const RAISE_FROM_SHARE = 0.9;
const LOWER_BELOW_SHARE = 0.7;

const progressParams = (templateId: string): ReadonlyArray<TemplateParam> => {
  const params = Option.match(
    Arr.findFirst(TEMPLATES, (template) => template.id === templateId),
    { onNone: () => [], onSome: (template) => template.params },
  );
  return Arr.flatMap(PROGRESS_KEYS[templateId] ?? [], (key) =>
    Arr.filter(params, (param) => param.key === key),
  );
};

const valueOf = (values: TemplateValues, param: TemplateParam): number =>
  values[param.key] ?? param.default;

/** The default of each parameter that rises. */
export const defaultValues = (templateId: string): TemplateValues =>
  Rec.fromEntries(
    Arr.map(progressParams(templateId), (param) => [param.key, param.default] as const),
  );

/** One step up. The first parameter below its maximum rises. */
export const raised = ({ templateId, values }: TemplateChoice): TemplateValues =>
  Option.match(
    Arr.findFirst(progressParams(templateId), (param) => valueOf(values, param) < param.max),
    {
      onNone: () => values,
      onSome: (param) => ({ ...values, [param.key]: valueOf(values, param) + param.step }),
    },
  );

/**
 * One step down, or `null` at the lowest values. The last parameter above its
 * default falls first, so the steps down take back the steps up.
 */
export const lowered = ({ templateId, values }: TemplateChoice): TemplateValues | null => {
  const params = progressParams(templateId);
  const param = Option.orElse(
    Arr.findLast(params, (candidate) => valueOf(values, candidate) > candidate.default),
    () => Arr.findFirst(params, (candidate) => valueOf(values, candidate) > candidate.min),
  );
  return Option.match(param, {
    onNone: () => null,
    onSome: (found) => ({ ...values, [found.key]: valueOf(values, found) - found.step }),
  });
};

/** The values of the parameters that rise. Each value is inside the limits of the catalogue. */
const progressValues = (choice: TemplateChoice): TemplateValues =>
  Rec.fromEntries(
    Arr.map(
      progressParams(choice.templateId),
      (param) => [param.key, valueOf(choice.values, param)] as const,
    ),
  );

/** The last run of a template before `day`, or none. */
const lastRunOf = (
  history: ReadonlyArray<TemplateRun>,
  templateId: string,
  day: number,
): TemplateRun | null => {
  let last: TemplateRun | null = null;
  for (const run of history) {
    if (run.templateId === templateId && run.day < day && run.day >= (last?.day ?? run.day)) {
      last = run;
    }
  }
  return last;
};

/**
 * The values of the next run of a template: one step up after a run inside
 * its targets, one step down after a run outside them, and else the same.
 */
export const nextValues = (
  history: ReadonlyArray<TemplateRun>,
  templateId: string,
  day: number,
): TemplateValues => {
  const last = lastRunOf(history, templateId, day);
  if (last === null || !isRemembered(last.day, day)) {
    return defaultValues(templateId);
  }
  const values = progressValues(last);
  const share = last.inTargetShare;
  if (share !== null && share >= RAISE_FROM_SHARE) {
    return raised({ templateId, values });
  }
  return share !== null && share < LOWER_BELOW_SHARE
    ? (lowered({ templateId, values }) ?? values)
    : values;
};

/** The values of a template inside one plan. */
export interface TemplateSteps {
  /** The values of the last normal week. A deload and a taper week start from them. */
  readonly last: TemplateValues;
  /** The values of the next normal week. */
  readonly next: TemplateValues;
}

const stepsOfRun = ({ inTargetShare, ...run }: TemplateRun): TemplateSteps => {
  const { templateId } = run;
  const values = progressValues(run);
  if (inTargetShare !== null && inTargetShare < LOWER_BELOW_SHARE) {
    const lower = lowered({ templateId, values }) ?? values;
    return { last: lower, next: lower };
  }
  // Without a result, the plan goes on as if the run went as planned.
  return inTargetShare === null || inTargetShare >= RAISE_FROM_SHARE
    ? { last: values, next: raised({ templateId, values }) }
    : { last: values, next: values };
};

/** The steps after the runs of a plan that the runner did, oldest first. */
export const stepsAfter = (runs: ReadonlyArray<TemplateRun>): Map<string, TemplateSteps> =>
  new Map(Arr.map(runs, (run) => [run.templateId, stepsOfRun(run)]));

/** Half of the repeats, 2 at least, for a taper. */
export const halved = (values: TemplateValues): TemplateValues => ({
  ...values,
  count: Math.max(2, Math.floor((values["count"] ?? 2) / 2)),
});

/**
 * The hard templates of a phase, the one of the longest ago first. A template
 * without an earlier run comes before the others.
 */
export const hardTemplates = (
  phase: PlanPhase,
  lastDays: ReadonlyMap<string, number>,
): ReadonlyArray<string> => {
  const dayOf = (id: string): number => lastDays.get(id) ?? Number.NEGATIVE_INFINITY;
  const [first, second] = PHASE_TEMPLATES[phase];
  return first !== undefined && second !== undefined && dayOf(second) < dayOf(first)
    ? [second, first]
    : PHASE_TEMPLATES[phase];
};

/** The last day of each template in a history. */
export const lastDaysOf = (history: ReadonlyArray<TemplateRun>): ReadonlyMap<string, number> => {
  const days = new Map<string, number>();
  for (const run of history) {
    days.set(run.templateId, Math.max(run.day, days.get(run.templateId) ?? run.day));
  }
  return days;
};

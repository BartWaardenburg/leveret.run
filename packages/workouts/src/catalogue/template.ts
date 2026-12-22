/**
 * The form of a catalogue template, and the steps that the templates share.
 */
import type { WorkoutElement, WorkoutFamily, WorkoutStep } from "@leveret/contract/Workout";
import type { TemplateParam, TemplatePurpose } from "@leveret/contract/Workouts";
import * as Rec from "effect/Record";

/** A workout structure with numeric parameters. */
export interface WorkoutTemplate {
  readonly id: string;
  readonly name: string;
  readonly family: WorkoutFamily;
  readonly purpose: TemplatePurpose;
  readonly params: ReadonlyArray<TemplateParam>;
  /** Builds the elements. Each value is inside its limits and on its step. An absent value takes the default. */
  readonly build: (values: Readonly<Record<string, number>>) => ReadonlyArray<WorkoutElement>;
}

/** The parameters of a template by key, in the order that a screen shows them. */
type ParamTable<K extends string> = Readonly<Record<K, Omit<TemplateParam, "key">>>;

/** Makes a template whose `build` gets one number for each key of `params`. */
export const defineTemplate = <K extends string>(definition: {
  readonly id: string;
  readonly name: string;
  readonly family: WorkoutFamily;
  readonly purpose: TemplatePurpose;
  readonly params: ParamTable<K>;
  readonly build: (values: Readonly<Record<K, number>>) => ReadonlyArray<WorkoutElement>;
}): WorkoutTemplate => ({
  id: definition.id,
  name: definition.name,
  family: definition.family,
  purpose: definition.purpose,
  params: Rec.collect(definition.params, (key, param) => ({ key, ...param })),
  build: (values) =>
    definition.build(Rec.map(definition.params, (param, key) => values[key] ?? param.default)),
});

/** A percent-of-CP target. */
export const pctCp = (lowPct: number, highPct: number): WorkoutStep["target"] => ({
  type: "percentCp",
  lowPct,
  highPct,
});

/** A step without a target. */
export const NO_TARGET: WorkoutStep["target"] = { type: "none" };

/** A step that ends on time. */
export const timed = (
  kind: WorkoutStep["kind"],
  name: string,
  seconds: number,
  target: WorkoutStep["target"],
): WorkoutStep => ({ type: "step", kind, name, end: { type: "seconds", seconds }, target });

/** A step that ends on distance. */
export const measured = (
  kind: WorkoutStep["kind"],
  name: string,
  meters: number,
  target: WorkoutStep["target"],
): WorkoutStep => ({ type: "step", kind, name, end: { type: "meters", meters }, target });

/** The warm-up of the hard templates: 15 minutes. */
export const WARM_UP = timed("warm-up", "Warm-up", 900, pctCp(70, 80));

/** The cool-down of the hard templates: 10 minutes. */
export const COOL_DOWN = timed("cool-down", "Cool-down", 600, pctCp(65, 75));

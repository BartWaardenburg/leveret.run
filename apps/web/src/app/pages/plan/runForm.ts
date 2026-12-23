/**
 * The form that plans a run: the day, the workout with the values of its
 * template, and the route. A write holds only what the runner changed, on top
 * of the scheduled run that the form opened with.
 */
import {
  ScheduledRun,
  type ScheduledRunOperation,
  type WorkoutSource,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout, TemplateParam } from "@leveret/contract/Workouts";
import { TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  changeRun,
  planRun,
  replacedRun,
  replacesUnseen,
  SeenRun,
  seenOn,
  swapPartner,
} from "../../scheduled.ts";
import { templateWorkout } from "../prepare/workoutEdit.ts";
import { type DayRange, isDayIn } from "./scheduleFields.ts";

/** The fields of the form. */
const RunFields = Schema.Struct({
  date: Schema.String,
  /** `saved:` or `template:` and the identifier of the workout. */
  workout: Schema.String,
  /** The text of each value of the template, by its key. */
  values: Schema.Record(Schema.String, Schema.String),
  /** The identifier of the route, or an empty text for no route. */
  routeId: Schema.String,
});

type RunFields = typeof RunFields.Type;

/** The open form. */
export const RunForm = Schema.Struct({
  /** The number of this visit to the form. */
  visit: Schema.Int,
  id: Schema.String,
  /** The scheduled run as the form opened it, or `null` for a new run. Each write has its revision. */
  run: Schema.NullOr(ScheduledRun),
  /** The run that a new run replaces, as the runner saw it with the choice of the day. */
  replaces: Schema.NullOr(SeenRun),
  /** The fields as the form opened. */
  opened: RunFields,
  fields: RunFields,
});

export type RunForm = typeof RunForm.Type;

const SAVED = "saved:";
const TEMPLATE = "template:";

/** The option of a saved workout. */
export const savedOption = (id: string): string => `${SAVED}${id}`;

/** The option of a template. */
export const templateOption = (id: string): string => `${TEMPLATE}${id}`;

/** The parameters of the template of an option. A saved workout has none. */
export const paramsOf = (workout: string): ReadonlyArray<TemplateParam> =>
  Option.match(
    Arr.findFirst(TEMPLATES, ({ id }) => templateOption(id) === workout),
    { onNone: () => [], onSome: (template) => template.params },
  );

/** The texts of the values of an option, with the default for an absent value. */
const valueTexts = (
  workout: string,
  values: Readonly<Record<string, number>>,
): RunFields["values"] =>
  Rec.fromEntries(
    Arr.map(paramsOf(workout), (param) => [param.key, String(values[param.key] ?? param.default)]),
  );

const openForm = (
  visit: number,
  id: string,
  run: ScheduledRun | null,
  fields: RunFields,
): RunForm => ({ visit, id, run, replaces: null, opened: fields, fields });

/** What a new run starts with. */
interface NewRunFields {
  /** The day, or an empty text when no day is free and the runner chooses one. */
  readonly date: string;
  /** The identifier of the route, or an empty text for no route. */
  readonly routeId: string;
  /** The template, or `null` for the easy run. A template that does not exist gives the easy run. */
  readonly templateId: string | null;
}

/** The option of the template of a new run. */
const newWorkout = (templateId: string | null): string =>
  templateOption(
    templateId !== null && Arr.some(TEMPLATES, ({ id }) => id === templateId) ? templateId : "easy",
  );

/** The form of a new run on a day of the shown runs. */
export const newForm = (
  visit: number,
  id: string,
  { date, routeId, templateId }: NewRunFields,
  runs: ReadonlyArray<ScheduledRun>,
): RunForm => {
  const workout = newWorkout(templateId);
  return withSeenDay(
    openForm(visit, id, null, { date, workout, values: valueTexts(workout, {}), routeId }),
    runs,
  );
};

/** Tells if the form opened without a free day and the runner did not choose a day yet. */
export const lacksFreeDay = ({ opened, fields }: RunForm): boolean =>
  opened.date === "" && fields.date === "";

/** The form after the runner saw the runs of its day. */
export const withSeenDay = (form: RunForm, runs: ReadonlyArray<ScheduledRun>): RunForm => ({
  ...form,
  replaces: form.run === null ? seenOn(runs, form.fields.date) : null,
});

/** Tells if the form replaces a run that is new or changed since the runner chose the day. */
export const replacesNewer = (
  { run, replaces, fields }: RunForm,
  runs: ReadonlyArray<ScheduledRun>,
): boolean => run === null && replacesUnseen(runs, fields.date, replaces);

/** The form of a scheduled run. */
export const formOf = (visit: number, run: ScheduledRun): RunForm => {
  const workout =
    run.source.type === "saved"
      ? savedOption(run.source.workoutId)
      : templateOption(run.source.templateId);
  return openForm(visit, run.id, run, {
    date: run.date,
    workout,
    values: valueTexts(workout, run.source.type === "saved" ? {} : run.source.values),
    routeId: run.routeId ?? "",
  });
};

/** The form after a change of some fields. */
export const withFields = (form: RunForm, change: Partial<RunFields>): RunForm => ({
  ...form,
  fields: { ...form.fields, ...change },
});

/** The form after the choice of a workout, with the default values of its template. */
export const withWorkout = (form: RunForm, workout: string): RunForm =>
  withFields(form, { workout, values: valueTexts(workout, {}) });

/** The values of a template as numbers, or `null` when a text is not a number. */
const numbersOf = (values: RunFields["values"]): Readonly<Record<string, number>> | null => {
  const entries = Arr.map(Rec.toEntries(values), ([key, text]): readonly [string, number] => [
    key,
    Str.trim(text) === "" ? Number.NaN : Number(text),
  ]);
  return Arr.every(entries, ([, value]) => Number.isFinite(value))
    ? Rec.fromEntries(entries)
    : null;
};

/** The source of the chosen workout, or `null` while a value is not valid. */
const sourceOf = ({ workout, values }: RunFields): WorkoutSource | null => {
  if (Str.startsWith(SAVED)(workout)) {
    return { type: "saved", workoutId: Str.slice(SAVED.length)(workout) };
  }
  const numbers = numbersOf(values);
  const templateId = Str.slice(TEMPLATE.length)(workout);
  return numbers === null || templateWorkout(templateId, numbers) === null
    ? null
    : { type: "template", templateId, values: numbers };
};

/** Tells if the runner chose another workout or another value. */
const hasNewWorkout = ({ opened, fields }: RunForm): boolean =>
  fields.workout !== opened.workout ||
  Arr.some(Rec.toEntries(fields.values), ([key, text]) => opened.values[key] !== text);

/** Tells if the form differs from the form that opened. */
export const isChanged = (form: RunForm): boolean =>
  hasNewWorkout(form) ||
  form.fields.date !== form.opened.date ||
  form.fields.routeId !== form.opened.routeId;

/** The form on a newer version of its run, with the fields that the runner changed. */
export const onNewerRun = (form: RunForm, newer: ScheduledRun): RunForm => {
  const { opened, fields } = form;
  return withFields(formOf(form.visit, newer), {
    ...(fields.date === opened.date ? {} : { date: fields.date }),
    ...(hasNewWorkout(form) ? { workout: fields.workout, values: fields.values } : {}),
    ...(fields.routeId === opened.routeId ? {} : { routeId: fields.routeId }),
  });
};

/** The workout that the form shows, or `null` while a value is not valid. */
export const chosenWorkout = (
  form: RunForm,
  saved: ReadonlyArray<SavedWorkout>,
): Workout | null => {
  if (form.run !== null && !hasNewWorkout(form)) {
    return form.run.workout;
  }
  const source = sourceOf(form.fields);
  if (source === null) {
    return null;
  }
  return source.type === "template"
    ? templateWorkout(source.templateId, source.values)
    : Option.getOrNull(
        Option.map(
          Arr.findFirst(saved, ({ id }) => id === source.workoutId),
          ({ workout }) => workout,
        ),
      );
};

/** The writes that store the form, or `null` when the form cannot be stored. */
export const operationsOf = (
  form: RunForm,
  runs: ReadonlyArray<ScheduledRun>,
  range: DayRange,
): ReadonlyArray<ScheduledRunOperation> | null => {
  const { fields, run } = form;
  const source = sourceOf(fields);
  if (source === null || !isDayIn(fields.date, range)) {
    return null;
  }
  const routeId = fields.routeId === "" ? null : fields.routeId;
  if (run === null) {
    return [planRun(runs, { id: form.id, date: fields.date, source, routeId })];
  }
  if (!isChanged(form)) {
    return null;
  }
  const partner = swapPartner(runs, run, fields.date);
  return [
    changeRun(run, {
      date: fields.date,
      ...(hasNewWorkout(form) ? { source } : {}),
      ...(fields.routeId === form.opened.routeId ? {} : { routeId }),
    }),
    ...(partner === null ? [] : [changeRun(partner, { date: run.date })]),
  ];
};

/** The text of the button that stores the form. */
export const storeText = (form: RunForm, runs: ReadonlyArray<ScheduledRun>): string => {
  const { fields, run } = form;
  if (run === null) {
    return replacedRun(runs, fields.date) === null ? "Add to week" : "Replace";
  }
  if (fields.date !== run.date) {
    return swapPartner(runs, run, fields.date) === null ? "Move" : "Swap";
  }
  return hasNewWorkout(form) ? "Replace" : "Save";
};

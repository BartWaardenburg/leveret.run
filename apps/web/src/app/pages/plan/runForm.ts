/**
 * The form that plans a run: the day, the workout with the values of its
 * template, and the route. A write holds only what the runner changed, on top
 * of the scheduled run of the last read.
 */
import type {
  ScheduledRun,
  ScheduledRunOperation,
  WorkoutSource,
} from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout, TemplateParam } from "@leveret/contract/Workouts";
import { TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { addRun, changeRun, moveRun, swapPartner } from "../../scheduled.ts";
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
  /** The number of this visit to the form. An answer for another number changes nothing. */
  visit: Schema.Int,
  id: Schema.String,
  isNew: Schema.Boolean,
  /** The fields as the form opened. */
  opened: RunFields,
  fields: RunFields,
  sending: Schema.Boolean,
  failure: Schema.NullOr(Schema.String),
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

const openForm = (visit: number, id: string, isNew: boolean, fields: RunFields): RunForm => ({
  visit,
  id,
  isNew,
  opened: fields,
  fields,
  sending: false,
  failure: null,
});

/** The template of a new run: the easy run. */
const NEW_WORKOUT = templateOption("easy");

/** The form of a new run on a day. */
export const newForm = (visit: number, id: string, date: string): RunForm =>
  openForm(visit, id, true, {
    date,
    workout: NEW_WORKOUT,
    values: valueTexts(NEW_WORKOUT, {}),
    routeId: "",
  });

/** The form of a scheduled run. */
export const formOf = (visit: number, run: ScheduledRun): RunForm => {
  const workout =
    run.source.type === "saved"
      ? savedOption(run.source.workoutId)
      : templateOption(run.source.templateId);
  return openForm(visit, run.id, false, {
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
  failure: null,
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

/** The workout that the form shows, or `null` while a value is not valid. */
export const chosenWorkout = (
  form: RunForm,
  saved: ReadonlyArray<SavedWorkout>,
  run: ScheduledRun | null,
): Workout | null => {
  if (run !== null && !hasNewWorkout(form)) {
    return run.workout;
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
  const { fields } = form;
  const source = sourceOf(fields);
  if (source === null || !isDayIn(fields.date, range)) {
    return null;
  }
  const routeId = fields.routeId === "" ? null : fields.routeId;
  if (form.isNew) {
    return [addRun(form.id, fields.date, source, routeId)];
  }
  const run = Option.getOrNull(Arr.findFirst(runs, ({ id }) => id === form.id));
  if (run === null || !isChanged(form)) {
    return null;
  }
  const date = fields.date === form.opened.date ? run.date : fields.date;
  const [, ...partner] = moveRun(runs, run, date);
  return [
    changeRun(run, {
      date,
      ...(hasNewWorkout(form) ? { source } : {}),
      ...(fields.routeId === form.opened.routeId ? {} : { routeId }),
    }),
    ...partner,
  ];
};

/** The text of the button that stores the form. */
export const storeText = (form: RunForm, runs: ReadonlyArray<ScheduledRun>): string => {
  if (form.isNew) {
    return "Add to week";
  }
  if (form.fields.date !== form.opened.date) {
    const run = Arr.findFirst(runs, ({ id }) => id === form.id);
    return Option.isSome(run) && swapPartner(runs, run.value, form.fields.date) !== null
      ? "Swap"
      : "Move";
  }
  return hasNewWorkout(form) ? "Replace" : "Save";
};

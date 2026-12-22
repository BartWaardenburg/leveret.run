/** The sheet that plans a run on a day: the fields of `runForm.ts` and the actions of the run. */
import type { SavedRoute } from "@leveret/contract/Routes";
import type { ScheduledRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout, TemplateParam } from "@leveret/contract/Workouts";
import { TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { UiSchema, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { miniStrip } from "../../miniStrip.ts";
import {
  chosenWorkout,
  isChanged,
  operationsOf,
  paramsOf,
  type RunForm,
  savedOption,
  storeText,
  templateOption,
} from "./runForm.ts";
import { cancelButton, dateField, type DayRange, routeField, sheet } from "./scheduleFields.ts";

/** What the runner does in the sheet. */
export const SheetMessage = UiSchema.TaggedEnum({
  ChoseDate: { date: Schema.String },
  ChoseWorkout: { workout: Schema.String },
  TypedValue: { key: Schema.String, text: Schema.String },
  ChoseRoute: { routeId: Schema.String },
  Stored: {},
  Skipped: {},
  Restored: {},
  Removed: {},
  Closed: {},
});

export type SheetMessage = typeof SheetMessage.Type;

/** What the sheet reads. */
interface SheetContext {
  readonly runs: ReadonlyArray<ScheduledRun>;
  readonly saved: ReadonlyArray<SavedWorkout>;
  readonly routes: ReadonlyArray<SavedRoute>;
  readonly range: DayRange;
  /** `true` while no write is possible. */
  readonly blocked: boolean;
}

/** The unit of a parameter, as its label shows it. */
const PARAM_UNITS: Readonly<Record<TemplateParam["unit"], string>> = {
  count: "",
  min: " (min)",
  s: " (s)",
  km: " (km)",
  m: " (m)",
  pctCp: " (% CP)",
};

/** The workouts: the saved ones and the templates. A deleted workout of the run stays in the list. */
const workoutField = <M>(
  h: Html.H<M>,
  form: RunForm,
  context: SheetContext,
  run: ScheduledRun | null,
  chose: (workout: string) => M,
) => {
  const option = (value: string, name: string) =>
    h.option
      .key(value)
      .attr("value", value)
      .selected(value === form.fields.workout)
      .children(name);
  const saved = Arr.map(context.saved, ({ id, workout }) => option(savedOption(id), workout.name));
  const templates = Arr.map(TEMPLATES, ({ id, name }) => option(templateOption(id), name));
  const isListed =
    run === null ||
    run.source.type === "template" ||
    Arr.some(context.saved, ({ id }) => savedOption(id) === form.opened.workout);
  return h.label.class("rr-field").children(
    "Workout",
    h.select
      .class("rr-select")
      .attrs({ name: "workout", "aria-label": "Workout" })
      .on("change", ({ value }) => chose(value))
      .children(
        isListed ? null : option(form.opened.workout, run.workout.name),
        saved.length === 0 ? null : h.optgroup.key("saved").attr("label", "Saved").children(saved),
        h.optgroup.key("templates").attr("label", "Templates").children(templates),
      ),
  );
};

const paramField = <M>(
  h: Html.H<M>,
  param: TemplateParam,
  text: string,
  typed: (text: string) => M,
) =>
  h.label
    .key(param.key)
    .class("rr-field")
    .children(
      `${param.label}${PARAM_UNITS[param.unit]}`,
      h.input
        .class("rr-input")
        .attrs({
          type: "number",
          inputmode: "decimal",
          name: param.key,
          min: String(param.min),
          max: String(param.max),
          step: String(param.step),
        })
        .value(text)
        .on("input", ({ value }) => typed(value)),
    );

/** The actions that change a planned run at once. An edited form stores or closes first. */
const runActions = <M>(
  h: Html.H<M>,
  run: ScheduledRun,
  form: RunForm,
  off: boolean,
  send: (message: SheetMessage) => M,
) => {
  const action = (text: string, message: SheetMessage, disabled: boolean) =>
    h.button
      .key(text)
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet", "rr-button-sm")
      .disabled(disabled)
      .on("click", send(message))
      .children(text);
  return h.div
    .class("rr-cal-edit")
    .children(
      run.status === "skipped"
        ? action("Restore", SheetMessage.Restored(), off || isChanged(form))
        : action("Skip", SheetMessage.Skipped(), off || isChanged(form)),
      action("Remove", SheetMessage.Removed(), off),
    );
};

/** The sheet of the open form, or a closed sheet without one. */
export const runSheet = <M>(
  h: Html.H<M>,
  form: RunForm | null,
  run: ScheduledRun | null,
  context: SheetContext,
  send: (message: SheetMessage) => M,
): View.Content<M> => {
  if (form === null) {
    return sheet(h, null, send(SheetMessage.Closed()));
  }
  const { fields } = form;
  const off = form.sending || context.blocked;
  const workout = chosenWorkout(form, context.saved, run);
  return sheet(
    h,
    {
      title: form.isNew ? "Plan a run" : (run?.workout.name ?? "Plan a run"),
      body: h.div.class("rr-dialog-fields").children(
        dateField(h, fields.date, context.range, (date) => send(SheetMessage.ChoseDate({ date }))),
        h.div.class("rr-cal-choice").children(
          workoutField(h, form, context, run, (choice) =>
            send(SheetMessage.ChoseWorkout({ workout: choice })),
          ),
          h.div
            .class("rr-cal-params")
            .children(
              Arr.map(paramsOf(fields.workout), (param) =>
                paramField(h, param, fields.values[param.key] ?? "", (text) =>
                  send(SheetMessage.TypedValue({ key: param.key, text })),
                ),
              ),
            ),
          workout === null ? null : miniStrip(h, workout),
        ),
        routeField(h, context.routes, fields.routeId, (routeId) =>
          send(SheetMessage.ChoseRoute({ routeId })),
        ),
        run === null ? null : runActions(h, run, form, off, send),
      ),
      failure: form.failure,
      actions: [
        cancelButton(h, send(SheetMessage.Closed())),
        h.button
          .attr("type", "button")
          .class("rr-button")
          .disabled(off || operationsOf(form, context.runs, context.range) === null)
          .on("click", send(SheetMessage.Stored()))
          .children(storeText(form, context.runs)),
      ],
    },
    send(SheetMessage.Closed()),
  );
};

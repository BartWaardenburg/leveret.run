/** The sheet that plans a run on a day: the fields of `runForm.ts` and the actions of the run. */
import type { SavedRoute } from "@leveret/contract/Routes";
import type { ScheduledRun, ScheduledRunOperation } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout, TemplateParam } from "@leveret/contract/Workouts";
import type { Workout } from "@leveret/contract/Workout";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { UiSchema, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { clockText, signedClock } from "../../format.ts";
import { miniStrip } from "../../miniStrip.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { routeFit } from "../../routeFit.ts";
import { type ScheduleWrite } from "../../scheduled.ts";
import { distanceNumber, type PowerDisplay } from "../../units.ts";
import type { ValueText } from "../../view.ts";
import { writeFailure } from "../../write.ts";
import { plannedName } from "../../plannedName.ts";
import {
  chosenWorkout,
  isChanged,
  lacksFreeDay,
  operationsOf,
  paramsOf,
  type RunForm,
  savedOption,
  storeText,
  templateOption,
} from "./runForm.ts";
import { keptChange, type NewerWeek, runVersions } from "./runVersions.ts";
import { cancelButton, dateField, type DayRange, routeField, sheet } from "./scheduleFields.ts";
import { FREE_DAY_WEEKS } from "./week.ts";

const DATE_NOTE_ID = "run-date-note";

/** What the runner does in the sheet. */
export const SheetMessage = UiSchema.TaggedEnum({
  ChoseDate: { date: Schema.String },
  ChoseWorkout: { workout: Schema.String },
  TypedValue: { key: Schema.String, text: Schema.String },
  ChoseRoute: { routeId: Schema.String },
  Stored: {},
  Skipped: {},
  Restored: {},
  /** Lets the next generation of the plan change the run again. */
  Unlocked: {},
  Removed: {},
  /** Leaves the newer run of another device as it is. */
  TookNewer: {},
  /** Puts the change of the runner on the newer run. */
  KeptMine: {},
  Closed: {},
});

export type SheetMessage = typeof SheetMessage.Type;

/** What the sheet reads. */
interface SheetContext {
  readonly runs: ReadonlyArray<ScheduledRun>;
  readonly saved: ReadonlyArray<SavedWorkout>;
  readonly routes: ReadonlyArray<SavedRoute>;
  readonly range: DayRange;
  readonly write: ScheduleWrite;
  /** `true` while the last read of the week failed, so no new write is possible. */
  readonly old: boolean;
  /** The runs that a refused write meets, or `null` while they load. */
  readonly newer: NewerWeek | null;
  /** How the runner reads the powers of a workout. */
  readonly display: PowerDisplay;
  readonly unit: DistanceUnit;
  /** The average speed of the runner in metres per second, or `null` without one. */
  readonly speedMps: number | null;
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
  chose: (workout: string) => M,
) => {
  const { run } = form;
  const option = (value: string, name: string) =>
    h.option
      .key(value)
      .attr("value", value)
      .selected(value === form.fields.workout)
      .children(name);
  const saved = Arr.map(context.saved, ({ id, workout }) =>
    option(savedOption(id), plannedName(workout, context.saved, context.unit)),
  );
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
        isListed
          ? null
          : option(form.opened.workout, plannedName(run.workout, context.saved, context.unit)),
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
      run.locked === true
        ? action("Unlock", SheetMessage.Unlocked(), off || isChanged(form))
        : null,
      action("Remove", SheetMessage.Removed(), off),
    );
};

/** Tells if the form can go to the API. A retry has the revisions of its first write, so an old week allows it. */
const canStore = (form: RunForm, { write, old, runs, range }: SheetContext): boolean =>
  write._tag === "Failed" || (!old && operationsOf(form, runs, range) !== null);

/** Tells if the change of the runner can still go over the newer run, or if that is not known yet. */
const isKeepable = (kept: ReturnType<typeof keptChange> | null): boolean =>
  kept === null || kept.operations !== null;

/** The button that stores the change of the runner over the newer run. */
const mineButton = <M>(h: Html.H<M>, disabled: boolean, message: M) =>
  h.button
    .key("mine")
    .attr("type", "button")
    .class("rr-button")
    .disabled(disabled)
    .on("click", message)
    .children("Use my change");

/** The choice between the change of the runner and the newer run of another device. */
const versionsSheet = <M>(
  h: Html.H<M>,
  form: RunForm,
  operations: ReadonlyArray<ScheduledRunOperation>,
  { saved, routes, old, newer, display, unit }: SheetContext,
  send: (message: SheetMessage) => M,
): View.Content<M> => {
  const kept = newer === null ? null : keptChange(form, operations, newer, form.id);
  const canKeep = isKeepable(kept);
  return sheet(
    h,
    {
      title: form.run === null ? "Plan a run" : plannedName(form.run.workout, saved, unit),
      isSending: false,
      body: [
        old ? OfflineBanner(h, { key: "week", props: { loss: "old" } }) : null,
        runVersions(h, {
          kept,
          opened: form.run,
          runs: newer?.runs ?? [],
          names: { saved, routes, display, unit },
        }),
      ],
      failure: null,
      actions: [
        h.button
          .key("newer")
          .attr("type", "button")
          .class("rr-button", canKeep && "rr-button-quiet")
          .on("click", send(SheetMessage.TookNewer()))
          .children("Use newer run"),
        ...(canKeep ? [mineButton(h, old || kept === null, send(SheetMessage.KeptMine()))] : []),
      ],
    },
    send(SheetMessage.Closed()),
  );
};

/** A difference of a distance with its sign, or a plain zero. */
const signedDistance = (metres: number, unit: DistanceUnit): string => {
  const size = distanceNumber(Math.abs(metres), unit, 1);
  return size === distanceNumber(0, unit, 1) ? size : `${metres < 0 ? "\u2212" : "+"}${size}`;
};

/** A value of the comparison with its mark of an estimate, or an empty cell without a value. */
const fitCell = (
  value: number | null | undefined,
  text: (value: number) => string,
  estimated: boolean,
): string | ValueText =>
  value === null || value === undefined ? "" : { text: text(value), estimated };

/** The estimated distance and time of the workout beside those of the chosen route. */
const fitTable = <M>(
  h: Html.H<M>,
  workout: Workout,
  { routes, unit, speedMps }: SheetContext,
  routeId: string,
) => {
  const route = Arr.filter(routes, ({ id }) => id === routeId)[0] ?? null;
  const fit = routeFit(workout, route, speedMps);
  const { workout: planned, estimated, route: whole, difference } = fit;
  const length = (metres: number): string => distanceNumber(metres, unit, 1);
  const rows = [
    {
      name: "Workout",
      cells: [
        fitCell(planned.metres, length, estimated.metres),
        fitCell(planned.seconds, clockText, estimated.seconds),
      ],
    },
    {
      name: "Route",
      cells: [fitCell(whole?.metres, length, false), fitCell(whole?.seconds, clockText, true)],
    },
    {
      name: "Difference",
      cells: [
        fitCell(difference?.metres, (metres) => signedDistance(metres, unit), estimated.metres),
        // The time of a route is always an estimate, and so is a difference with it.
        fitCell(difference?.seconds, signedClock, true),
      ],
    },
  ];
  return compareTable(h, {
    label: "Workout and route",
    columns: ["Run", `Distance ${unit}`, "Time"],
    strong: [0, 1],
    rows: Arr.map(
      Arr.filter(rows, ({ cells }) => Arr.some(cells, (cell) => cell !== "")),
      (row) => ({ key: row.name, ...row }),
    ),
  });
};

/** The sheet of the open form, or a closed sheet without one. */
export const runSheet = <M>(
  h: Html.H<M>,
  form: RunForm | null,
  context: SheetContext,
  send: (message: SheetMessage) => M,
): View.Content<M> => {
  if (form === null) {
    return sheet(h, null, send(SheetMessage.Closed()));
  }
  const { fields, run } = form;
  const { write } = context;
  if (write._tag === "Conflicted") {
    return versionsSheet(h, form, write.submission.operations, context, send);
  }
  const isRetry = write._tag === "Failed";
  const isSending = write._tag === "Sending";
  const workout = chosenWorkout(form, context.saved);
  return sheet(
    h,
    {
      title: run === null ? "Plan a run" : plannedName(run.workout, context.saved, context.unit),
      isSending,
      body: [
        context.old ? OfflineBanner(h, { key: "week", props: { loss: "old" } }) : null,
        dateField(
          h,
          fields.date,
          context.range,
          (date) => send(SheetMessage.ChoseDate({ date })),
          lacksFreeDay(form) ? DATE_NOTE_ID : null,
        ),
        lacksFreeDay(form)
          ? h.p
              .key("no-free-day")
              .attr("id", DATE_NOTE_ID)
              .class("rr-alert")
              .children(`No free day in ${FREE_DAY_WEEKS} weeks`)
          : null,
        h.div.class("rr-cal-choice").children(
          workoutField(h, form, context, (choice) =>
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
        workout === null ? null : fitTable(h, workout, context, fields.routeId),
        run === null ? null : runActions(h, run, form, isRetry || context.old, send),
      ],
      failure: writeFailure(write),
      actions: [
        cancelButton(h, send(SheetMessage.Closed())),
        h.button
          .attr("type", "button")
          .class("rr-button")
          .disabled(isSending || !canStore(form, context))
          .on("click", send(SheetMessage.Stored()))
          .children(isRetry ? "Retry" : storeText(form, context.runs)),
      ],
    },
    send(SheetMessage.Closed()),
  );
};

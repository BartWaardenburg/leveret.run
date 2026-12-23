/**
 * The choice after another device changed a planned run first: the change of
 * the runner on top of the newer run, beside that newer run.
 */
import type { SavedRoute } from "@leveret/contract/Routes";
import type { ScheduledRun, ScheduledRunOperation } from "@leveret/contract/ScheduledRuns";
import type { Workout } from "@leveret/contract/Workout";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { rowDayText, MISSING } from "../../format.ts";
import { dateMillis } from "../../plan.ts";
import { changeRun, runWith } from "../../scheduled.ts";
import type { PowerDisplay } from "../../units.ts";
import { structureLine } from "../../workoutCatalogue.ts";
import { plannedName } from "../../plannedName.ts";
import {
  formOf,
  isChanged,
  onNewerRun,
  operationsOf,
  type RunForm,
  withSeenDay,
} from "./runForm.ts";
import { templateWorkout } from "../prepare/workoutEdit.ts";
import type { DayRange } from "./scheduleFields.ts";

/** A change that the runner made with a button of the sheet. */
type RunIntent = "Stored" | "Skipped" | "Restored" | "Unlocked" | "Removed";

/** The writes of a button of the sheet, or `null` when it has nothing to write. */
export const intentOperations = (
  form: RunForm,
  intent: RunIntent,
  runs: ReadonlyArray<ScheduledRun>,
  range: DayRange,
): ReadonlyArray<ScheduledRunOperation> | null => {
  if (intent === "Stored") {
    return operationsOf(form, runs, range);
  }
  const { run } = form;
  if (run === null) {
    return null;
  }
  switch (intent) {
    case "Skipped":
      return [changeRun(run, { status: "skipped" })];
    case "Unlocked":
      return [changeRun(run, { locked: false })];
    case "Restored":
      return [changeRun(run, { status: "planned" })];
    case "Removed":
      return [{ type: "delete", id: run.id, baseRevision: run.revision }];
  }
};

/** The button that made the writes of a form. The quiet buttons are off while the form has a change. */
const intentOf = (form: RunForm, operations: ReadonlyArray<ScheduledRunOperation>): RunIntent => {
  const own = Option.getOrNull(Arr.findFirst(operations, ({ id }) => id === form.id));
  if (own?.type === "delete") {
    return "Removed";
  }
  if (form.run === null || own?.type !== "put" || isChanged(form)) {
    return "Stored";
  }
  if (own.run.locked === false) {
    return "Unlocked";
  }
  return own.run.status === "skipped" ? "Skipped" : "Restored";
};

/** What the choice reads: the runs of all days to which another device can move a run. */
export interface NewerWeek {
  readonly runs: ReadonlyArray<ScheduledRun>;
  readonly range: DayRange;
}

/** The change of the runner on top of the newer run. */
interface KeptChange {
  readonly form: RunForm;
  /** `null` when the newer run holds the change, or when it leaves no place for the change. */
  readonly operations: ReadonlyArray<ScheduledRunOperation> | null;
}

/** The form on the newer version of its run. A new run keeps each field, because the runner chose them all. */
const nextForm = (form: RunForm, intent: RunIntent, newer: ScheduledRun): RunForm => {
  const opened = formOf(form.visit, newer);
  if (intent !== "Stored") {
    return opened;
  }
  return form.run === null ? { ...opened, fields: form.fields } : onNewerRun(form, newer);
};

/**
 * Puts the refused writes of a form on the newer runs. A run that the week
 * does not hold gets `newId`, because the server closes the identifier of a
 * deleted run. That includes a new run whose first write lost its answer. When
 * the week holds such a run, its change goes on top of it.
 */
export const keptChange = (
  form: RunForm,
  refused: ReadonlyArray<ScheduledRunOperation>,
  { runs, range }: NewerWeek,
  newId: string,
): KeptChange => {
  const intent = intentOf(form, refused);
  const newer = runWith(runs, form.id);
  if (newer === null) {
    const again = withSeenDay({ ...form, id: newId, run: null }, runs);
    return {
      form: again,
      operations: intent === "Stored" ? operationsOf(again, runs, range) : null,
    };
  }
  const next = nextForm(form, intent, newer);
  const isDone = newer.status === "done" && intent !== "Removed";
  return { form: next, operations: isDone ? null : intentOperations(next, intent, runs, range) };
};

/** The names that the choice needs. */
interface VersionNames {
  readonly saved: ReadonlyArray<SavedWorkout>;
  readonly routes: ReadonlyArray<SavedRoute>;
  readonly display: PowerDisplay;
  readonly unit: DistanceUnit;
}

/** A version of a run: a text for each field. */
interface VersionTexts {
  readonly day: string;
  readonly workout: string;
  readonly route: string;
  readonly status: string;
  readonly lock: string;
}

/** The fields of a version in the order of the table. */
const FIELDS: ReadonlyArray<readonly [keyof VersionTexts, string]> = [
  ["day", "Day"],
  ["workout", "Workout"],
  ["route", "Route"],
  ["status", "Status"],
  ["lock", "Lock"],
];

const STATUS_NAMES: Readonly<Record<ScheduledRun["status"], string>> = {
  planned: "Planned",
  skipped: "Skipped",
  done: "Done",
};

const dayText = (date: string): string => rowDayText(dateMillis(date) ?? 0);

const routeText = (routes: ReadonlyArray<SavedRoute>, id: string | undefined): string =>
  id === undefined
    ? "No route"
    : Option.match(
        Arr.findFirst(routes, (route) => route.id === id),
        { onNone: () => "Deleted route", onSome: ({ name }) => name },
      );

const lockText = (locked: boolean | undefined): string => (locked === true ? "Locked" : "Unlocked");

/** The workout of a source, or `null` for one that is gone. */
const workoutOf = (
  source: ScheduledRun["source"],
  saved: ReadonlyArray<SavedWorkout>,
): Workout | null =>
  source.type === "template"
    ? templateWorkout(source.templateId, source.values)
    : Option.getOrNull(
        Option.map(
          Arr.findFirst(saved, ({ id }) => id === source.workoutId),
          ({ workout }) => workout,
        ),
      );

/** The texts of two workouts: their names, or their steps when both have one name. */
const workoutTexts = (
  mine: Workout | null,
  theirs: Workout | null,
  { display, saved, unit }: Pick<VersionNames, "display" | "saved" | "unit">,
): readonly [string, string] => {
  const isSameName = mine !== null && theirs !== null && mine.name === theirs.name;
  const text = (workout: Workout | null): string =>
    workout === null
      ? MISSING
      : isSameName
        ? structureLine(workout, display, unit)
        : plannedName(workout, saved, unit);
  const ownName = (workout: Workout | null): string =>
    workout === null ? MISSING : plannedName(workout, saved, unit);
  return Equal.equals(mine, theirs) ? [ownName(mine), ownName(mine)] : [text(mine), text(theirs)];
};

/** The texts of a stored run. A run that is gone has only its status. */
const storedTexts = (
  run: ScheduledRun | null,
  { routes, saved, unit }: VersionNames,
): VersionTexts =>
  run === null
    ? { day: MISSING, workout: MISSING, route: MISSING, status: "Removed", lock: MISSING }
    : {
        day: dayText(run.date),
        workout: plannedName(run.workout, saved, unit),
        route: routeText(routes, run.routeId),
        status: STATUS_NAMES[run.status],
        lock: lockText(run.locked),
      };

/** The texts of a run after a write, and of the newer run beside it. */
const versionTexts = (
  operation: ScheduledRunOperation,
  newer: ScheduledRun | null,
  names: VersionNames,
): readonly [VersionTexts, VersionTexts] => {
  const theirs = storedTexts(newer, names);
  if (operation.type !== "put") {
    return [{ ...theirs, status: "Removed" }, theirs];
  }
  const { run } = operation;
  const mine =
    newer !== null && Equal.equals(run.source, newer.source)
      ? newer.workout
      : workoutOf(run.source, names.saved);
  const [workout, newerWorkout] = workoutTexts(mine, newer?.workout ?? null, names);
  return [
    {
      day: dayText(run.date),
      workout,
      route: routeText(names.routes, run.routeId),
      status: STATUS_NAMES[run.status],
      // The change of a run locks it, so only the end of a lock is a choice.
      lock: run.locked === undefined ? theirs.lock : lockText(run.locked),
    },
    { ...theirs, workout: newerWorkout },
  ];
};

/** The rows of the table: what differs between the two versions, and what the other device changed. */
const versionRows = (
  { form, operations }: KeptChange,
  opened: ScheduledRun | null,
  runs: ReadonlyArray<ScheduledRun>,
  names: VersionNames,
) => {
  const before = opened === null ? null : storedTexts(opened, names);
  if (operations === null) {
    const theirs = storedTexts(form.run, names);
    return Arr.flatMap(FIELDS, ([field, name]) =>
      before === null || before[field] === theirs[field] || theirs[field] === MISSING
        ? []
        : [{ key: field, name, cells: [before[field], theirs[field]] }],
    );
  }
  const [own, ...others] = operations;
  if (own === undefined) {
    return [];
  }
  const [mine, theirs] = versionTexts(own, runWith(runs, own.id), names);
  return [
    ...Arr.flatMap(FIELDS, ([field, name]) =>
      mine[field] === theirs[field] && (before === null || before[field] === theirs[field])
        ? []
        : [{ key: field, name, cells: [mine[field], theirs[field]] }],
    ),
    // The other run of a swap changes its day only.
    ...Arr.flatMap(others, (operation) => {
      const partner = runWith(runs, operation.id);
      return operation.type !== "put" || partner === null
        ? []
        : [
            {
              key: operation.id,
              name: `${plannedName(partner.workout, names.saved, names.unit)} day`,
              cells: [dayText(operation.run.date), dayText(partner.date)],
            },
          ];
    }),
  ];
};

/** The choice, which takes the focus from the button of the refused write. */
export const VERSIONS_REF = Html.ref("PlannedRunVersions", "section");

/** The two versions of a planned run, a column each. */
export const runVersions = <M>(
  h: Html.H<M>,
  view: {
    /** `null` while the newer runs load. */
    readonly kept: KeptChange | null;
    /** The run as the runner opened it, or `null` for a new run. */
    readonly opened: ScheduledRun | null;
    readonly runs: ReadonlyArray<ScheduledRun>;
    readonly names: VersionNames;
  },
): View.Content<M> =>
  h.section
    .key("versions")
    .ref(VERSIONS_REF)
    .class("rr-cal-versions")
    .attrs({ "aria-label": "Changed elsewhere", tabindex: "-1" })
    .children(
      h.p.children("Changed elsewhere"),
      compareTable(h, {
        label: "Run versions",
        columns: ["Field", "Yours", "Newer"],
        strong: [0, 1],
        text: [0, 1],
        rows: view.kept === null ? [] : versionRows(view.kept, view.opened, view.runs, view.names),
      }),
    );

import { PlanBlockWeek } from "@leveret/contract/Plan";
import type { RouteListDocument } from "@leveret/contract/Routes";
import type { FitnessReportDocument, RunListDocument } from "@leveret/contract/Runs";
import {
  ScheduledRun,
  type ScheduledRunListDocument,
  type ScheduledRunOperation,
} from "@leveret/contract/ScheduledRuns";
import type { UserSettings } from "@leveret/contract/Settings";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Router, Subscription, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { rangeText } from "../../dateText.ts";
import { focusWhenLost } from "../../focus.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetSettings,
  isOld,
  ListRoutes,
  ListRuns,
  isNotLoaded,
  ListScheduledRuns,
  ListWorkouts,
  shownRuns,
  shownValue,
  userQueryArgs,
  shownSettings,
} from "../../leveret.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { addDays } from "../../plan.ts";
import { speedOf } from "../../routeFit.ts";
import { AppRoute } from "../../routes.ts";
import { runLoads } from "../../runStats.ts";
import {
  changeRun,
  isStored,
  runWith,
  ScheduleAnswer,
  ScheduleWrite,
  sendSubmission,
  targetDisplay,
  type Submission,
  todayOf,
  WriteSchedule,
} from "../../scheduled.ts";
import { afterAnswer, keptWrite, MakeId } from "../../write.ts";
import { type PowerDisplay, powerDisplayOf, unitOf } from "../../units.ts";
import { effectiveCp } from "../../criticalPower.ts";
import { cardHeading, oldBanner, unreadableNotice } from "../../view.ts";
import { savedWorkoutsOf } from "../../plannedName.ts";
import {
  formOf,
  isChanged,
  newForm,
  replacesNewer,
  RunForm,
  withFields,
  withSeenDay,
  withWorkout,
} from "./runForm.ts";
import { runSheet, SheetMessage } from "./runSheet.ts";
import { intentOperations, keptChange, type NewerWeek, VERSIONS_REF } from "./runVersions.ts";
import type { DayRange } from "./scheduleFields.ts";
import {
  budgetOf,
  firstFreeDay,
  mondayOfDay,
  readRange,
  weekArgs,
  weekDays,
  weekNumberOf,
  type WeekSources,
  weekTotals,
} from "./week.ts";
import {
  DAY_REF,
  type WeekContext,
  weekLegend,
  weekRow,
  weekSkeleton,
  weekSums,
} from "./weekView.ts";

const AppNavigation = Router.navigable(AppRoute);

const WeekMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  Paged: { by: Schema.Int },
  WentToToday: {},
  ClickedAdd: { date: Schema.String },
  /** The page asks for a run on a route or with a template. */
  AskedRun: { routeId: Schema.NullOr(Schema.String), templateId: Schema.NullOr(Schema.String) },
  /**
   * The identifier of a new run, with its day or an empty text when no day is
   * free, its route or an empty text, and its template or `null`.
   */
  NamedRun: {
    id: Schema.String,
    date: Schema.String,
    routeId: Schema.String,
    templateId: Schema.NullOr(Schema.String),
  },
  OpenedRun: { id: Schema.String },
  ClickedLink: { date: Schema.String },
  RetriedWrite: {},
  Sheet: { message: SheetMessage },
  /** The identifier for a run that comes back after another device deleted it. */
  NamedMine: { id: Schema.String },
  Answered: { submissionId: Schema.Int, answer: ScheduleAnswer },
  /** A read of the week decided the open sheet or the failed write. */
  SettledByRead: {},
  EndedNotice: { notice: Schema.Int },
  ClickedUndo: {},
});

type WeekMessage = typeof WeekMessage.Type;

/** The last run that the runner removed. Undo needs the answer that the server removed it. */
const Removal = UiSchema.TaggedEnum({
  None: {},
  Sent: { run: ScheduledRun },
  Stored: { run: ScheduledRun },
});

type Removal = typeof Removal.Type;

/** What the head of the card tells for some seconds. */
const WeekNotice = Schema.Literals(["Changed elsewhere", "Undo not possible"]);

const WeekModel = Schema.Struct({
  now: Schema.NullOr(Schema.Finite),
  /** The number of weeks between the first shown week and this week. */
  offset: Schema.Int,
  /** The number of the last visit to the form. */
  visit: Schema.Int,
  form: Schema.NullOr(RunForm),
  /** The day of the last sheet that an answer or a read closed. It holds the ref for the focus. */
  focusDate: Schema.NullOr(Schema.String),
  write: ScheduleWrite,
  /** The number of the last submission. */
  submissions: Schema.Int,
  /** The notice after another device changed the week first, for some seconds. */
  noticeText: Schema.NullOr(WeekNotice),
  /** The number of the last conflict, so an earlier one does not end its notice. */
  notice: Schema.Int,
  /** The run that Undo brings back, until the next change of the week. */
  removal: Removal,
});

type WeekModel = typeof WeekModel.Type;

/** Ends the notice of a conflict after four seconds. */
const EndNotice = Command.make(
  "leveret/EndNotice",
  { args: { notice: Schema.Int } },
  ({ notice }) => Effect.as(Effect.sleep("4 seconds"), WeekMessage.EndedNotice({ notice })),
);

type SettingsResult = AsyncResult.AsyncResult<{ readonly settings: UserSettings }, unknown>;

/** The Monday of the first shown week. */
const firstMonday = (today: string, offset: number): string =>
  addDays(mondayOfDay(today), offset * 7);

/** The names of the two shown weeks. */
const weekNames = (monday: string, offset: number): readonly [string, string] => {
  const number = `Week ${weekNumberOf(monday)}`;
  const next = `Week ${weekNumberOf(addDays(monday, 7))}`;
  if (offset === 0) {
    return ["This week", "Next week"];
  }
  return offset === -1
    ? [number, "This week"]
    : offset === 1
      ? ["Next week", next]
      : [number, next];
};

/** The form after a change of its fields, or `null` for a message that changes no field. */
const editedForm = (
  form: RunForm,
  message: SheetMessage,
  runs: ReadonlyArray<ScheduledRun>,
): RunForm | null => {
  switch (message._tag) {
    case "ChoseDate":
      return withSeenDay(withFields(form, { date: message.date }), runs);
    case "ChoseWorkout":
      return withWorkout(form, message.workout);
    case "TypedValue":
      return withFields(form, {
        values: { ...form.fields.values, [message.key]: message.text },
      });
    case "ChoseRoute":
      return withFields(form, { routeId: message.routeId });
    default:
      return null;
  }
};

/** The writes of a button of the sheet, or `null` for a message that writes nothing. */
const writesOf = (
  form: RunForm,
  message: SheetMessage,
  runs: ReadonlyArray<ScheduledRun>,
  range: DayRange,
): ReadonlyArray<ScheduledRunOperation> | null => {
  switch (message._tag) {
    case "Stored":
    case "Skipped":
    case "Unlocked":
    case "Restored":
    case "Removed":
      return intentOperations(form, message._tag, runs, range);
    default:
      return null;
  }
};

/** What the buttons of the sheet read. */
interface SheetWeek {
  readonly runs: ReadonlyArray<ScheduledRun>;
  readonly range: DayRange;
  /** `true` while the last read of the week failed. */
  readonly old: boolean;
}

/** The submission of a button of the sheet, or `null`. After a failure, the primary button sends the same one. */
const submissionOf = (
  { write, submissions }: WeekModel,
  form: RunForm,
  message: SheetMessage,
  { runs, range, old }: SheetWeek,
): typeof Submission.Type | null => {
  if (write._tag === "Failed") {
    return message._tag === "Stored" ? write.submission : null;
  }
  const operations = old ? null : writesOf(form, message, runs, range);
  return operations === null ? null : { id: submissions + 1, visit: form.visit, operations };
};

/**
 * The write state of a submission of the sheet. A new run that replaces a run
 * the runner did not see gets the choice between the two, without a request.
 */
const writeOf = (
  { write }: WeekModel,
  submission: typeof Submission.Type,
  form: RunForm,
  runs: ReadonlyArray<ScheduledRun>,
): ScheduleWrite =>
  write._tag !== "Failed" && replacesNewer(form, runs)
    ? ScheduleWrite.Conflicted({ submission })
    : ScheduleWrite.Sending({ submission });

/** The message of an answer. */
const answeredWith = (submissionId: number, answer: typeof ScheduleAnswer.Type): WeekMessage =>
  WeekMessage.Answered({ submissionId, answer });

type WeekResult = AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;

/** Tells if the run of an open sheet without a change is done, gone or at another revision. */
const isOpenedChanged = (
  { form, write }: WeekModel,
  runs: ReadonlyArray<ScheduledRun>,
): boolean => {
  const opened = form === null || write._tag !== "Idle" || isChanged(form) ? null : form.run;
  return opened !== null && runWith(runs, opened.id)?.revision !== opened.revision;
};

/**
 * What the last read of the week decides. `stored` is a failed write whose
 * result is in the week, so only its answer was lost. `changed` is an open
 * sheet without a change of the runner, whose run is done, gone or at another
 * revision. A sheet with a change stays open, and its write gives the choice.
 */
const readVerdict = (model: WeekModel, week: WeekResult): "open" | "stored" | "changed" => {
  const { write } = model;
  if (write._tag === "Sending" || !AsyncResult.isSuccess(week)) {
    return "open";
  }
  const { runs } = week.value;
  if (isStored(write, runs)) {
    return "stored";
  }
  return isOpenedChanged(model, runs) ? "changed" : "open";
};

/** The days to each side of today that the choice reads. The API gives 400 days at most. */
const NEWER_DAYS = 190;

/** The card, which takes the focus when the day of a closed sheet is not in the shown weeks. */
const CARD_REF = Html.ref("WeekCard", "section");

/** The model without a sheet and without a write. */
const closedSheet = (model: WeekModel): WeekModel => ({
  ...model,
  focusDate: model.form?.fields.date ?? model.focusDate,
  form: null,
  write: ScheduleWrite.Idle(),
});

/** Tells if the writes bring a removed run back. */
const isUndo = (operations: ReadonlyArray<ScheduledRunOperation>): boolean =>
  Arr.some(operations, ({ type }) => type === "restore");

/** The model after another device changed the week first. The week then shows what the server holds. */
const changedWeek = (
  model: WeekModel,
  operations: ReadonlyArray<ScheduledRunOperation>,
): WeekModel => ({
  ...closedSheet(model),
  noticeText: isUndo(operations) ? "Undo not possible" : "Changed elsewhere",
  notice: model.notice + 1,
  removal: Removal.None(),
});

/** The removal that the writes of a sheet ask for. */
const removalBy = ({ run }: RunForm, operations: ReadonlyArray<ScheduledRunOperation>): Removal =>
  run !== null && Arr.some(operations, ({ type, id }) => type === "delete" && id === run.id)
    ? Removal.Sent({ run })
    : Removal.None();

/** The removed run that the week can bring back, or `null` while the week holds it. */
const undoable = ({ removal }: WeekModel, runs: ReadonlyArray<ScheduledRun>): ScheduledRun | null =>
  removal._tag === "Stored" && runWith(runs, removal.run.id) === null ? removal.run : null;

/** The model after a write that the server stored. */
const storedWeek = (model: WeekModel): WeekModel => ({
  ...closedSheet(model),
  removal: model.removal._tag === "Sent" ? Removal.Stored(model.removal) : Removal.None(),
});

/** Tells if the sheet that sent a write is still open. */
const isSheetOf = ({ form }: WeekModel, visit: number | null): boolean =>
  visit !== null && form?.visit === visit;

/** The model after an answer. The answer of a sheet that the runner closed leaves no trace of a failure. */
const answered = (
  model: WeekModel,
  submissionId: number,
  answer: typeof ScheduleAnswer.Type,
): WeekModel => {
  const write = afterAnswer(model.write, submissionId, answer);
  if (write === model.write || model.write._tag !== "Sending") {
    return model;
  }
  const { visit, operations } = model.write.submission;
  const isOpen = isSheetOf(model, visit);
  switch (write._tag) {
    case "Conflicted":
      return isOpen ? { ...model, write, removal: Removal.None() } : changedWeek(model, operations);
    case "Failed":
      return isOpen || visit === null
        ? { ...model, write }
        : { ...closedSheet(model), removal: Removal.None() };
    default:
      return storedWeek(model);
  }
};

/** Tells if the card holds something that is not stored: a changed form, or a write without a good answer. */
const isUnsaved = ({ form, write }: WeekModel): boolean =>
  write._tag === "Sending" || (form !== null && (write._tag !== "Idle" || isChanged(form)));

/** Tells if the day that takes the focus is in the two shown weeks. */
const isFocusShown = ({ focusDate, offset }: WeekModel, today: string | null): boolean => {
  if (today === null || focusDate === null) {
    return false;
  }
  const monday = firstMonday(today, offset);
  return focusDate >= monday && focusDate <= addDays(monday, 13);
};

/** Tells if the button with the focus went away: its sheet closed, or its removed run came back. */
const isFocusLost = (before: WeekModel, after: WeekModel): boolean =>
  (before.form !== null && after.form === null) ||
  (before.removal._tag === "Stored" && after.removal._tag === "None");

/**
 * The commands after an answer or a read of the week: the end of a new
 * notice, the focus on a new choice between two versions, and the focus on
 * the day of a sheet that closed. The button that opened the sheet or that
 * brought a run back can be gone from the week at that time.
 */
const settledCommands = (before: WeekModel, after: WeekModel, today: string | null) => {
  return [
    ...(isFocusLost(before, after)
      ? [isFocusShown(after, today) ? focusWhenLost(DAY_REF) : focusWhenLost(CARD_REF)]
      : []),
    ...(before.write._tag !== "Conflicted" && after.write._tag === "Conflicted"
      ? [focusWhenLost(VERSIONS_REF)]
      : []),
    ...(after.notice === before.notice ? [] : [EndNotice.make({ notice: after.notice })]),
  ];
};

/** The failure of a write without a sheet, with its retry. */
const failedWrite = (h: Html.H<WeekMessage>, write: ScheduleWrite) =>
  write._tag === "Failed" && write.submission.visit === null
    ? h.span
        .key("failed")
        .attr("role", "alert")
        .class("rr-cal-failed")
        .children(
          "Not saved",
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", WeekMessage.RetriedWrite())
            .children("Retry"),
        )
    : null;

/** The state of the card head: the conflict, the failed write, and the missing critical power. */
const weekNotes = (
  h: Html.H<WeekMessage>,
  document: ScheduledRunListDocument | null,
  { noticeText, write }: WeekModel,
) => [
  h.span.key("changed").class("rr-cal-changed").attr("aria-live", "polite").children(noticeText),
  failedWrite(h, write),
  document !== null && document.cpWatts === undefined
    ? h.a.key("no-cp").attr("href", AppRoute.Fitness.href()).children("No CP")
    : null,
];

/** The buttons that change the shown weeks. */
const pager = (h: Html.H<WeekMessage>, offset: number) => {
  const button = (text: string, message: WeekMessage, disabled = false) =>
    h.button
      .key(text)
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet", "rr-button-sm")
      .disabled(disabled)
      .on("click", message)
      .children(text);
  return h.div
    .class("rr-cal-pager")
    .attrs({ role: "group", "aria-label": "Weeks" })
    .children(
      button("Previous", WeekMessage.Paged({ by: -1 })),
      button("Today", WeekMessage.WentToToday(), offset === 0),
      button("Next", WeekMessage.Paged({ by: 1 })),
    );
};

/** The loaded week plan: its first Monday and what the days hold. */
interface ShownWeek {
  readonly monday: string;
  readonly sources: WeekSources;
}

/** The results that the card reads. */
interface WeekResults {
  readonly settings: SettingsResult;
  readonly runs: AsyncResult.AsyncResult<RunListDocument, unknown>;
  readonly fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>;
  readonly routes: AsyncResult.AsyncResult<RouteListDocument, unknown>;
  readonly workouts: AsyncResult.AsyncResult<
    { readonly workouts: ReadonlyArray<SavedWorkout> },
    unknown
  >;
  readonly week: WeekResult;
}

/** The loaded week plan, or `null` before the first answer. */
const shownWeek = (model: WeekModel, results: WeekResults): ShownWeek | null => {
  const document = shownValue(results.week);
  const today = todayOf(model.now, results.settings);
  if (document === null || today === null) {
    return null;
  }
  const runs = shownRuns(results.runs) ?? [];
  return {
    monday: firstMonday(today, model.offset),
    sources: {
      today,
      unit: shownValue(results.settings)?.settings.distanceUnit ?? "km",
      saved: savedWorkoutsOf(results.workouts),
      scheduled: document.runs,
      runs,
      loads: runLoads(runs, shownValue(results.fitness)?.series ?? []),
      routes: shownValue(results.routes)?.routes ?? [],
    },
  };
};

/** The card before the first answer: empty days, or the failed read with its retry. */
const noWeek = (h: Html.H<WeekMessage>, failed: boolean): View.Content<WeekMessage> =>
  failed
    ? OfflineBanner(h, { key: "week", props: { loss: "week" } })
    : h.div.class("rr-cal-rows").children(weekSkeleton(h, "first"), weekSkeleton(h, "second"));

/** The head of the card: the dates, the notes, the legend and the buttons of the weeks. */
const weekHead = (
  h: Html.H<WeekMessage>,
  model: WeekModel,
  document: ScheduledRunListDocument | null,
  today: string | null,
) => {
  const monday = today === null ? null : firstMonday(today, model.offset);
  return h.div
    .class("rr-cal-head")
    .children(
      cardHeading(h, "Weekly calendar"),
      monday === null
        ? null
        : h.span.class("rr-muted").children(rangeText(monday, addDays(monday, 13))),
      weekNotes(h, document, model),
      weekLegend(h),
      pager(h, model.offset),
    );
};

/** The sheet of the open form. Without a loaded week, and on a hidden page, it is closed. */
const weekSheet = (
  h: Html.H<WeekMessage>,
  { form, write }: WeekModel,
  shown: ShownWeek | null,
  saved: ReadonlyArray<SavedWorkout>,
  {
    old,
    isShown,
    newer,
    display,
    unit,
    speedMps,
  }: {
    readonly old: boolean;
    readonly isShown: boolean;
    readonly newer: NewerWeek | null;
    readonly display: PowerDisplay;
    readonly unit: DistanceUnit;
    readonly speedMps: number | null;
  },
): View.Content<WeekMessage> =>
  runSheet(
    h,
    shown === null || !isShown ? null : form,
    {
      runs: shown?.sources.scheduled ?? [],
      saved,
      routes: shown?.sources.routes ?? [],
      range: readRange(shown?.monday ?? ""),
      write,
      old,
      newer,
      display,
      unit,
      speedMps,
    },
    (message) => WeekMessage.Sheet({ message }),
  );

/** The days on which the choice after a conflict looks for the newer run: half a year to each side. */
const newerRange = (today: string): DayRange => ({
  from: addDays(today, -NEWER_DAYS),
  to: addDays(today, NEWER_DAYS),
});

/** The runs that the refused write of the sheet meets, or `null` until they load. */
const newerWeek = (
  { now }: WeekModel,
  { settings, newer }: { readonly settings: SettingsResult; readonly newer: WeekResult },
): NewerWeek | null => {
  const today = todayOf(now, settings);
  const document = shownValue(newer);
  return today === null || document === null
    ? null
    : { runs: document.runs, range: newerRange(today) };
};

/** Tells if the open sheet can change: its week is loaded, and no write or newer run is in the way. */
const canEdit = (model: WeekModel, week: WeekResult): boolean =>
  model.write._tag !== "Sending" &&
  model.write._tag !== "Conflicted" &&
  readVerdict(model, week) === "open";

/** The unit of the powers in the sheet, with the CP of the runner. */
const weekDisplay = ({ settings, fitness }: WeekResults): PowerDisplay => {
  const shown = shownSettings(settings);
  const cp = effectiveCp(shown, shownValue(fitness)?.latestCpWatts ?? null);
  return powerDisplayOf(shown, cp?.watts ?? null);
};

/** The open sheet with the week that its change goes to, or `null` when it cannot change now. */
const editableSheet = (
  model: WeekModel,
  { settings, week }: { readonly settings: SettingsResult; readonly week: WeekResult },
) => {
  const document = shownValue(week);
  const today = todayOf(model.now, settings);
  return model.form === null || document === null || today === null || !canEdit(model, week)
    ? null
    : {
        form: model.form,
        runs: document.runs,
        range: readRange(firstMonday(today, model.offset)),
      };
};

/** Tells if the cards wait: the week is old, or a write without a sheet is on its way. */
const isBlocked = ({ form, write }: WeekModel, week: WeekResult): boolean =>
  isOld(week) || (form === null && write._tag === "Sending");

/** What the page asks of the card. */
interface AskedPlan {
  readonly routeId: string | null;
  readonly templateId: string | null;
  readonly shown: boolean;
}

/** Tells if the page asks for a run, and no write is in the way. */
const isRunAsked = ({ routeId, templateId, shown }: AskedPlan, { write }: WeekModel): boolean =>
  shown && (routeId !== null || templateId !== null) && write._tag === "Idle";

/**
 * Tells if the sheet can open for the run that the page asks for. The first
 * free day needs the runs of this week and the recorded runs, and a run on a
 * route needs the routes.
 */
const canOpenRun = (
  asked: AskedPlan,
  model: WeekModel,
  { settings, runs, routes, week }: WeekResults,
): boolean =>
  isRunAsked(asked, model) &&
  model.offset === 0 &&
  todayOf(model.now, settings) !== null &&
  shownValue(week) !== null &&
  shownValue(runs) !== null &&
  (asked.routeId === null || shownValue(routes) !== null);

/** Tells if the sheet that the page asks for cannot open, because a list did not load. */
const isAskedStuck = (
  { routeId, templateId }: AskedPlan,
  { runs, routes }: Pick<WeekResults, "runs" | "routes">,
): boolean =>
  (routeId !== null && (isNotLoaded(runs) || isNotLoaded(routes))) ||
  (templateId !== null && isNotLoaded(runs));

/** The link of a day of the week plan, or `null`. */
const linkOn = ({ sources }: ShownWeek, date: string) =>
  Option.getOrNull(Arr.findFirst(weekDays(mondayOfDay(date), sources), (day) => day.date === date))
    ?.link ?? null;

/** The two shown weeks and their sums. */
const weekBody = (
  h: Html.H<WeekMessage>,
  { monday, sources }: ShownWeek,
  offset: number,
  weeks: ReadonlyArray<PlanBlockWeek>,
  context: WeekContext<WeekMessage>,
): View.Content<WeekMessage> => {
  const names = weekNames(monday, offset);
  const second = addDays(monday, 7);
  const before = weekTotals(weekDays(addDays(monday, -7), sources), sources.today);
  const first = weekDays(monday, sources);
  const next = weekDays(second, sources);
  const totals = weekTotals(first, sources.today);
  return h.div.class("rr-cal-body").children(
    h.div
      .class("rr-cal-rows")
      .children(weekRow(h, names[0], first, context), weekRow(h, names[1], next, context)),
    weekSums(
      h,
      [
        {
          name: names[0],
          totals,
          previousLoad: before.expectedLoad,
          budget: budgetOf(weeks, monday),
        },
        {
          name: names[1],
          totals: weekTotals(next, sources.today),
          previousLoad: totals.expectedLoad,
          budget: budgetOf(weeks, second),
        },
      ],
      context.unit,
    ),
  );
};

/**
 * The week card of the plan page: this week and the next week, a card per
 * day with the planned and the done distance and load, and the sums of both
 * weeks. The runner adds a run, changes its workout and its route, moves it,
 * skips it and removes it. A move to a day with a planned run swaps the two
 * days in one batch, and a new run on such a day replaces the planned run.
 * One submission is on its way at a time, and a retry sends it again as it
 * was. After a conflict the sheet shows the change of the runner beside the
 * newer run, and the runner chooses one of them.
 */
export const WeekTable = Html.component({
  name: "WeekTable",
  props: Schema.Struct({
    userId: Schema.String,
    /** The route of the run to plan, or `null`. */
    routeId: Schema.NullOr(Schema.String),
    /** The template of the run to plan, or `null`. */
    templateId: Schema.NullOr(Schema.String),
    /** The weeks of the stored plan, for the load budget. */
    weeks: Schema.Array(PlanBlockWeek),
    shown: Schema.Boolean,
  }),
  model: WeekModel,
  message: WeekMessage,
  restore: (model) => ({ ...model, write: keptWrite(model.write), noticeText: null }),
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    workouts: { query: ListWorkouts, args: userQueryArgs },
    routes: { query: ListRoutes, args: userQueryArgs },
    week: {
      query: ListScheduledRuns,
      args: ({ props, model, queries }) =>
        weekArgs(props.userId, todayOf(model.now, queries.settings), model.offset),
      // The runs of other weeks would show the days of this week as rest days.
      dropPrevious: true,
    },
    /** The runs of all near days, while the runner chooses between two versions of a run. */
    newer: {
      query: ListScheduledRuns,
      args: ({ props, model, queries }) => {
        const today = todayOf(model.now, queries.settings);
        return today === null || model.write._tag !== "Conflicted"
          ? undefined
          : { userId: props.userId, ...newerRange(today) };
      },
    },
  },
})
  .make({
    init: () => ({
      now: null,
      offset: 0,
      visit: 0,
      form: null,
      focusDate: null,
      write: ScheduleWrite.Idle(),
      submissions: 0,
      noticeText: null,
      notice: 0,
      removal: Removal.None(),
    }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      Paged: ($, { by }) => $.evolve({ offset: $.model.offset + by }),
      WentToToday: ($) => $.evolve({ offset: 0 }),
      ClickedAdd: ($, { date }) =>
        $.evolve({}).run(
          MakeId.make().pipe(
            Command.map((id) => WeekMessage.NamedRun({ id, date, routeId: "", templateId: null })),
          ),
        ),
      // Without the route and the workout in the URL, a reload or Back does not open the sheet again.
      AskedRun: ($, { routeId, templateId }) => {
        const today = todayOf($.model.now, $.queries.settings);
        const isSaved = Arr.some(
          shownValue($.queries.routes)?.routes ?? [],
          ({ id }) => id === routeId,
        );
        if (today === null) {
          return $.evolve({});
        }
        const day = firstFreeDay(
          today,
          shownValue($.queries.week)?.runs ?? [],
          shownRuns($.queries.runs) ?? [],
        );
        // The runner chooses the day when none is free. A taken day would replace its run.
        const date = day ?? "";
        return $.evolve({}).run(
          MakeId.make().pipe(
            Command.map((id) =>
              WeekMessage.NamedRun({
                id,
                date,
                routeId: isSaved && routeId !== null ? routeId : "",
                templateId,
              }),
            ),
          ),
          AppNavigation.Plan.replace().pipe(Command.asNoop),
        );
      },
      NamedRun: ($, { id, date, routeId, templateId }) => {
        const visit = $.model.visit + 1;
        const runs = shownValue($.queries.week)?.runs ?? [];
        return $.model.write._tag === "Sending"
          ? $.evolve({})
          : $.set({
              ...closedSheet($.model),
              visit,
              form: newForm(visit, id, { date, routeId, templateId }, runs),
            });
      },
      OpenedRun: ($, { id }) => {
        const run = runWith(shownValue($.queries.week)?.runs ?? [], id);
        const visit = $.model.visit + 1;
        return run === null || $.model.write._tag === "Sending"
          ? $.evolve({})
          : $.set({ ...closedSheet($.model), visit, form: formOf(visit, run) });
      },
      ClickedLink: ($, { date }) => {
        const shown = shownWeek($.model, $.queries);
        const link = shown === null ? null : linkOn(shown, date);
        if (link === null || $.model.write._tag === "Sending" || isOld($.queries.week)) {
          return $.evolve({});
        }
        const submission = {
          id: $.model.submissions + 1,
          visit: null,
          operations: [changeRun(link.scheduled, { status: "planned", recordingId: link.runId })],
        };
        return $.evolve({
          submissions: submission.id,
          write: () => ScheduleWrite.Sending({ submission }),
          removal: () => Removal.None(),
        }).run(sendSubmission($.props.userId, submission, answeredWith));
      },
      ClickedUndo: ($) => {
        const { write, submissions } = $.model;
        const run = undoable($.model, shownValue($.queries.week)?.runs ?? []);
        if (run === null || write._tag === "Sending" || isOld($.queries.week)) {
          return $.evolve({});
        }
        const submission = {
          id: submissions + 1,
          visit: null,
          operations: [{ type: "restore" as const, id: run.id, baseRevision: run.revision }],
        };
        return $.set({
          ...closedSheet($.model),
          focusDate: run.date,
          submissions: submission.id,
          write: ScheduleWrite.Sending({ submission }),
        }).run(sendSubmission($.props.userId, submission, answeredWith));
      },
      RetriedWrite: ($) => {
        const { write } = $.model;
        return write._tag === "Failed"
          ? $.evolve({ write: () => ScheduleWrite.Sending({ submission: write.submission }) }).run(
              sendSubmission($.props.userId, write.submission, answeredWith),
            )
          : $.evolve({});
      },
      Sheet: ($, { message }) => {
        if (message._tag === "TookNewer") {
          const next = closedSheet($.model);
          const today = todayOf($.model.now, $.queries.settings);
          return $.set(next).run(...settledCommands($.model, next, today));
        }
        if (message._tag === "KeptMine") {
          return $.evolve({}).run(
            MakeId.make().pipe(Command.map((id) => WeekMessage.NamedMine({ id }))),
          );
        }
        if (message._tag === "Closed") {
          return $.evolve({
            form: () => null,
            write: (now) => (now._tag === "Sending" ? now : ScheduleWrite.Idle()),
          });
        }
        const sheet = editableSheet($.model, $.queries);
        if (sheet === null) {
          return $.evolve({});
        }
        const { form, runs, range } = sheet;
        const edited = editedForm(form, message, runs);
        if (edited !== null) {
          return $.evolve({ form: () => edited, write: () => ScheduleWrite.Idle() });
        }
        const submission = submissionOf($.model, form, message, {
          runs,
          range,
          old: isOld($.queries.week),
        });
        if (submission === null) {
          return $.evolve({});
        }
        const next = {
          ...$.model,
          submissions: Math.max($.model.submissions, submission.id),
          write: writeOf($.model, submission, form, runs),
          removal: removalBy(form, submission.operations),
        };
        return next.write._tag === "Sending"
          ? $.set(next).run(sendSubmission($.props.userId, submission, answeredWith))
          : $.set(next).run(...settledCommands($.model, next, null));
      },
      NamedMine: ($, { id }) => {
        const { form, write, submissions } = $.model;
        const newer = newerWeek($.model, $.queries);
        if (form === null || newer === null || write._tag !== "Conflicted") {
          return $.evolve({});
        }
        const kept = keptChange(form, write.submission.operations, newer, id);
        if (kept.operations === null) {
          return $.evolve({});
        }
        const submission = {
          id: submissions + 1,
          visit: form.visit,
          operations: kept.operations,
        };
        return $.evolve({
          form: () => kept.form,
          submissions: submission.id,
          write: () => ScheduleWrite.Sending({ submission }),
          removal: () => removalBy(kept.form, submission.operations),
        }).run(sendSubmission($.props.userId, submission, answeredWith));
      },
      Answered: ($, { submissionId, answer }) => {
        const next = answered($.model, submissionId, answer);
        const today = todayOf($.model.now, $.queries.settings);
        return $.set(next).run(...settledCommands($.model, next, today));
      },
      SettledByRead: ($) => {
        const verdict = readVerdict($.model, $.queries.week);
        if (verdict === "open") {
          return $.evolve({});
        }
        const next =
          verdict === "changed"
            ? { ...changedWeek($.model, []), removal: $.model.removal }
            : storedWeek($.model);
        const today = todayOf($.model.now, $.queries.settings);
        return $.set(next).run(...settledCommands($.model, next, today));
      },
      EndedNotice: ($, { notice }) =>
        $.evolve(notice === $.model.notice ? { noticeText: null } : {}),
    },
    subscriptions: ({ props, model, queries }) => [
      clockSubscription((now) => WeekMessage.ReadClock({ now })),
      isRunAsked(props, model) &&
        model.offset !== 0 &&
        Subscription.make(
          "asked-this-week",
          Stream.sync(() => WeekMessage.WentToToday()),
        ),
      canOpenRun(props, model, queries) &&
        Subscription.make("asked-run", [props.routeId, props.templateId], ([routeId, templateId]) =>
          Stream.sync(() => WeekMessage.AskedRun({ routeId, templateId })),
        ),
      readVerdict(model, queries.week) !== "open" &&
        Subscription.make(
          "settled-by-read",
          Stream.sync(() => WeekMessage.SettledByRead()),
        ),
    ],
    view: (h, model) => {
      const { settings, runs, workouts, routes, week } = h.queries;
      const shown = shownWeek(model, h.queries);
      const unreadableIds = shownValue(week)?.unreadableIds;
      const blocked = isBlocked(model, week);
      return h.section
        .ref(CARD_REF)
        .class("rr-card", "rr-cal")
        .attrs({ "aria-label": "Weekly calendar", tabindex: "-1" })
        .children(
          weekHead(h, model, shownValue(week), todayOf(model.now, settings)),
          oldBanner(h, [week, workouts, routes]),
          isAskedStuck(h.props, h.queries)
            ? OfflineBanner(h, { key: "route", props: { loss: "list" } })
            : null,
          unreadableNotice(h, "plannedRun", unreadableIds),
          shown === null
            ? noWeek(h, AsyncResult.isFailure(week))
            : weekBody(h, shown, model.offset, h.props.weeks, {
                unit: unitOf(settings),
                saved: shown.sources.saved,
                display: targetDisplay(settings, week),
                blocked,
                focusDate: model.focusDate,
                linkBlocked: blocked || isOld(runs),
                hasUnreadable: unreadableIds !== undefined,
                removed: undoable(model, shown.sources.scheduled),
                actions: {
                  add: (date) => WeekMessage.ClickedAdd({ date }),
                  open: (id) => WeekMessage.OpenedRun({ id }),
                  link: (date) => WeekMessage.ClickedLink({ date }),
                  undo: WeekMessage.ClickedUndo(),
                },
              }),
          weekSheet(h, model, shown, savedWorkoutsOf(workouts), {
            old: isOld(week) || AsyncResult.isFailure(h.queries.newer),
            isShown: h.props.shown,
            newer: newerWeek(model, h.queries),
            display: weekDisplay(h.queries),
            unit: unitOf(settings),
            speedMps: speedOf(routes),
          }),
          unsavedChanges(h, h.props.shown && isUnsaved(model)),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSettings.layer,
        ListRuns.layer,
        GetFitness.layer,
        ListWorkouts.layer,
        ListRoutes.layer,
        ListScheduledRuns.layer,
        WriteSchedule.layer,
      ),
    ),
  );

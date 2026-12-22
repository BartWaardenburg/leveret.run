import { PlanBlockWeek } from "@leveret/contract/Plan";
import type { RouteListDocument } from "@leveret/contract/Routes";
import type { FitnessReportDocument, RunListDocument } from "@leveret/contract/Runs";
import type {
  ScheduledRun,
  ScheduledRunListDocument,
  ScheduledRunOperation,
} from "@leveret/contract/ScheduledRuns";
import type { UserSettings } from "@leveret/contract/Settings";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { rangeText } from "../../dateText.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetSettings,
  isOld,
  ListRoutes,
  ListRuns,
  ListScheduledRuns,
  ListWorkouts,
  shownRuns,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { addDays } from "../../plan.ts";
import { AppRoute } from "../../routes.ts";
import { runLoads } from "../../runStats.ts";
import {
  changeRun,
  isStored,
  runWith,
  ScheduleAnswer,
  ScheduleWrite,
  sendSubmission,
  type Submission,
  todayOf,
  WriteSchedule,
} from "../../scheduled.ts";
import { afterAnswer, keptWrite, MakeId } from "../../write.ts";
import { unitOf } from "../../units.ts";
import { cardHeading, oldBanner, unreadableNotice } from "../../view.ts";
import {
  formOf,
  isChanged,
  newForm,
  operationsOf,
  RunForm,
  withFields,
  withWorkout,
} from "./runForm.ts";
import { runSheet, SheetMessage } from "./runSheet.ts";
import type { DayRange } from "./scheduleFields.ts";
import {
  budgetOf,
  mondayOfDay,
  readRange,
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

const WeekMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  Paged: { by: Schema.Int },
  WentToToday: {},
  ClickedAdd: { date: Schema.String },
  NamedRun: { id: Schema.String, date: Schema.String },
  OpenedRun: { id: Schema.String },
  ClickedLink: { date: Schema.String },
  RetriedWrite: {},
  Sheet: { message: SheetMessage },
  Answered: { submissionId: Schema.Int, answer: ScheduleAnswer },
  /** A read of the week decided the open sheet or the failed write. */
  SettledByRead: {},
  EndedNotice: { notice: Schema.Int },
});

type WeekMessage = typeof WeekMessage.Type;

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
  /** `true` for some seconds after another device changed the week first. */
  changedElsewhere: Schema.Boolean,
  /** The number of the last conflict, so an earlier one does not end its notice. */
  notice: Schema.Int,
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
const editedForm = (form: RunForm, message: SheetMessage): RunForm | null => {
  switch (message._tag) {
    case "ChoseDate":
      return withFields(form, { date: message.date });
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
  if (message._tag === "Stored") {
    return operationsOf(form, runs, range);
  }
  const { run } = form;
  if (run === null) {
    return null;
  }
  switch (message._tag) {
    case "Skipped":
      return [changeRun(run, { status: "skipped" })];
    case "Unlocked":
      return [changeRun(run, { locked: false })];
    case "Restored":
      return [changeRun(run, { status: "planned" })];
    case "Removed":
      return [{ type: "delete", id: run.id, baseRevision: run.revision }];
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

/** The message of an answer. */
const answeredWith = (submissionId: number, answer: typeof ScheduleAnswer.Type): WeekMessage =>
  WeekMessage.Answered({ submissionId, answer });

type WeekResult = AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;

/**
 * What the last read of the week decides. `stored` is a failed write whose
 * result is in the week, so only its answer was lost. `changed` is an open
 * sheet whose run is done, gone or at another revision.
 */
const readVerdict = (
  { form, write }: WeekModel,
  week: WeekResult,
): "open" | "stored" | "changed" => {
  if (write._tag === "Sending" || !AsyncResult.isSuccess(week)) {
    return "open";
  }
  const { runs } = week.value;
  if (isStored(write, runs)) {
    return "stored";
  }
  const opened = form?.run ?? null;
  return opened === null || runWith(runs, opened.id)?.revision === opened.revision
    ? "open"
    : "changed";
};

/** The card, which takes the focus when the day of a closed sheet is not in the shown weeks. */
const CARD_REF = Html.ref("WeekCard", "section");

/** The model without a sheet and without a write. */
const closedSheet = (model: WeekModel): WeekModel => ({
  ...model,
  focusDate: model.form?.fields.date ?? model.focusDate,
  form: null,
  write: ScheduleWrite.Idle(),
});

/** The model after another device changed the week first. */
const changedWeek = (model: WeekModel): WeekModel => ({
  ...closedSheet(model),
  changedElsewhere: true,
  notice: model.notice + 1,
});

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
  if (write._tag === "Conflicted") {
    return changedWeek(model);
  }
  const { visit } = model.write.submission;
  const isClosed = visit !== null && model.form?.visit !== visit;
  return write._tag === "Failed" && !isClosed ? { ...model, write } : closedSheet(model);
};

/** Tells if the card holds something that is not stored: a changed form, or a write without a good answer. */
const isUnsaved = ({ form, write }: WeekModel): boolean =>
  write._tag === "Sending" || (form !== null && (write._tag === "Failed" || isChanged(form)));

/**
 * The commands after an answer or a read of the week: the end of a new notice,
 * and the focus on the day of a sheet that closed. The button that opened the
 * sheet can be gone from the week at that time.
 */
const settledCommands = (before: WeekModel, after: WeekModel, today: string | null) => {
  const monday = today === null ? "" : firstMonday(today, after.offset);
  const date = after.focusDate ?? "";
  const isDayShown = monday !== "" && date >= monday && date <= addDays(monday, 13);
  return [
    ...(before.form !== null && after.form === null
      ? [
          isDayShown
            ? HtmlCommand.focus(DAY_REF, () => Component.noop)
            : HtmlCommand.focus(CARD_REF, () => Component.noop),
        ]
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
  { changedElsewhere, write }: WeekModel,
) => [
  h.span
    .key("changed")
    .class("rr-cal-changed")
    .attr("aria-live", "polite")
    .children(changedElsewhere ? "Changed elsewhere" : null),
  failedWrite(h, write),
  document !== null && document.cpWatts === undefined
    ? h.a.key("no-cp").attr("href", AppRoute.Settings.href()).children("No CP")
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
  { old, isShown }: { readonly old: boolean; readonly isShown: boolean },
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
    },
    (message) => WeekMessage.Sheet({ message }),
  );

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
 * was. After a conflict the card loads the week again.
 */
export const WeekTable = Html.component({
  name: "WeekTable",
  props: Schema.Struct({
    userId: Schema.String,
    /** The weeks of the stored plan, for the load budget. */
    weeks: Schema.Array(PlanBlockWeek),
    shown: Schema.Boolean,
  }),
  model: WeekModel,
  message: WeekMessage,
  restore: (model) => ({ ...model, write: keptWrite(model.write), changedElsewhere: false }),
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    workouts: { query: ListWorkouts, args: userQueryArgs },
    routes: { query: ListRoutes, args: userQueryArgs },
    week: {
      query: ListScheduledRuns,
      args: ({ props, model, queries }) => {
        const today = todayOf(model.now, queries.settings);
        return today === null
          ? undefined
          : { userId: props.userId, ...readRange(firstMonday(today, model.offset)) };
      },
      // The runs of other weeks would show the days of this week as rest days.
      dropPrevious: true,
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
      changedElsewhere: false,
      notice: 0,
    }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      Paged: ($, { by }) => $.evolve({ offset: $.model.offset + by }),
      WentToToday: ($) => $.evolve({ offset: 0 }),
      ClickedAdd: ($, { date }) =>
        $.evolve({}).run(
          MakeId.make().pipe(Command.map((id) => WeekMessage.NamedRun({ id, date }))),
        ),
      NamedRun: ($, { id, date }) => {
        const visit = $.model.visit + 1;
        return $.model.write._tag === "Sending"
          ? $.evolve({})
          : $.set({ ...closedSheet($.model), visit, form: newForm(visit, id, date) });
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
        const { form, write } = $.model;
        if (message._tag === "Closed") {
          return $.evolve({
            form: () => null,
            write: (now) => (now._tag === "Sending" ? now : ScheduleWrite.Idle()),
          });
        }
        const document = shownValue($.queries.week);
        const today = todayOf($.model.now, $.queries.settings);
        if (
          form === null ||
          document === null ||
          today === null ||
          write._tag === "Sending" ||
          readVerdict($.model, $.queries.week) !== "open"
        ) {
          return $.evolve({});
        }
        const edited = editedForm(form, message);
        if (edited !== null) {
          return $.evolve({ form: () => edited, write: () => ScheduleWrite.Idle() });
        }
        const range = readRange(firstMonday(today, $.model.offset));
        const submission = submissionOf($.model, form, message, {
          runs: document.runs,
          range,
          old: isOld($.queries.week),
        });
        return submission === null
          ? $.evolve({})
          : $.evolve({
              submissions: Math.max($.model.submissions, submission.id),
              write: () => ScheduleWrite.Sending({ submission }),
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
        const next = verdict === "changed" ? changedWeek($.model) : closedSheet($.model);
        const today = todayOf($.model.now, $.queries.settings);
        return $.set(next).run(...settledCommands($.model, next, today));
      },
      EndedNotice: ($, { notice }) =>
        $.evolve(notice === $.model.notice ? { changedElsewhere: false } : {}),
    },
    subscriptions: ({ model, queries }) => [
      clockSubscription((now) => WeekMessage.ReadClock({ now })),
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
      // The open sheet holds the page. Without one, the cards wait for the answer.
      const blocked = isOld(week) || (model.form === null && model.write._tag === "Sending");
      return h.section
        .ref(CARD_REF)
        .class("rr-card", "rr-cal")
        .attrs({ "aria-label": "Weekly calendar", tabindex: "-1" })
        .children(
          weekHead(h, model, shownValue(week), todayOf(model.now, settings)),
          oldBanner(h, [week, workouts, routes]),
          unreadableNotice(h, "plannedRun", unreadableIds),
          shown === null
            ? noWeek(h, AsyncResult.isFailure(week))
            : weekBody(h, shown, model.offset, h.props.weeks, {
                unit: unitOf(settings),
                blocked,
                focusDate: model.focusDate,
                linkBlocked: blocked || isOld(runs),
                hasUnreadable: unreadableIds !== undefined,
                actions: {
                  add: (date) => WeekMessage.ClickedAdd({ date }),
                  open: (id) => WeekMessage.OpenedRun({ id }),
                  link: (date) => WeekMessage.ClickedLink({ date }),
                },
              }),
          weekSheet(h, model, shown, shownValue(workouts)?.workouts ?? [], {
            old: isOld(week),
            isShown: h.props.shown,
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

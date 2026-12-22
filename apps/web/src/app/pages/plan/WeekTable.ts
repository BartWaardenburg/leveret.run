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
import { Html } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { rangeText } from "../../dateText.ts";
import { dayIn, DeviceTimeZone, timeZoneOf } from "../../days.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetSettings,
  isOld,
  LeveretClient,
  ListRoutes,
  ListRuns,
  ListScheduledRuns,
  ListWorkouts,
  RunsTag,
  ScheduleTag,
  SettingsTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { asUser } from "../../pageUser.ts";
import { addDays } from "../../plan.ts";
import { AppRoute } from "../../routes.ts";
import { runLoads } from "../../runStats.ts";
import { changeRun, NameNewRun, ScheduleAnswer, WriteSchedule } from "../../scheduled.ts";
import { unitOf } from "../../units.ts";
import { cardHeading, oldBanner } from "../../view.ts";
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
  weekDays,
  weekNumberOf,
  type WeekSources,
  weekTotals,
} from "./week.ts";
import { type WeekContext, weekLegend, weekRow, weekSkeleton, weekSums } from "./weekView.ts";

const WeekMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  ReadZone: { device: Schema.String },
  Paged: { by: Schema.Int },
  WentToToday: {},
  ClickedAdd: { date: Schema.String },
  NamedRun: { id: Schema.String, date: Schema.String },
  OpenedRun: { id: Schema.String },
  Sheet: { message: SheetMessage },
  Answered: { visit: Schema.Int, answer: ScheduleAnswer },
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
  /** `true` for some seconds after another device changed the week first. */
  changedElsewhere: Schema.Boolean,
  /** The number of the last conflict, so an earlier one does not end its notice. */
  notice: Schema.Int,
  zoneRead: Schema.Boolean,
});

type WeekModel = typeof WeekModel.Type;

/** Ends the notice of a conflict after four seconds. */
const EndNotice = Command.make(
  "leveret/EndNotice",
  { args: { notice: Schema.Int } },
  ({ notice }) => Effect.as(Effect.sleep("4 seconds"), WeekMessage.EndedNotice({ notice })),
);

/**
 * Sends the time zone of the browser to the settings, because the server
 * finds the day of the runner with it. A failure changes nothing: the next
 * visit sends it again.
 */
class SendTimeZone extends Command.Service<SendTimeZone>()("leveret/SendTimeZone", {
  args: { userId: Schema.String, timeZone: Schema.String },
  mode: "queue",
  invalidates: () => [SettingsTag, ScheduleTag, RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, timeZone }) =>
        client.settings.update({ payload: { timeZone } }).pipe(Effect.ignore, asUser(userId));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

type SettingsResult = AsyncResult.AsyncResult<{ readonly settings: UserSettings }, unknown>;

/** The day of the runner, or `null` until the clock and the settings answer. */
const todayOf = (now: number | null, settings: SettingsResult): string | null =>
  now === null || (shownSettings(settings) === null && !AsyncResult.isFailure(settings))
    ? null
    : dayIn(now, timeZoneOf(shownSettings(settings)));

/** The Monday of the first shown week. */
const firstMonday = (today: string, offset: number): string =>
  addDays(mondayOfDay(today), offset * 7);

/** The days that the card reads: the week before, the two shown weeks and three more to move to. */
const readRange = (monday: string): DayRange => ({
  from: addDays(monday, -7),
  to: addDays(monday, 34),
});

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

/** The scheduled run with an identifier, or `null`. */
const runWith = (runs: ReadonlyArray<ScheduledRun>, id: string | undefined): ScheduledRun | null =>
  Option.getOrNull(Arr.findFirst(runs, (run) => run.id === id));

/** The form after an answer that did not store it. */
const refused = (form: RunForm, reason: string): RunForm => ({
  ...form,
  sending: false,
  failure: reason,
});

/** The form after a change of its fields, or the same form for another message. */
const editedForm = (form: RunForm, message: SheetMessage): RunForm => {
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
      return form;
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
  const run = runWith(runs, form.id);
  if (run === null) {
    return null;
  }
  switch (message._tag) {
    case "Skipped":
      return [changeRun(run, { status: "skipped" })];
    case "Restored":
      return [changeRun(run, { status: "planned" })];
    case "Removed":
      return [{ type: "delete", id: run.id, baseRevision: run.revision }];
    default:
      return null;
  }
};

/** The state of the card head: the conflict, and the missing critical power. */
const weekNotes = (
  h: Html.H<WeekMessage>,
  document: ScheduledRunListDocument | null,
  changedElsewhere: boolean,
) => [
  h.span
    .key("changed")
    .class("rr-cal-changed")
    .attr("aria-live", "polite")
    .children(changedElsewhere ? "Changed elsewhere" : null),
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
  readonly week: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;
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
      weekNotes(h, document, model.changedElsewhere),
      weekLegend(h),
      pager(h, model.offset),
    );
};

/** The sheet of the open form. Without a loaded week it is closed. */
const weekSheet = (
  h: Html.H<WeekMessage>,
  form: RunForm | null,
  shown: ShownWeek | null,
  saved: ReadonlyArray<SavedWorkout>,
  blocked: boolean,
): View.Content<WeekMessage> => {
  const runs = shown?.sources.scheduled ?? [];
  return runSheet(
    h,
    shown === null ? null : form,
    runWith(runs, form?.id),
    {
      runs,
      saved,
      routes: shown?.sources.routes ?? [],
      range: readRange(shown?.monday ?? ""),
      blocked,
    },
    (message) => WeekMessage.Sheet({ message }),
  );
};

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
 * days in one batch. After a conflict the card loads the week again.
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
      changedElsewhere: false,
      notice: 0,
      zoneRead: false,
    }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      ReadZone: ($, { device }) => {
        const next = $.evolve({ zoneRead: true });
        return shownSettings($.queries.settings)?.timeZone === device
          ? next
          : next.run(SendTimeZone.make({ userId: $.props.userId, timeZone: device }));
      },
      Paged: ($, { by }) => $.evolve({ offset: $.model.offset + by }),
      WentToToday: ($) => $.evolve({ offset: 0 }),
      ClickedAdd: ($, { date }) =>
        $.evolve({}).run(
          NameNewRun.make().pipe(Command.map(({ id }) => WeekMessage.NamedRun({ id, date }))),
        ),
      NamedRun: ($, { id, date }) => {
        const visit = $.model.visit + 1;
        return $.evolve({ visit, form: () => newForm(visit, id, date) });
      },
      OpenedRun: ($, { id }) => {
        const run = runWith(shownValue($.queries.week)?.runs ?? [], id);
        const visit = $.model.visit + 1;
        return $.evolve(run === null ? {} : { visit, form: () => formOf(visit, run) });
      },
      Sheet: ($, { message }) => {
        const { form } = $.model;
        const document = shownValue($.queries.week);
        const today = todayOf($.model.now, $.queries.settings);
        if (form === null || message._tag === "Closed") {
          return $.evolve({ form: () => null });
        }
        const operations =
          form.sending || document === null || today === null || isOld($.queries.week)
            ? null
            : writesOf(form, message, document.runs, readRange(firstMonday(today, $.model.offset)));
        return operations === null
          ? $.evolve({ form: () => editedForm(form, message) })
          : $.evolve({ form: () => ({ ...form, sending: true, failure: null }) }).run(
              WriteSchedule.make({ userId: $.props.userId, operations }).pipe(
                Command.map((answer) => WeekMessage.Answered({ visit: form.visit, answer })),
              ),
            );
      },
      Answered: ($, { visit, answer }) => {
        const isShown = $.model.form?.visit === visit;
        if (answer._tag === "Refused") {
          return $.evolve({
            form: (form) => (form === null || !isShown ? form : refused(form, answer.reason)),
          });
        }
        const closed = { form: (form: RunForm | null) => (isShown ? null : form) };
        const notice = $.model.notice + 1;
        return answer._tag === "Written"
          ? $.evolve(closed)
          : $.evolve({ ...closed, changedElsewhere: true, notice }).run(EndNotice.make({ notice }));
      },
      EndedNotice: ($, { notice }) =>
        $.evolve(notice === $.model.notice ? { changedElsewhere: false } : {}),
    },
    subscriptions: ({ model, queries }) => [
      clockSubscription((now) => WeekMessage.ReadClock({ now })),
      !model.zoneRead &&
        AsyncResult.isSuccess(queries.settings) &&
        Subscription.make(
          "time-zone",
          Stream.fromEffect(
            Effect.map(DeviceTimeZone, (device) => WeekMessage.ReadZone({ device })),
          ),
        ),
    ],
    view: (h, model) => {
      const { settings, workouts, routes, week } = h.queries;
      const shown = shownWeek(model, h.queries);
      const blocked = shown === null || isOld(week);
      return h.section
        .class("rr-card", "rr-cal")
        .attr("aria-label", "Weekly calendar")
        .children(
          weekHead(h, model, shownValue(week), todayOf(model.now, settings)),
          oldBanner(h, [week, workouts, routes]),
          shown === null
            ? noWeek(h, AsyncResult.isFailure(week))
            : weekBody(h, shown, model.offset, h.props.weeks, {
                unit: unitOf(settings),
                blocked,
                actions: {
                  add: (date) => WeekMessage.ClickedAdd({ date }),
                  open: (id) => WeekMessage.OpenedRun({ id }),
                },
              }),
          weekSheet(h, model.form, shown, shownValue(workouts)?.workouts ?? [], blocked),
          unsavedChanges(h, h.props.shown && model.form !== null && isChanged(model.form)),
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
        SendTimeZone.layer,
      ),
    ),
  );

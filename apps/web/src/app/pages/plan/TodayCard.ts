/**
 * The workouts for today on the plan page. The card shows while the day has
 * no run of its own. `Add` plans the workout on today.
 */
import type { TodaySuggestionDocument, WorkoutCandidate } from "@leveret/contract/Generation";
import {
  type ScheduledRun,
  type ScheduledRunListDocument,
  TemplateSource,
} from "@leveret/contract/ScheduledRuns";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { runDay } from "../../days.ts";
import { numberText } from "../../format.ts";
import { focusWhenLost } from "../../focus.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetSettings,
  GetTodaySuggestion,
  isOld,
  ListRuns,
  ListScheduledRuns,
  shownRuns,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { miniStrip } from "../../miniStrip.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import {
  isStored,
  runWith,
  ScheduleAnswer,
  ScheduleWrite,
  sendSubmission,
  Submission,
  todayOf,
  WriteSchedule,
} from "../../scheduled.ts";
import { afterAnswer, keptWrite, newId, writeFailure } from "../../write.ts";
import {
  cardHeading,
  familyBadge,
  headCell,
  numberCell,
  oldBanner,
  unreadableNotice,
} from "../../view.ts";
import { thisWeekRange } from "./week.ts";

const TodayMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  ClickedAdd: { source: TemplateSource },
  /** The clock at the click, and the identifier of the new run. `date` is the day of the clicked workout. */
  NamedRun: {
    id: Schema.String,
    now: Schema.Finite,
    date: Schema.String,
    source: TemplateSource,
  },
  ClickedRetry: {},
  /** The clock at the click on `Retry`. */
  Retried: { now: Schema.Finite },
  Discarded: {},
  Answered: { submissionId: Schema.Int, answer: ScheduleAnswer },
  /** A read of the week holds the run of the failed write. */
  SettledByRead: {},
  /** A read of the week holds the added run. */
  ShownInWeek: {},
});

type TodayMessage = typeof TodayMessage.Type;

/** The workout that the runner added. The week can show it later than the answer of the write. */
const Added = UiSchema.TaggedEnum({
  None: {},
  Waiting: { id: Schema.String, date: Schema.String, source: TemplateSource },
  Shown: {},
});

type Added = typeof Added.Type;

/** Reads the clock at a click, because the day can be over since the last tick, and makes an identifier. */
const ReadClick = Command.make("leveret/TodayClick", {}, () =>
  Effect.all({ id: newId, now: Clock.currentTimeMillis }),
);

/**
 * The place of the card, which stays and takes the focus when the card goes.
 * Its style must not use `display: none`: such an element takes no focus.
 */
const PLACE_REF = Html.ref("TodayPlace", "div");

type WeekResult = AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;

/** The scheduled runs of the read week, or none. */
const weekRuns = (week: WeekResult): ReadonlyArray<ScheduledRun> => shownValue(week)?.runs ?? [];

/** Tells if the day has a planned, a done or a recorded run. `null` until both lists loaded. */
const hasRun = (
  today: string | null,
  week: WeekResult,
  runs: ReturnType<typeof shownRuns>,
): boolean | null =>
  today === null || runs === null || shownValue(week) === null
    ? null
    : Arr.some(weekRuns(week), (run) => run.date === today && run.status !== "skipped") ||
      Arr.some(runs, (run) => runDay(run) === today);

/** Tells if the day has a run, or if a list that tells it did not load. */
const isHidden = (
  busy: boolean | null,
  week: WeekResult,
  runs: AsyncResult.AsyncResult<unknown, unknown>,
): boolean =>
  busy === true || (busy === null && (AsyncResult.isFailure(week) || AsyncResult.isFailure(runs)));

/** What the `Add` buttons show. */
interface AddState {
  readonly blocked: boolean;
  readonly added: Added;
}

/** One workout: its family and name over its strip, the time, the load and the button. */
const candidateRow = (
  h: Html.H<TodayMessage>,
  { source, workout, totals }: WorkoutCandidate,
  index: number,
  { blocked, added }: AddState,
) => {
  const isAdded = added._tag === "Waiting" && Equal.equals(added.source, source);
  return h.tr.key(String(index)).children(
    h.th
      .attr("scope", "row")
      .children(
        h.div
          .class("rr-today-name")
          .children(familyBadge(h, workout.family), h.span.children(workout.name)),
        miniStrip(h, workout),
      ),
    numberCell(h, totals.seconds === undefined ? "" : numberText(totals.seconds / 60), true),
    numberCell(h, totals.load === undefined ? "" : numberText(totals.load), true),
    h.td.children(
      h.button
        .attrs({ type: "button", "aria-label": `${isAdded ? "Added" : "Add"} ${workout.name}` })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(blocked)
        .on("click", TodayMessage.ClickedAdd({ source }))
        .children(isAdded ? "Added" : "Add"),
    ),
  );
};

const candidatesTable = (
  h: Html.H<TodayMessage>,
  candidates: ReadonlyArray<WorkoutCandidate>,
  state: AddState,
) =>
  h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Workouts for today" })
    .children(
      h.table
        .class("rr-today-table")
        .attr("aria-label", "Workouts for today")
        .children(
          h.thead(
            h.tr(
              headCell(h, "Workout", false),
              headCell(h, "Time min", true),
              headCell(h, "Load", true),
              h.td.key("add"),
            ),
          ),
          h.tbody(
            Arr.map(candidates, (candidate, index) => candidateRow(h, candidate, index, state)),
          ),
        ),
    );

/** The write that did not succeed, with its retry. */
const failedAdd = (h: Html.H<TodayMessage>, write: ScheduleWrite) => {
  const failure = writeFailure(write);
  return failure === null
    ? null
    : h.div
        .class("rr-plan-status")
        .attr("role", "alert")
        .children(
          h.p.class("rr-alert").children(failure),
          write._tag === "Failed"
            ? [
                h.button
                  .key("retry")
                  .attr("type", "button")
                  .class("rr-button", "rr-button-quiet", "rr-button-sm")
                  .on("click", TodayMessage.ClickedRetry())
                  .children("Retry"),
                h.button
                  .key("discard")
                  .attr("type", "button")
                  .class("rr-button", "rr-button-quiet", "rr-button-sm")
                  .on("click", TodayMessage.Discarded())
                  .children("Discard"),
              ]
            : null,
        );
};

/** The workouts, `Rest` without one, or the state of their read. */
const todayContent = (
  h: Html.H<TodayMessage>,
  today: AsyncResult.AsyncResult<TodaySuggestionDocument, unknown>,
  { blocked, added }: AddState,
) => {
  const document = shownValue(today);
  if (document !== null) {
    return document.candidates.length === 0
      ? // The run that cannot be read can be on this day, so the day is no rest day.
        document.unreadableIds === undefined
        ? h.p.class("rr-muted", "rr-today-rest").children("Rest")
        : null
      : candidatesTable(h, document.candidates, { blocked: blocked || isOld(today), added });
  }
  return AsyncResult.isFailure(today)
    ? OfflineBanner(h, { key: "today", props: { loss: "list" } })
    : h.div
        .class("rr-plan-gap")
        .attr("aria-busy", "true")
        .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton"));
};

const answeredWith = (submissionId: number, answer: typeof ScheduleAnswer.Type): TodayMessage =>
  TodayMessage.Answered({ submissionId, answer });

/** Tells if no workout can be added now: a write is not settled, or the week does not show the added run yet. */
const isAddBlocked = (
  { write, added }: { readonly write: ScheduleWrite; readonly added: Added },
  date: string | null,
): boolean => write._tag !== "Idle" || (added._tag === "Waiting" && added.date === date);

/** Tells if a submission plans a workout on a day. */
const isForDay = ({ operations }: typeof Submission.Type, date: string | null): boolean =>
  Arr.every(operations, (operation) => operation.type === "put" && operation.run.date === date);

/** The added workout of a submission. */
const addedBy = ({ operations }: typeof Submission.Type): Added =>
  Option.match(Arr.head(operations), {
    onNone: () => Added.None(),
    onSome: (operation) =>
      operation.type === "put" && operation.run.source.type === "template"
        ? Added.Waiting({
            id: operation.id,
            date: operation.run.date,
            source: operation.run.source,
          })
        : Added.None(),
  });

/** The card of the workouts for today. */
export const TodayCard = Html.component({
  name: "TodayCard",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    now: Schema.NullOr(Schema.Finite),
    write: ScheduleWrite,
    submissions: Schema.Int,
    /** Also names the place that has the focus after an `Add`. */
    added: Added,
  }),
  message: TodayMessage,
  restore: (model) => ({ ...model, write: keptWrite(model.write) }),
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    week: {
      query: ListScheduledRuns,
      args: ({ props, model, queries }) => {
        const today = todayOf(model.now, queries.settings);
        return today === null ? undefined : { userId: props.userId, ...thisWeekRange(today) };
      },
    },
    today: {
      query: GetTodaySuggestion,
      args: ({ props, model, queries }) => {
        const date = todayOf(model.now, queries.settings);
        return date === null || hasRun(date, queries.week, shownRuns(queries.runs)) !== false
          ? undefined
          : { userId: props.userId, date };
      },
      // The workouts of yesterday do not fit today.
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({ now: null, write: ScheduleWrite.Idle(), submissions: 0, added: Added.None() }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      ClickedAdd: ($, { source }) => {
        const date = todayOf($.model.now, $.queries.settings);
        return date === null || isAddBlocked($.model, date)
          ? $.evolve({})
          : $.evolve({}).run(
              ReadClick.make().pipe(
                Command.map((click) => TodayMessage.NamedRun({ ...click, date, source })),
              ),
            );
      },
      NamedRun: ($, { id, now, date, source }) => {
        // The workout of a day that is over is not for the new day.
        if ($.model.write._tag === "Sending" || todayOf(now, $.queries.settings) !== date) {
          return $.evolve({ now: () => now });
        }
        const submission = {
          id: $.model.submissions + 1,
          visit: null,
          operations: [
            { type: "put" as const, id, run: { date, source, status: "planned" as const } },
          ],
        };
        return $.evolve({
          submissions: submission.id,
          write: () => ScheduleWrite.Sending({ submission }),
        }).run(sendSubmission($.props.userId, submission, answeredWith));
      },
      ClickedRetry: ($) =>
        $.evolve({}).run(
          ReadClick.make().pipe(Command.map(({ now }) => TodayMessage.Retried({ now }))),
        ),
      Retried: ($, { now }) => {
        const { write } = $.model;
        if (write._tag !== "Failed") {
          return $.evolve({});
        }
        return isForDay(write.submission, todayOf(now, $.queries.settings))
          ? $.evolve({ write: () => ScheduleWrite.Sending({ submission: write.submission }) }).run(
              sendSubmission($.props.userId, write.submission, answeredWith),
            )
          : $.evolve({ now: () => now, write: () => ScheduleWrite.Idle() });
      },
      Discarded: ($) =>
        $.evolve({ write: (now) => (now._tag === "Sending" ? now : ScheduleWrite.Idle()) }),
      Answered: ($, { submissionId, answer }) => {
        const before = $.model.write;
        const write = afterAnswer(before, submissionId, answer);
        return write._tag === "Idle" && before._tag === "Sending"
          ? $.evolve({ write: () => write, added: () => addedBy(before.submission) }).run(
              focusWhenLost(PLACE_REF),
            )
          : $.evolve({ write: () => write });
      },
      SettledByRead: ($) => $.evolve({ write: () => ScheduleWrite.Idle() }),
      ShownInWeek: ($) => $.evolve({ added: () => Added.Shown() }),
    },
    subscriptions: ({ model, queries }) => [
      model.added._tag === "Waiting" &&
        runWith(weekRuns(queries.week), model.added.id) !== null &&
        Subscription.make(
          "shown-in-week",
          Stream.sync(() => TodayMessage.ShownInWeek()),
        ),
      clockSubscription((now) => TodayMessage.ReadClock({ now })),
      AsyncResult.isSuccess(queries.week) &&
        isStored(model.write, weekRuns(queries.week)) &&
        Subscription.make(
          "settled-by-read",
          Stream.sync(() => TodayMessage.SettledByRead()),
        ),
    ],
    view: (h, { now, write, added }) => {
      const { settings, runs, week, today } = h.queries;
      const date = todayOf(now, settings);
      const busy = hasRun(date, week, shownRuns(runs));
      const state = {
        blocked: isAddBlocked({ write, added }, date) || Arr.some([week, runs], isOld),
        added,
      };
      return h.div
        .ref(PLACE_REF)
        .class("rr-today-place")
        .attrs({
          tabindex: "-1",
          role: "group",
          "aria-label": added._tag === "None" ? "Today" : "Added to today",
        })
        .children(
          // The week card shows a week that did not load.
          write._tag === "Idle" && isHidden(busy, week, runs)
            ? null
            : h.section
                .class("rr-card", "rr-today")
                .attr("aria-label", "Today")
                .children(
                  cardHeading(h, "Today"),
                  oldBanner(h, [today]),
                  unreadableNotice(h, "run", shownValue(today)?.unreadableIds),
                  todayContent(h, today, state),
                  failedAdd(h, write),
                ),
          unsavedChanges(h, h.props.shown && (write._tag === "Sending" || write._tag === "Failed")),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSettings.layer,
        ListRuns.layer,
        ListScheduledRuns.layer,
        GetTodaySuggestion.layer,
        WriteSchedule.layer,
      ),
    ),
  );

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
import * as Layer from "effect/Layer";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { runDay } from "../../days.ts";
import { numberText } from "../../format.ts";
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
  afterAnswer,
  isStored,
  keptWrite,
  MakeId,
  ScheduleAnswer,
  ScheduleWrite,
  sendSubmission,
  todayOf,
  writeFailure,
  WriteSchedule,
} from "../../scheduled.ts";
import { cardHeading, familyBadge, headCell, numberCell, oldBanner } from "../../view.ts";
import { thisWeekRange } from "./week.ts";

const TodayMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  ClickedAdd: { source: TemplateSource },
  NamedRun: { id: Schema.String, date: Schema.String, source: TemplateSource },
  Retried: {},
  Discarded: {},
  Answered: { submissionId: Schema.Int, answer: ScheduleAnswer },
  /** A read of the week holds the run of the failed write. */
  SettledByRead: {},
});

type TodayMessage = typeof TodayMessage.Type;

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

/** One workout: its family and name over its strip, the time, the load and the button. */
const candidateRow = (
  h: Html.H<TodayMessage>,
  { source, workout, totals }: WorkoutCandidate,
  index: number,
  blocked: boolean,
) =>
  h.tr.key(String(index)).children(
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
        .attrs({ type: "button", "aria-label": `Add ${workout.name}` })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(blocked)
        .on("click", TodayMessage.ClickedAdd({ source }))
        .children("Add"),
    ),
  );

const candidatesTable = (
  h: Html.H<TodayMessage>,
  candidates: ReadonlyArray<WorkoutCandidate>,
  blocked: boolean,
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
            Arr.map(candidates, (candidate, index) => candidateRow(h, candidate, index, blocked)),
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
                  .on("click", TodayMessage.Retried())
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
  blocked: boolean,
) => {
  const document = shownValue(today);
  if (document !== null) {
    return document.candidates.length === 0
      ? h.p.class("rr-muted", "rr-today-rest").children("Rest")
      : candidatesTable(h, document.candidates, blocked || isOld(today));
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

/** The card of the workouts for today. */
export const TodayCard = Html.component({
  name: "TodayCard",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    now: Schema.NullOr(Schema.Finite),
    write: ScheduleWrite,
    submissions: Schema.Int,
    /** `true` after the runner added a workout, for the name of the place that has the focus. */
    added: Schema.Boolean,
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
    init: () => ({ now: null, write: ScheduleWrite.Idle(), submissions: 0, added: false }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      ClickedAdd: ($, { source }) => {
        const date = todayOf($.model.now, $.queries.settings);
        return date === null || $.model.write._tag === "Sending"
          ? $.evolve({})
          : $.evolve({}).run(
              MakeId.make().pipe(Command.map((id) => TodayMessage.NamedRun({ id, date, source }))),
            );
      },
      NamedRun: ($, { id, date, source }) => {
        if ($.model.write._tag === "Sending") {
          return $.evolve({});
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
      Retried: ($) => {
        const { write } = $.model;
        return write._tag === "Failed"
          ? $.evolve({ write: () => ScheduleWrite.Sending({ submission: write.submission }) }).run(
              sendSubmission($.props.userId, write.submission, answeredWith),
            )
          : $.evolve({});
      },
      Discarded: ($) =>
        $.evolve({ write: (now) => (now._tag === "Sending" ? now : ScheduleWrite.Idle()) }),
      Answered: ($, { submissionId, answer }) => {
        const write = afterAnswer($.model.write, submissionId, answer);
        return write._tag === "Idle" && $.model.write._tag === "Sending"
          ? $.evolve({ write: () => write, added: true }).run(
              HtmlCommand.focus(PLACE_REF, () => Component.noop),
            )
          : $.evolve({ write: () => write });
      },
      SettledByRead: ($) => $.evolve({ write: () => ScheduleWrite.Idle() }),
    },
    subscriptions: ({ model, queries }) => [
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
      const busy = hasRun(todayOf(now, settings), week, shownRuns(runs));
      return h.div
        .ref(PLACE_REF)
        .class("rr-today-place")
        .attrs({ tabindex: "-1", role: "group", "aria-label": added ? "Added to today" : "Today" })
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
                  todayContent(h, today, write._tag !== "Idle" || Arr.some([week, runs], isOld)),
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

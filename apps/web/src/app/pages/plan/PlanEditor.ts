/**
 * The editor of a loaded plan. The plan page and the race page show it with
 * their own cards, and both send each change through the same write.
 */
import { TrainingPlan } from "@leveret/contract/Plan";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Subscription } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import { focusWhenLost } from "../../focus.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetPrediction,
  GetSettings,
  ListRoutes,
  ListScheduledRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { addDays, generatedRaceWeek } from "../../plan.ts";
import {
  isStoredPlan,
  onNewerPlan,
  type PlanSubmission,
  PlanWrite,
  planWriteLayer,
} from "../../planWrite.ts";
import { predictionGap } from "../../prediction.ts";
import { hasRaceLength } from "../../racePlan.ts";
import { todayOf } from "../../scheduled.ts";
import { unitOf } from "../../units.ts";
import { notRefreshed, oldBanner } from "../../view.ts";
import { keptWrite, afterAnswer } from "../../write.ts";
import { CpUpdateCard } from "./CpUpdateCard.ts";
import { GenerateCard } from "./GenerateCard.ts";
import {
  CONFLICT_REF,
  conflictCard,
  EDIT_GOAL_REF,
  GOAL_NAME_REF,
  goalCard,
  goalFormCard,
  type GoalMessage,
  type GoalView,
} from "./goalCard.ts";
import { goalFormOf, goalRaceOf } from "./goalForm.ts";
import {
  adaptSubmission,
  goalStep,
  isLocked,
  isUnsaved,
  PlanMessage,
  PlanModel,
  revisionOf,
  headerWrite,
  sendChange,
  shownPlan,
  type StoredPlan,
  withRaceLoad,
} from "./planEditorState.ts";
import { planHead, PlanSection } from "./planHead.ts";
import { racePart } from "./racePart.ts";
import { RACE_LINK_REF, raceRow } from "./raceRow.ts";
import { adaptCard, seasonCard } from "./seasonCard.ts";
import { TodayCard } from "./TodayCard.ts";
import { WeekTable } from "./WeekTable.ts";

/** The two versions of a plan that another device changed first. */
const conflictPart = (
  h: Html.H<PlanMessage>,
  write: PlanWrite,
  { saved, old }: StoredPlan,
  unit: DistanceUnit,
) =>
  write._tag === "Conflicted"
    ? conflictCard(
        h,
        {
          submission: write.submission,
          newer: saved,
          unit,
          canKeep: onNewerPlan(write.submission, saved) !== null,
          blocked: old,
        },
        { newer: PlanMessage.TookNewer(), mine: PlanMessage.KeptMine() },
      )
    : null;

/**
 * The season with the generation of the plan, which needs a stored goal race.
 * Nothing shows without a goal race and without weeks.
 */
const seasonPart = (
  h: Html.H<PlanMessage>,
  view: Parameters<typeof seasonCard>[1],
  { userId, saved, shown }: StoredPlan & { readonly userId: string; readonly shown: boolean },
  unit: DistanceUnit,
) => {
  const hasStoredGoal = (saved?.goalRace ?? null) !== null;
  const { blocked } = view;
  return hasStoredGoal || view.block.weeks.length > 0
    ? seasonCard(
        h,
        view,
        unit,
        hasStoredGoal
          ? GenerateCard(h, {
              key: `generate-${userId}`,
              props: { userId, saved, unit, blocked, shown },
            })
          : null,
      )
    : null;
};

/** The goal race with its prediction, or its open form. */
const goalPart = (h: Html.H<PlanMessage>, { form, write }: PlanModel, goal: GoalView) => {
  const sendGoal = (message: GoalMessage) => PlanMessage.Goal({ message });
  const { today, unit } = goal;
  return form === null
    ? goalCard(h, goal, sendGoal)
    : goalFormCard(
        h,
        {
          ...goal,
          race: form.race,
          form: form.fields,
          canStore:
            goalRaceOf(form.fields, form.race, today, unit) !== null &&
            !Equal.equals(form.fields, goalFormOf(form.race, unit)),
          isSending: write._tag === "Sending",
          failure: write._tag === "Failed" ? write.reason : null,
        },
        sendGoal,
      );
};

/** What the cards of both pages show. */
interface CardsView {
  readonly model: PlanModel;
  readonly props: StoredPlan & {
    readonly userId: string;
    readonly routeId: string | null;
    readonly templateId: string | null;
    readonly shown: boolean;
  };
  readonly goal: GoalView;
}

/** The cards of the plan page: the week, the season, the changes of the plan and the row of the goal race. */
const planCards = (
  h: Html.H<PlanMessage>,
  { model, props, goal }: CardsView,
  raceWeek: ScheduledRunListDocument | null,
) => {
  const { userId, saved, old, shown, routeId, templateId } = props;
  const { undo, ...shownContent } = shownPlan(model, saved);
  const block = withRaceLoad(shownContent.block, saved, raceWeek);
  const view = {
    block,
    goalRace: goal.race,
    today: goal.today,
    draft: model.draft,
    undo,
    blocked: isLocked(model, old),
  };
  return [
    TodayCard(h, { key: `today-${userId}`, props: { userId, shown } }),
    WeekTable(h, {
      key: `week-${userId}`,
      props: { userId, weeks: block.weeks, routeId, templateId, shown },
    }),
    seasonPart(h, view, props, goal.unit),
    h.div
      .key("bottom")
      .class("rr-plan-bottom")
      .children(
        block.weeks.length === 0
          ? null
          : adaptCard(h, view, (message) => PlanMessage.Adapt({ message })),
        CpUpdateCard(h, { key: `cp-update-${userId}`, props: { userId } }),
      ),
    raceRow(h, goal),
  ];
};

/** The arguments of a read that only the race page needs. */
const raceReadArgs = ({
  props,
}: {
  readonly props: { readonly userId: string; readonly section: PlanSection };
}) => (props.section === "race" ? { userId: props.userId } : undefined);

/** The control that opens the goal: its button on the race page, and the link to that page on the plan page. */
const focusGoal = (section: PlanSection) =>
  section === "race"
    ? HtmlCommand.focus(EDIT_GOAL_REF, () => Component.noop)
    : HtmlCommand.focus(RACE_LINK_REF, () => Component.noop);

/**
 * The editor of a loaded plan. The plan page has the week, the season, the
 * changes of the plan and a row of the goal race. The race page has the goal
 * race with its prediction and the splits.
 * Each change
 * goes to the server as one submission with the revision of the plan that it
 * starts from. No other change starts while one is open. The block weeks are
 * the current weeks: an adaptation is applied to them once.
 */
export const PlanEditor = Html.component({
  name: "PlanEditor",
  props: Schema.Struct({
    userId: Schema.String,
    section: PlanSection,
    saved: Schema.NullOr(TrainingPlan),
    old: Schema.Boolean,
    routeId: Schema.NullOr(Schema.String),
    /** The template of the run to plan, or `null`. */
    templateId: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: PlanModel,
  message: PlanMessage,
  restore: (model) => ({ ...model, write: keptWrite(model.write) }),
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    prediction: { query: GetPrediction, args: userQueryArgs },
    fitness: { query: GetFitness, args: raceReadArgs },
    routes: { query: ListRoutes, args: raceReadArgs },
    /** The runs of the race day, when a route can be the course. One of them can have that route. */
    raceDay: {
      query: ListScheduledRuns,
      args: ({ props, queries }) => {
        const race = props.saved?.goalRace ?? null;
        const routes = shownValue(queries.routes)?.routes ?? [];
        return props.section === "plan" ||
          race === null ||
          !Arr.some(routes, (route) => hasRaceLength(race, route))
          ? undefined
          : { userId: props.userId, from: race.date, to: race.date };
      },
    },
    raceWeek: {
      query: ListScheduledRuns,
      args: ({ props }) => {
        const week = generatedRaceWeek(props.saved);
        return props.section === "race" || week === null
          ? undefined
          : { userId: props.userId, from: week.startDate, to: addDays(week.startDate, 6) };
      },
    },
  },
})
  .make({
    init: () => ({
      now: null,
      form: null,
      write: PlanWrite.Idle(),
      submissions: 0,
      undo: { revision: null, blocks: [] },
      draft: { kind: "vacation", week: null, previewing: false },
      racesOpen: false,
    }),
    update: {
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      Goal: ($, { message }) => {
        const { settings } = $.queries;
        const step = goalStep(
          $.model,
          $.props,
          { today: todayOf($.model.now, settings), unit: unitOf(settings) },
          message,
        );
        switch (step._tag) {
          case "None":
            return $.evolve({});
          case "Toggled":
            return $.evolve({ racesOpen: !$.model.racesOpen });
          case "Opened":
            return $.evolve({ form: () => step.form }).run(
              HtmlCommand.focus(GOAL_NAME_REF, () => Component.noop),
            );
          case "Closed":
            return $.evolve({ form: () => null, write: () => PlanWrite.Idle() }).run(
              HtmlCommand.focus(EDIT_GOAL_REF, () => Component.noop),
            );
          case "Edited":
            return $.evolve({ form: () => step.form, write: () => PlanWrite.Idle() });
          case "Sent":
            return $.evolve({
              submissions: step.submission.id,
              write: () => PlanWrite.Sending({ submission: step.submission }),
            }).run(sendChange($.props.userId, step.submission));
        }
      },
      Adapt: ($, { message }) => {
        const { draft } = $.model;
        const { saved, userId, old } = $.props;
        switch (message._tag) {
          case "ChoseKind":
            return $.evolve({ draft: { ...draft, kind: message.kind, previewing: false } });
          case "ChoseWeek":
            return $.evolve({ draft: { ...draft, week: message.week, previewing: false } });
          case "Previewed":
            return $.evolve({ draft: { ...draft, previewing: true } });
          case "Discarded":
            return $.evolve({ draft: { ...draft, previewing: false } });
          default: {
            const today = todayOf($.model.now, $.queries.settings);
            const next = isLocked($.model, old)
              ? null
              : adaptSubmission($.model, saved, today, message);
            if (next === null) {
              return $.evolve({});
            }
            const submission: PlanSubmission = {
              ...next,
              id: $.model.submissions + 1,
              baseRevision: revisionOf(saved),
            };
            return $.evolve({
              draft: { ...draft, previewing: false },
              submissions: submission.id,
              write: () => PlanWrite.Sending({ submission }),
            }).run(sendChange(userId, submission));
          }
        }
      },
      Retried: ($) => {
        const { write } = $.model;
        return write._tag === "Failed"
          ? $.evolve({ write: () => PlanWrite.Sending({ submission: write.submission }) }).run(
              sendChange($.props.userId, write.submission),
            )
          : $.evolve({});
      },
      Discarded: ($) =>
        $.model.write._tag === "Failed"
          ? $.evolve({ write: () => PlanWrite.Idle() })
          : $.evolve({}),
      TookNewer: ($) =>
        $.model.write._tag === "Conflicted" && !$.props.old
          ? $.evolve({ write: () => PlanWrite.Idle() }).run(focusGoal($.props.section))
          : $.evolve({}),
      KeptMine: ($) => {
        const { write } = $.model;
        const { saved, userId, old } = $.props;
        const next =
          write._tag === "Conflicted" && !old ? onNewerPlan(write.submission, saved) : null;
        if (write._tag !== "Conflicted" || next === null) {
          return $.evolve({});
        }
        const submission: PlanSubmission = {
          ...next,
          change: write.submission.change,
          id: $.model.submissions + 1,
          baseRevision: revisionOf(saved),
        };
        return $.evolve({
          submissions: submission.id,
          write: () => PlanWrite.Sending({ submission }),
        }).run(sendChange(userId, submission));
      },
      Answered: ($, { submissionId, answer }) => {
        const before = $.model.write;
        const write = afterAnswer(before, submissionId, answer);
        if (write === before || before._tag !== "Sending") {
          return $.evolve({});
        }
        const hadForm = $.model.form !== null;
        if (answer._tag === "Written") {
          const next = $.evolve({
            write: () => write,
            form: () => null,
            undo: {
              revision: revisionOf(answer.document.plan),
              blocks: before.submission.undo,
            },
          });
          return hadForm ? next.run(focusWhenLost(EDIT_GOAL_REF)) : next;
        }
        return write._tag === "Conflicted"
          ? $.evolve({ write: () => write, form: () => null }).run(focusWhenLost(CONFLICT_REF))
          : $.evolve({ write: () => write });
      },
      SettledByRead: ($) => {
        const { write } = $.model;
        return write._tag === "Failed" || write._tag === "Conflicted"
          ? $.evolve({
              write: () => PlanWrite.Idle(),
              form: () => null,
              undo: { revision: revisionOf($.props.saved), blocks: write.submission.undo },
            })
          : $.evolve({});
      },
    },
    subscriptions: ({ model, props }) => [
      clockSubscription((now) => PlanMessage.ReadClock({ now })),
      headerWrite(props.userId, model.write, props.saved),
      !props.old &&
        isStoredPlan(model.write, props.saved) &&
        Subscription.make(
          "settled-by-read",
          Stream.sync(() => PlanMessage.SettledByRead()),
        ),
    ],
    view: (h, model) => {
      const { section, saved, old, shown } = h.props;
      const { settings, prediction, fitness, raceWeek } = h.queries;
      const unit = unitOf(settings);
      const goal: GoalView = {
        race: shownPlan(model, saved).goalRace,
        document: shownValue(prediction),
        gap: predictionGap(prediction),
        unit,
        today: todayOf(model.now, settings),
        blocked: old || model.write._tag !== "Idle",
        racesOpen: model.racesOpen,
      };
      return h.div
        .class("rr-plan")
        .children(
          planHead(h, section, model, saved !== null),
          old ? notRefreshed(h) : oldBanner(h, [settings, prediction, fitness]),
          conflictPart(h, model.write, h.props, unit),
          section === "plan"
            ? planCards(h, { model, props: h.props, goal }, shownValue(raceWeek))
            : [
                goalPart(h, model, goal),
                goal.race === null
                  ? null
                  : racePart(h, goal.race, goal, shownSettings(settings), h.queries),
              ],
          unsavedChanges(h, shown && isUnsaved(model, unit)),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSettings.layer,
        GetPrediction.layer,
        GetFitness.layer,
        ListRoutes.layer,
        ListScheduledRuns.layer,
        planWriteLayer,
      ),
    ),
  );

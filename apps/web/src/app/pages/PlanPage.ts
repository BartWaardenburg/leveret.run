import { GoalRace, TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { RouteListDocument } from "@leveret/contract/Routes";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { clockSubscription } from "../clock.ts";
import { focusWhenLost } from "../focus.ts";
import { unsavedChanges } from "../leaveGuard.ts";
import {
  GetFitness,
  GetPlan,
  GetPrediction,
  GetSettings,
  isOld,
  ListRoutes,
  ListScheduledRuns,
  shownValue,
  userQueryArgs,
  shownSettings,
} from "../leveret.ts";
import {
  addDays,
  generatedRaceWeek,
  type PlanBlock,
  withAdaptation,
  withoutAdaptation,
  withWeekLoad,
} from "../plan.ts";
import { showPlanSave } from "../planSave.ts";
import {
  contentOf,
  isStoredPlan,
  onNewerPlan,
  PlanAnswer,
  PlanBlockSchema,
  planChange,
  type PlanSubmission,
  PlanWrite,
  planWriteLayer,
  sendPlan,
} from "../planWrite.ts";
import { afterAnswer, keptWrite } from "../write.ts";
import { finite } from "../format.ts";
import { predictionFor, predictionGap } from "../prediction.ts";
import { hasRaceLength, type RaceCourse, raceCourse, type RaceModel } from "../racePlan.ts";
import { plannedLoadOf, todayOf } from "../scheduled.ts";
import { powerDisplayOf, unitOf } from "../units.ts";
import { ariaFlag, loading, notRefreshed, oldBanner, pageHeading, readFailure } from "../view.ts";
import { CpUpdateCard } from "./plan/CpUpdateCard.ts";
import { GenerateCard } from "./plan/GenerateCard.ts";
import {
  CONFLICT_REF,
  conflictCard,
  EDIT_GOAL_REF,
  GOAL_NAME_REF,
  goalCard,
  goalFormCard,
  GoalMessage,
} from "./plan/goalCard.ts";
import { GoalForm, goalFormOf, goalRaceOf } from "./plan/goalForm.ts";
import { adaptCard, AdaptDraft, AdaptMessage, proposalOf, seasonCard } from "./plan/seasonCard.ts";
import { raceCard } from "./plan/raceCard.ts";
import { TodayCard } from "./plan/TodayCard.ts";
import { WeekTable } from "./plan/WeekTable.ts";

/**
 * The open form of the goal race. `race` and `revision` are the goal and the
 * plan as the form opened, so a plan that changes behind the form is a
 * conflict and never a silent overwrite.
 */
const OpenForm = Schema.Struct({
  race: Schema.NullOr(GoalRace),
  revision: Schema.NullOr(Schema.Int),
  fields: GoalForm,
});

type OpenForm = typeof OpenForm.Type;

const PlanModel = Schema.Struct({
  now: Schema.NullOr(Schema.Finite),
  form: Schema.NullOr(OpenForm),
  write: PlanWrite,
  /** The number of the last submission. */
  submissions: Schema.Int,
  /** The blocks before each adaptation of this visit. They belong to one revision of the plan. */
  undo: Schema.Struct({
    revision: Schema.NullOr(Schema.Int),
    blocks: Schema.Array(PlanBlockSchema),
  }),
  draft: AdaptDraft,
  racesOpen: Schema.Boolean,
});

type PlanModel = typeof PlanModel.Type;

const PlanMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
  Goal: { message: GoalMessage },
  Adapt: { message: AdaptMessage },
  Retried: {},
  Discarded: {},
  TookNewer: {},
  KeptMine: {},
  Answered: { submissionId: Schema.Int, answer: PlanAnswer },
  /** A read of the plan holds the result of the open write. */
  SettledByRead: {},
});

type PlanMessage = typeof PlanMessage.Type;

/** The revision of a stored plan, or `null` without one. */
const revisionOf = (plan: TrainingPlan | null): number | null => plan?.revision ?? null;

/** The blocks that `Undo` can restore: none after another write changed the plan. */
const undoOf = ({ undo }: PlanModel, saved: TrainingPlan | null): ReadonlyArray<PlanBlock> =>
  undo.revision === revisionOf(saved) ? undo.blocks : [];

/** What the cards show: the open write of the runner, else the stored plan. */
const shownPlan = (
  model: PlanModel,
  saved: TrainingPlan | null,
): Pick<PlanSubmission, "goalRace" | "block" | "undo"> =>
  model.write._tag === "Sending" || model.write._tag === "Failed"
    ? model.write.submission
    : { ...contentOf(saved), undo: undoOf(model, saved) };

/**
 * The block with the load of the runs before the race in the race week of a
 * generated plan. Without the runs of that week, its budget stays.
 */
const withRaceLoad = (
  block: PlanBlock,
  saved: TrainingPlan | null,
  raceWeek: ScheduledRunListDocument | null,
): PlanBlock => {
  const week = generatedRaceWeek(saved);
  return week === null || raceWeek === null
    ? block
    : withWeekLoad(block, week.startDate, plannedLoadOf(raceWeek.runs));
};

/** The form after a change of a field, or `null` for a message that changes none. */
const editedFields = (fields: GoalForm, message: GoalMessage): GoalForm | null => {
  switch (message._tag) {
    case "TypedName":
      return { ...fields, name: message.name };
    case "ChoseDistance":
      return { ...fields, distance: message.distance };
    case "TypedLength":
      return { ...fields, length: message.length };
    case "ChoseDate":
      return { ...fields, date: message.date };
    case "TypedTime":
      return { ...fields, time: message.time };
    default:
      return null;
  }
};

/** Tells if the page holds something that the server does not have. */
const isUnsaved = ({ form, write }: PlanModel, unit: DistanceUnit): boolean =>
  write._tag !== "Idle" ||
  (form !== null && !Equal.equals(form.fields, goalFormOf(form.race, unit)));

/** Tells if no other change of the plan can start. An open form holds a draft that a change would drop. */
const isLocked = ({ form, write }: PlanModel, old: boolean): boolean =>
  old || form !== null || write._tag !== "Idle";

/** The change and the content of a new submission. */
type NewSubmission = Pick<PlanSubmission, "change" | "goalRace" | "block" | "undo">;

/** The submission of a message of the adapt card, or `null` for a message that writes nothing. */
const adaptSubmission = (
  model: PlanModel,
  saved: TrainingPlan | null,
  today: string | null,
  message: AdaptMessage,
): NewSubmission | null => {
  const { goalRace, block } = contentOf(saved);
  const undo = undoOf(model, saved);
  switch (message._tag) {
    case "Applied": {
      const adaptation = proposalOf({
        block,
        goalRace,
        today,
        draft: model.draft,
        undo,
        blocked: false,
      });
      return adaptation === null
        ? null
        : {
            change: planChange.Adapted({ adaptation }),
            goalRace,
            block: withAdaptation(block, adaptation),
            undo: [...undo, block],
          };
    }
    case "Removed": {
      const edit = withoutAdaptation({ block, history: undo }, message.index);
      return edit === null
        ? null
        : { change: planChange.Removed(), goalRace, block: edit.block, undo: edit.history };
    }
    case "Undid": {
      const [before] = undo;
      return before === undefined
        ? null
        : { change: planChange.Removed(), goalRace, block: before, undo: [] };
    }
    default:
      return null;
  }
};

/** The write status in the page head: stored, on its way, or a failure with its choices. */
const writeStatus = (h: Html.H<PlanMessage>, { write, form }: PlanModel, hasPlan: boolean) => {
  if (write._tag === "Failed" && form === null) {
    const action = (text: string, message: PlanMessage) =>
      h.button
        .key(text)
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", message)
        .children(text);
    return h.div
      .class("rr-plan-status")
      .attr("data-save", "failed")
      .children(
        h.p.attr("role", "alert").class("rr-alert").children(`Plan not saved. ${write.reason}`),
        action("Retry", PlanMessage.Retried()),
        action("Discard", PlanMessage.Discarded()),
      );
  }
  const isSending = write._tag === "Sending";
  const isStored = write._tag === "Idle" && hasPlan;
  return h.div
    .class("rr-plan-status")
    .attr("data-save", isSending ? "saving" : isStored ? "saved" : "none")
    .children(
      h.p
        .attrs({ role: "status", "aria-busy": ariaFlag(isSending) })
        .class("rr-status")
        .children(
          isStored ? icon(h, "check", 14) : null,
          isSending ? "Saving" : isStored ? "Saved" : "",
        ),
    );
};

const send = (userId: string, submission: PlanSubmission) =>
  sendPlan(userId, submission, (submissionId, answer) =>
    PlanMessage.Answered({ submissionId, answer }),
  );

/**
 * The state of the write as the ribbon shows it, with a key that names it. A
 * conflict shows the goal race of the stored plan, as the page does.
 */
const ribbonWrite = (userId: string, write: PlanWrite, saved: TrainingPlan | null) =>
  write._tag === "Idle"
    ? false
    : showPlanSave(userId, `${write._tag}-${write.submission.id}-${revisionOf(saved)}`, {
        kind: write._tag === "Sending" ? "saving" : "failed",
        goalRace:
          write._tag === "Conflicted" ? (saved?.goalRace ?? null) : write.submission.goalRace,
      });

/** What a message of the goal card does. */
type GoalStep =
  | { readonly _tag: "None" | "Toggled" | "Closed" }
  | { readonly _tag: "Opened" | "Edited"; readonly form: OpenForm }
  | { readonly _tag: "Sent"; readonly submission: PlanSubmission };

const NO_STEP: GoalStep = { _tag: "None" };

/** The stored plan of the editor. `old` tells that its last read failed. */
interface StoredPlan {
  readonly saved: TrainingPlan | null;
  readonly old: boolean;
}

/** The day and the unit that the fields of the form use. */
interface FormContext {
  readonly today: string | null;
  readonly unit: DistanceUnit;
}

/** The submission of an open form: the failed one again, or a new one. `null` when it cannot go. */
const formSubmission = (
  model: PlanModel,
  form: OpenForm,
  { saved, old }: StoredPlan,
  { today, unit }: FormContext,
  message: GoalMessage,
): PlanSubmission | null => {
  const isDelete = message._tag === "Deleted";
  if (model.write._tag === "Failed") {
    return message._tag === "Stored" ? model.write.submission : null;
  }
  const goalRace = isDelete ? null : goalRaceOf(form.fields, form.race, today, unit);
  return old || (goalRace === null && !isDelete)
    ? null
    : {
        id: model.submissions + 1,
        change: planChange.Goal(),
        goalRace,
        block: contentOf(saved).block,
        baseRevision: form.revision,
        undo: undoOf(model, saved),
      };
};

/** The step of a message while the form is open. */
const formStep = (
  model: PlanModel,
  form: OpenForm,
  stored: StoredPlan,
  context: FormContext,
  message: GoalMessage,
): GoalStep => {
  if (message._tag === "Closed") {
    return { _tag: "Closed" };
  }
  const fields = editedFields(form.fields, message);
  if (fields !== null) {
    return { _tag: "Edited", form: { ...form, fields } };
  }
  const submission = formSubmission(model, form, stored, context, message);
  return submission === null ? NO_STEP : { _tag: "Sent", submission };
};

/** Opens the form with the stored goal race. An open form or write, or an old plan, keeps it closed. */
const openStep = (
  { form, write }: PlanModel,
  { saved, old }: StoredPlan,
  unit: DistanceUnit,
): GoalStep => {
  const race = saved?.goalRace ?? null;
  return form !== null || write._tag !== "Idle" || old
    ? NO_STEP
    : {
        _tag: "Opened",
        form: { race, revision: revisionOf(saved), fields: goalFormOf(race, unit) },
      };
};

/** The step of a message of the goal card. An open write or a conflict locks the form. */
const goalStep = (
  model: PlanModel,
  stored: StoredPlan,
  context: FormContext,
  message: GoalMessage,
): GoalStep => {
  const { form, write } = model;
  if (message._tag === "ToggledRaces") {
    return { _tag: "Toggled" };
  }
  if (message._tag === "Opened") {
    return openStep(model, stored, context.unit);
  }
  return form === null || write._tag === "Sending" || write._tag === "Conflicted"
    ? NO_STEP
    : formStep(model, form, stored, context, message);
};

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

/**
 * What the model knows about the runner in a race, or `null` without a CP or a
 * prediction. The W' belongs to the fitted CP. A manual CP can be on the scale
 * of another power source, so it has no W', as on the phone.
 */
const raceModelOf = (
  race: GoalRace,
  document: PredictionDocument | null,
  fitness: FitnessReportDocument | null,
): RaceModel | null => {
  const prediction = predictionFor(document, race.distanceKm * 1000);
  const cpWatts = document?.cpWatts ?? null;
  return prediction === null || cpWatts === null
    ? null
    : {
        cpWatts,
        prediction,
        wPrimeJoules: isFitted(document) ? finite(fitness?.latestWPrimeJoules) : null,
      };
};

/** Tells if the CP of a prediction comes from the fit, which also gives the W'. */
const isFitted = (document: PredictionDocument | null): boolean => document?.cpSource === "fitted";

/**
 * Why the W' of the race plan is not there yet, or `null` when it is known,
 * when the fit gives none, and when the CP has none.
 */
const balanceGap = (
  document: PredictionDocument | null,
  fitness: RaceReads["fitness"],
): "loading" | "failed" | null => {
  if (!isFitted(document) || shownValue(fitness) !== null) {
    return null;
  }
  return AsyncResult.isFailure(fitness) ? "failed" : "loading";
};

/** The reads that only the race plan uses. */
interface RaceReads {
  readonly fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>;
  readonly raceDay: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;
  readonly routes: AsyncResult.AsyncResult<RouteListDocument, unknown>;
}

/** The course of the race, or `null` while a list has not loaded. */
const courseOf = (race: GoalRace, { raceDay, routes }: RaceReads): RaceCourse | null => {
  const day = shownValue(raceDay);
  const saved = shownValue(routes);
  return day === null || saved === null ? null : raceCourse(race, day.runs, saved.routes);
};

/** The race plan of the goal race. */
const racePart = (
  h: Html.H<PlanMessage>,
  race: GoalRace,
  { document, gap, unit }: Pick<Parameters<typeof goalCard>[1], "document" | "gap" | "unit">,
  settings: UserSettings | null,
  reads: RaceReads,
) =>
  raceCard(h, {
    race,
    model: raceModelOf(race, document, shownValue(reads.fitness)),
    gap,
    balanceGap: balanceGap(document, reads.fitness),
    course: courseOf(race, reads),
    unit,
    display: powerDisplayOf(settings, document?.cpWatts ?? null),
  });

/** The goal race with its prediction, or its open form. */
const goalPart = (
  h: Html.H<PlanMessage>,
  { form, write }: PlanModel,
  goal: Parameters<typeof goalCard>[1],
) => {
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

/**
 * The editor of a loaded plan: the week, the goal race with its prediction,
 * the season, the changes of the plan and the splits of the race. Each change
 * goes to the server as one submission with the revision of the plan that it
 * starts from. No other change starts while one is open. The block weeks are
 * the current weeks: an adaptation is applied to them once.
 */
const PlanEditor = Html.component({
  name: "PlanEditor",
  props: Schema.Struct({
    userId: Schema.String,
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
    fitness: { query: GetFitness, args: userQueryArgs },
    routes: { query: ListRoutes, args: userQueryArgs },
    /** The runs of the race day, when a route can be the course. One of them can have that route. */
    raceDay: {
      query: ListScheduledRuns,
      args: ({ props, queries }) => {
        const race = props.saved?.goalRace ?? null;
        const routes = shownValue(queries.routes)?.routes ?? [];
        return race === null || !Arr.some(routes, (route) => hasRaceLength(race, route))
          ? undefined
          : { userId: props.userId, from: race.date, to: race.date };
      },
    },
    raceWeek: {
      query: ListScheduledRuns,
      args: ({ props }) => {
        const week = generatedRaceWeek(props.saved);
        return week === null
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
            }).run(send($.props.userId, step.submission));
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
            }).run(send(userId, submission));
          }
        }
      },
      Retried: ($) => {
        const { write } = $.model;
        return write._tag === "Failed"
          ? $.evolve({ write: () => PlanWrite.Sending({ submission: write.submission }) }).run(
              send($.props.userId, write.submission),
            )
          : $.evolve({});
      },
      Discarded: ($) =>
        $.model.write._tag === "Failed"
          ? $.evolve({ write: () => PlanWrite.Idle() })
          : $.evolve({}),
      TookNewer: ($) =>
        $.model.write._tag === "Conflicted" && !$.props.old
          ? $.evolve({ write: () => PlanWrite.Idle() }).run(
              HtmlCommand.focus(EDIT_GOAL_REF, () => Component.noop),
            )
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
        }).run(send(userId, submission));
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
      ribbonWrite(props.userId, model.write, props.saved),
      !props.old &&
        isStoredPlan(model.write, props.saved) &&
        Subscription.make(
          "settled-by-read",
          Stream.sync(() => PlanMessage.SettledByRead()),
        ),
    ],
    view: (h, model) => {
      const { userId, saved, old, shown } = h.props;
      const { settings, prediction, fitness } = h.queries;
      const { write } = model;
      const unit = unitOf(settings);
      const today = todayOf(model.now, settings);
      const document = shownValue(prediction);
      const { goalRace, undo, ...shownContent } = shownPlan(model, saved);
      const block = withRaceLoad(shownContent.block, saved, shownValue(h.queries.raceWeek));
      const blocked = old || write._tag !== "Idle";
      const view = {
        block,
        goalRace,
        today,
        draft: model.draft,
        undo,
        blocked: isLocked(model, old),
      };
      const goal = {
        race: goalRace,
        document,
        gap: predictionGap(prediction),
        unit,
        today,
        blocked,
        racesOpen: model.racesOpen,
      };
      return h.div.class("rr-plan").children(
        h.div
          .class("rr-page-head")
          .children(
            pageHeading(h, "Training plan"),
            h.div.class("rr-plan-actions").children(writeStatus(h, model, saved !== null)),
          ),
        old ? notRefreshed(h) : oldBanner(h, [settings, prediction, fitness]),
        conflictPart(h, write, h.props, unit),
        TodayCard(h, { key: `today-${userId}`, props: { userId, shown } }),
        WeekTable(h, {
          key: `week-${userId}`,
          props: {
            userId,
            weeks: block.weeks,
            routeId: h.props.routeId,
            templateId: h.props.templateId,
            shown,
          },
        }),
        goalPart(h, model, goal),
        seasonPart(h, view, h.props, unit),
        h.div
          .class("rr-plan-bottom")
          .children(
            block.weeks.length === 0
              ? null
              : adaptCard(h, view, (message) => PlanMessage.Adapt({ message })),
            CpUpdateCard(h, { key: `cp-update-${userId}`, props: { userId } }),
          ),
        goalRace === null ? null : racePart(h, goalRace, goal, shownSettings(settings), h.queries),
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

/**
 * The training plan page. It loads the stored plan with `GET /plan`, then
 * shows the plan editor. A failed load after a good one keeps the editor, so
 * a failed refresh never drops a form or an open write.
 */
export const PlanPage = Html.component({
  name: "PlanPage",
  props: Schema.Struct({
    userId: Schema.String,
    /** The route of the run to plan, or `null`. */
    routeId: Schema.NullOr(Schema.String),
    /** The template of the run to plan, or `null`. */
    templateId: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { plan: { query: GetPlan, args: userQueryArgs } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Plan")],
    view: (h) =>
      h.section.class("rr-page").children(
        Option.match(AsyncResult.value(h.queries.plan), {
          onSome: (document) =>
            PlanEditor(h, {
              key: `plan-${h.props.userId}`,
              props: {
                userId: h.props.userId,
                saved: document.plan,
                old: isOld(h.queries.plan),
                routeId: h.props.routeId,
                templateId: h.props.templateId,
                shown: h.props.shown,
              },
            }),
          onNone: () => [
            pageHeading(h, "Training plan"),
            AsyncResult.match(h.queries.plan, {
              onInitial: () => loading(h),
              onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
              onSuccess: () => loading(h),
            }),
          ],
        }),
      ),
  })
  .pipe(Component.provide(GetPlan.layer));

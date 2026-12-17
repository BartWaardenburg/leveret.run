import {
  GoalRace,
  PlanAdaptation,
  PlanAdaptationKind,
  PlanBlockWeek,
  TrainingPlan,
  TrainingPlanDocument,
} from "@leveret/contract/Plan";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { icon } from "@leveret/ui/components/icons";
import { rangeBar } from "@leveret/ui/components/InstrumentMarks";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "../criticalPower.ts";
import { clockText, numberText, paceSecPerKm } from "../format.ts";
import {
  GetFitness,
  GetPlan,
  GetSettings,
  LeveretClient,
  ListRuns,
  PlanTag,
  userQueryArgs,
  writeFailureText,
} from "../leveret.ts";
import {
  activeWeekNumber,
  ADAPTATION_NAMES,
  firstNewAdaptation,
  firstWeekStart,
  goalRaceWith,
  isoDateOf,
  mondayOf,
  newAdaptation,
  parseGoalClock,
  PHASE_NAMES,
  type PlanBlock,
  planDiff,
  planRequest,
  predictRace,
  RACE_METRES,
  RACE_NAMES,
  type RaceDistance,
  raceDistanceOf,
  type RacePrediction,
  raceSplits,
  seasonOf,
  type SeasonPhase,
  type SeasonWeek,
  starterWeeks,
  weekOfDate,
  weekStart,
  withAdaptation,
  withoutAdaptation,
} from "../plan.ts";
import {
  ariaFlag,
  cardHeading,
  headCell,
  loading,
  numberCell,
  pageHeading,
  readFailure,
} from "../view.ts";

const RaceDistanceSchema = Schema.Literals(["5k", "10k", "half", "marathon"]);
const AdaptationSchema = PlanAdaptationKind;

/** The result of the last save of the plan: nothing to report, saved, or failed. */
const SaveState = Schema.Literals(["idle", "saved", "failed"]);

type SaveState = typeof SaveState.Type;

/** The block weeks and the adaptations of a plan. */
const PlanBlockSchema = Schema.Struct({
  weeks: Schema.Array(PlanBlockWeek),
  adaptations: Schema.Array(PlanAdaptation),
});

/**
 * The plan editor state. `goalRace` is the goal that a save sends: the goal
 * time field changes it only with a valid time. `block` holds the current
 * block weeks and adaptations. A `null` block is the starter season, which
 * follows the fitness until the first save. `history` holds the block before
 * each adaptation of this visit, so Remove and Undo restore the weeks.
 * `startDate` is the Monday of week 1. It is `null` until the clock gives
 * the start of a starter season.
 */
const PlanModel = Schema.Struct({
  distance: RaceDistanceSchema,
  goal: Schema.String,
  goalRace: Schema.NullOr(GoalRace),
  goalInvalid: Schema.Boolean,
  startDate: Schema.NullOr(Schema.String),
  todayDate: Schema.NullOr(Schema.String),
  block: Schema.NullOr(PlanBlockSchema),
  history: Schema.Array(PlanBlockSchema),
  changeKind: AdaptationSchema,
  changeWeek: Schema.Int,
  previewing: Schema.Boolean,
  saving: Schema.Int,
  saveState: SaveState,
  saveFailure: Schema.NullOr(Schema.String),
});

type PlanModel = typeof PlanModel.Type;

const PlanMessage = UiSchema.TaggedEnum({
  StartedSeason: { startDate: Schema.String, todayDate: Schema.String },
  ChoseDistance: { value: Schema.String },
  UpdatedGoal: { text: Schema.String },
  CommittedGoal: {},
  ChoseChangeKind: { value: Schema.String },
  ChoseChangeWeek: { value: Schema.String },
  PreviewedChange: {},
  AppliedChange: {},
  DiscardedChange: {},
  RemovedChange: { index: Schema.Int },
  UndidChanges: {},
  RetriedSave: {},
  SavedPlan: { document: TrainingPlanDocument },
  FailedPlan: { reason: Schema.String },
});

type PlanMessage = typeof PlanMessage.Type;

/**
 * Saves the whole plan with `PUT /plan`. The saves run one after the other,
 * so the API keeps the last change of the runner. The save does not touch
 * the query cache: `StorePlan` writes the saved plan after a success. A
 * failed save leaves the cache as it is, so the page keeps the editor with
 * the draft and its Retry button.
 */
class PutPlan extends Command.Service<PutPlan>()("leveret/PutPlan", {
  args: {
    userId: Schema.String,
    goalRace: Schema.NullOr(GoalRace),
    block: PlanBlockSchema,
  },
  success: PlanMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ goalRace, block }) =>
        client.plan.put({ payload: planRequest(goalRace, block) }).pipe(
          Effect.match({
            onSuccess: (document) => PlanMessage.SavedPlan({ document }),
            onFailure: (error) => PlanMessage.FailedPlan({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Writes a plan that `PUT /plan` saved into the query cache, so the plan
 * page shows it after a navigation. The editor runs it only after a
 * successful save, so a failed save never invalidates the plan.
 */
class StorePlan extends Command.Service<StorePlan>()("leveret/StorePlan", {
  args: { userId: Schema.String, document: TrainingPlanDocument },
  mode: "queue",
  invalidates: () => [PlanTag],
  writes: (_, { userId, document }) => [GetPlan.set({ userId }, document)],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** Gives the start of a starter season and today's UTC date. */
const StartSeason = Command.make("leveret/StartSeason", {}, () =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) =>
      PlanMessage.StartedSeason({ startDate: mondayOf(now), todayDate: isoDateOf(now) }),
    ),
  ),
);

/** The fitness of the latest day of a report, or `null`. */
const latestFitness = (fitness: FitnessReportDocument | null): number | null => {
  const latest = fitness === null ? null : Option.getOrNull(Arr.last(fitness.series));
  return latest === null ? null : latest.fitness;
};

/** The fitness of a loaded report, or `null`. */
const fitnessOf = (fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>) =>
  latestFitness(AsyncResult.isSuccess(fitness) ? fitness.value : null);

/**
 * The current block of a model: the held block, or the starter season from
 * the fitness. Without a start date, `null`.
 */
const currentBlock = (model: PlanModel, fitness: number | null): PlanBlock | null => {
  if (model.block !== null) {
    return model.block;
  }
  return model.startDate === null
    ? null
    : { weeks: starterWeeks(fitness, model.startDate), adaptations: [] };
};

/**
 * The Monday that places the bars of a starter season before the clock
 * gives the real start, as in a server render. The strip shows week numbers
 * only, so these dates never show. A change waits for the real start date.
 */
const DRAFT_START = "2001-01-01";

/** The block that the editor shows: the current block, or the starter season before the clock. */
const shownBlock = (model: PlanModel, fitness: number | null): PlanBlock =>
  currentBlock(model, fitness) ?? { weeks: starterWeeks(fitness, DRAFT_START), adaptations: [] };

/** The save fields of a model while one more save is on its way. */
const savingFields = (model: PlanModel): Pick<PlanModel, "saving" | "saveFailure"> => ({
  saving: model.saving + 1,
  saveFailure: null,
});

/** The save of a goal race and a block. */
const saveOf = (userId: string, goalRace: GoalRace | null, block: PlanBlock) =>
  PutPlan.make({ userId, goalRace, block });

/** The default goal time of each race distance, in seconds. */
const DEFAULT_GOAL_SEC: Readonly<Record<RaceDistance, number>> = {
  "5k": 1320,
  "10k": 2760,
  half: 6300,
  marathon: 13_500,
};

/** The current week of the season. */
const CURRENT_WEEK = 1;

/** The first week of a new change when the plan holds it. */
const DEFAULT_CHANGE_WEEK = 5;

/** The weeks that a plan change can start: each week of the block after the current week. */
const changeWeeks = (weeks: ReadonlyArray<SeasonWeek>): ReadonlyArray<number> =>
  Arr.filter(
    Arr.map(weeks, (week) => week.week),
    (week) => week > CURRENT_WEEK,
  );

/** The first week of a new change: week 5 when the block holds it, else the first week that a change can start. */
const defaultChangeWeek = (weeks: ReadonlyArray<PlanBlockWeek>): number => {
  const options = changeWeeks(seasonOf(weeks));
  return Arr.contains(options, DEFAULT_CHANGE_WEEK)
    ? DEFAULT_CHANGE_WEEK
    : (options[0] ?? DEFAULT_CHANGE_WEEK);
};

/** The goal fields of the editor for a saved goal race, or the default half marathon goal. */
const goalFields = (
  goalRace: GoalRace | null,
): Pick<PlanModel, "distance" | "goal" | "goalRace" | "goalInvalid"> => {
  const distance = raceDistanceOf(goalRace);
  return {
    distance,
    goal: clockText(goalRace?.targetMinSec ?? DEFAULT_GOAL_SEC[distance]),
    goalRace,
    goalInvalid: false,
  };
};

/** The block fields of the editor for a saved plan. A plan without weeks is a starter season. */
const blockFields = (
  saved: TrainingPlan | null,
): Pick<PlanModel, "startDate" | "block" | "changeWeek"> => {
  const weeks = saved?.blockWeeks ?? [];
  return {
    startDate: firstWeekStart(weeks),
    block: weeks.length === 0 ? null : { weeks, adaptations: saved?.adaptations ?? [] },
    changeWeek: defaultChangeWeek(weeks),
  };
};

/** The plan editor state of a saved plan, or of the starter season without one. */
const initialModel = (saved: TrainingPlan | null): PlanModel => ({
  ...goalFields(saved?.goalRace ?? null),
  ...blockFields(saved),
  todayDate: null,
  history: [],
  changeKind: "vacation",
  previewing: false,
  saving: 0,
  saveState: "idle",
  saveFailure: null,
});

/** The adaptation that a model previews or applies, from the start of its week. */
const proposalOf = (model: PlanModel, block: PlanBlock): PlanAdaptation | null => {
  const start = weekStart(block.weeks, model.changeWeek);
  return start === null
    ? null
    : newAdaptation(
        model.changeKind,
        start,
        `web-${model.changeKind}-${start}-${block.adaptations.length + 1}`,
      );
};

/** The tallest bar of the season strip, in pixels. */
const SEASON_BAR_HEIGHT = 64;

const isRaceDistance = Schema.is(RaceDistanceSchema);
const isAdaptation = Schema.is(AdaptationSchema);

/** The pace of a speed per km as `m:ss`, or `-`. */
const paceText = (speedMps: number | null): string => clockText(paceSecPerKm(speedMps));

/** The prediction for the model and the data, or `null`. */
const predictionOf = (
  model: PlanModel,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
  runs: ReadonlyArray<RunSummary>,
): RacePrediction | null =>
  predictRace(
    model.distance,
    effectiveCp(settings, fitness?.latestCpWatts ?? null)?.watts ?? null,
    runs,
  );

/** The scale of the range bar: the prediction range and the goal, with a margin. */
const rangeScale = (prediction: RacePrediction, goal: number | null) => {
  const low = Math.min(prediction.lowSeconds, goal ?? prediction.lowSeconds);
  const high = Math.max(prediction.highSeconds, goal ?? prediction.highSeconds);
  const margin = Math.max(60, (high - low) * 0.25);
  return { min: low - margin, max: high + margin };
};

/** The problem text of a goal time that does not parse. */
const GOAL_PROBLEM =
  "Enter the goal time as H:MM:SS (for example 1:29:00). The plan keeps the last valid goal.";

/**
 * The race goal card: the distance, the goal time and the predicted range
 * bar. A goal time that does not parse shows a problem, and the bar shows
 * the goal that the plan keeps.
 */
const goalCard = (h: Html.H<PlanMessage>, model: PlanModel, prediction: RacePrediction | null) => {
  const typed = parseGoalClock(model.goal, model.distance);
  const goal = typed ?? model.goalRace?.targetMinSec ?? null;
  const problem = model.goalInvalid && typed === null;
  return h.section
    .class("rr-card", "rr-card-pad", "rr-goal")
    .attr("aria-label", "Race goal")
    .children(
      h.div
        .class("rr-stack")
        .style({ gap: "12px" })
        .children(
          h.h2(RACE_NAMES[model.distance]),
          h.div.class("rr-form").children(
            h.label.class("rr-field").children(
              "Distance",
              h.select
                .class("rr-select")
                .on("change", ({ value }) => PlanMessage.ChoseDistance({ value }))
                .children(
                  Arr.map(RaceDistanceSchema.literals, (distance) =>
                    h.option
                      .key(distance)
                      .attr("value", distance)
                      .selected(distance === model.distance)
                      .children(RACE_NAMES[distance]),
                  ),
                ),
            ),
            h.label.class("rr-field").children(
              "Goal time",
              h.input
                .class("rr-input")
                .attrs({
                  type: "text",
                  inputmode: "numeric",
                  placeholder: "1:45:00",
                  "aria-invalid": ariaFlag(typed === null),
                  "aria-describedby": problem ? "plan-goal-problem" : undefined,
                })
                .value(model.goal)
                .on("input", ({ value }) => PlanMessage.UpdatedGoal({ text: value }))
                .on("change", () => PlanMessage.CommittedGoal()),
            ),
          ),
          problem
            ? h.p
                .class("rr-alert")
                .attrs({ id: "plan-goal-problem", role: "alert" })
                .style({ margin: "0" })
                .children(GOAL_PROBLEM)
            : null,
        ),
      predictionPanel(h, prediction, goal),
    );
};

/** The predicted range of the race against the goal, or the reason that there is none. */
const predictionPanel = <M>(
  h: Html.H<M>,
  prediction: RacePrediction | null,
  goal: number | null,
) => {
  if (prediction === null) {
    return h.p
      .class("rr-muted")
      .style({ margin: "0" })
      .children("No prediction: needs a CP and 3 runs with power.");
  }
  const scale = rangeScale(prediction, goal);
  return h.div.class("rr-prediction").children(
    h.dl
      .class("rr-stat-line")
      .children(
        h.div(h.dt("Predicted"), h.dd(clockText(prediction.seconds))),
        h.div(
          h.dt("Range"),
          h.dd(`${clockText(prediction.lowSeconds)} to ${clockText(prediction.highSeconds)}`),
        ),
        h.div(h.dt("Goal"), h.dd(clockText(goal))),
        h.div(h.dt("Race power"), h.dd(`${numberText(prediction.powerWatts)} W`)),
      ),
    rangeBar(
      h,
      {
        min: scale.min,
        max: scale.max,
        low: prediction.lowSeconds,
        high: prediction.highSeconds,
        goal,
      },
      `Predicted ${clockText(prediction.lowSeconds)} to ${clockText(prediction.highSeconds)}, goal ${clockText(goal)}`,
    ),
    h.div
      .class("rr-range-scale")
      .attr("aria-hidden", "true")
      .children(h.span(clockText(scale.min)), h.span(clockText(scale.max))),
  );
};

/** Accessible label of one week in the season strip. */
const weekAriaLabel = (week: SeasonWeek): string => {
  const tags = [...(week.isDeload ? ["Deload"] : []), ...(week.isBRace ? ["B-race"] : [])];
  const suffix = tags.length === 0 ? "" : `, ${Arr.join(tags, ", ")}`;
  return `Week ${week.week}, ${PHASE_NAMES[week.phase]}${suffix}, load ${week.load}`;
};

/** The season strip: a bar per week, its height the planned load, its colour the phase. */
const seasonStrip = <M>(
  h: Html.H<M>,
  weeks: ReadonlyArray<SeasonWeek>,
  changed: ReadonlyArray<number>,
  currentWeek: number,
) => {
  const peak = Arr.reduce(weeks, 1, (high, week) => Math.max(high, week.load));
  return h.div
    .class("rr-chart-scroll")
    .attrs({ tabindex: "0", role: "region", "aria-label": "12-week season strip" })
    .children(
      h.div
        .class("rr-season")
        .attrs({ role: "list", "aria-label": "12-week season" })
        .children(
          Arr.map(weeks, (week) =>
            h.div
              .key(String(week.week))
              .class("rr-season-week")
              .attrs({
                role: "listitem",
                "data-phase": week.phase,
                "data-changed": String(Arr.contains(changed, week.week)),
                "aria-current": week.week === currentWeek ? "true" : undefined,
                "aria-label": weekAriaLabel(week),
              })
              .children(
                h.span.style({ height: `${Math.round((week.load / peak) * SEASON_BAR_HEIGHT)}px` }),
                h.small(String(week.load)),
                h.small(`W${week.week}`),
                week.isDeload
                  ? h.span.class("rr-week-tag").attr("data-tag", "deload").children("Deload")
                  : null,
                week.isBRace
                  ? h.span.class("rr-week-tag").attr("data-tag", "b-race").children("B-race")
                  : null,
              ),
          ),
        ),
    );
};

const PHASE_ORDER: ReadonlyArray<SeasonPhase> = ["base", "build", "peak", "taper", "race"];

/** The legend of the season phases. */
const phaseLegend = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-legend")
    .children(
      Arr.map(PHASE_ORDER, (phase) =>
        h.span
          .key(phase)
          .children(
            h.i.class("rr-swatch").style({ background: `var(--color-${PHASE_COLORS[phase]})` }),
            PHASE_NAMES[phase],
          ),
      ),
    );

/** The colour variable of each phase, as the season strip draws it. */
const PHASE_COLORS: Readonly<Record<SeasonPhase, string>> = {
  base: "wheat",
  build: "olive",
  peak: "deep-olive",
  taper: "heather",
  race: "deep-heather",
};

/** The before and after table of a plan change. */
const diffTable = <M>(
  h: Html.H<M>,
  before: ReadonlyArray<SeasonWeek>,
  after: ReadonlyArray<SeasonWeek>,
) =>
  h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Plan change" })
    .children(
      h.table
        .class("rr-table")
        .attr("aria-label", "Plan change")
        .children(
          h.thead(
            h.tr(
              headCell(h, "Week", false),
              headCell(h, "Phase", false),
              headCell(h, "Load before", true),
              headCell(h, "Load after", true),
              headCell(h, "Change", true),
            ),
          ),
          h.tbody(
            Arr.map(planDiff(before, after), (row) => {
              const change = Math.round(((row.after - row.before) / row.before) * 100);
              return h.tr.key(String(row.week)).children(
                h.td(`Week ${row.week}`),
                h.td(PHASE_NAMES[row.phase]),
                numberCell(h, String(row.before)),
                numberCell(h, String(row.after), true),
                h.td.class("rr-num").children(
                  h.span
                    .class("rr-delta")
                    .attr("data-tone", change < 0 ? "down" : "up")
                    .children(`${change > 0 ? "+" : ""}${change}%`),
                ),
              );
            }),
          ),
        ),
    );

/** The controls of a plan change: the kind, the week, and preview or apply. */
const changeControls = (
  h: Html.H<PlanMessage>,
  model: PlanModel,
  weeks: ReadonlyArray<number>,
  newChanges: number,
) =>
  h.div.class("rr-form").children(
    h.label.class("rr-field").children(
      "Change",
      h.select
        .class("rr-select")
        .on("change", ({ value }) => PlanMessage.ChoseChangeKind({ value }))
        .children(
          Arr.map(AdaptationSchema.literals, (kind) =>
            h.option
              .key(kind)
              .attr("value", kind)
              .selected(kind === model.changeKind)
              .children(ADAPTATION_NAMES[kind]),
          ),
        ),
    ),
    h.label.class("rr-field").children(
      "From week",
      h.select
        .class("rr-select")
        .on("change", ({ value }) => PlanMessage.ChoseChangeWeek({ value }))
        .children(
          Arr.map(weeks, (week) =>
            h.option
              .key(String(week))
              .attr("value", String(week))
              .selected(week === model.changeWeek)
              .children(`Week ${week}`),
          ),
        ),
    ),
    h.div.class("rr-form-actions").children(
      model.previewing
        ? [
            h.button
              .key("apply")
              .attr("type", "button")
              .class("rr-button")
              .on("click", PlanMessage.AppliedChange())
              .children("Apply change"),
            h.button
              .key("discard")
              .attr("type", "button")
              .class("rr-button", "rr-button-quiet")
              .on("click", PlanMessage.DiscardedChange())
              .children("Keep plan"),
          ]
        : h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet")
            .on("click", PlanMessage.PreviewedChange())
            .children("Preview change"),
      newChanges === 0
        ? null
        : h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", PlanMessage.UndidChanges())
            .children(`Undo ${newChanges} ${newChanges === 1 ? "change" : "changes"}`),
    ),
  );

/**
 * The adaptations of the plan. Each adaptation of this visit has a Remove
 * button. An adaptation that came with the plan is already in the block
 * weeks, and the editor has no block from before it, so it has no button.
 */
const changeList = (h: Html.H<PlanMessage>, block: PlanBlock, firstNew: number) =>
  h.ul
    .class("rr-plan-changes")
    .attr("aria-label", "Applied changes")
    .children(
      Arr.map(block.adaptations, (adaptation, index) => {
        const week = weekOfDate(block.weeks, adaptation.startDate);
        const name = `${ADAPTATION_NAMES[adaptation.kind]}, ${week === null ? adaptation.startDate : `week ${week}`}`;
        return h.li.key(adaptation.id).children(
          h.span(name),
          index < firstNew
            ? null
            : h.button
                .attrs({ type: "button", "aria-label": `Remove ${name}` })
                .class("rr-button", "rr-button-quiet", "rr-button-sm")
                .on("click", PlanMessage.RemovedChange({ index }))
                .children("Remove"),
        );
      }),
    );

/** What the save status shows: a save on its way, a saved plan, the starter plan, invalid goal, or a failure. */
type SaveView = "saving" | "saved" | "starter" | "invalid" | "failed";

/** The save view of a model. A plan with an invalid goal never shows as saved. */
const saveView = (
  model: Pick<PlanModel, "saving" | "saveState" | "goalInvalid" | "goal" | "distance">,
  hasSavedPlan: boolean,
): SaveView => {
  if (model.saving > 0) {
    return "saving";
  }
  if (model.saveState === "failed") {
    return "failed";
  }
  if (model.goalInvalid || parseGoalClock(model.goal, model.distance) === null) {
    return "invalid";
  }
  return model.saveState === "saved" || hasSavedPlan ? "saved" : "starter";
};

/** The text and the class of each save view without a failure. */
const SAVE_TEXTS: Readonly<
  Record<Exclude<SaveView, "failed">, { readonly text: string; readonly tone: string }>
> = {
  saving: { text: "Saving", tone: "rr-status" },
  saved: { text: "Saved", tone: "rr-status" },
  starter: { text: "Starter plan", tone: "rr-muted" },
  invalid: { text: "Fix goal time to save", tone: "rr-alert" },
};

/** The save status of the plan: saving, saved, the starter plan, or a failure with a retry. */
const saveStatus = (
  h: Html.H<PlanMessage>,
  model: Pick<
    PlanModel,
    "saving" | "saveState" | "saveFailure" | "goalInvalid" | "goal" | "distance"
  >,
  hasSavedPlan: boolean,
) => {
  const view = saveView(model, hasSavedPlan);
  if (view === "failed") {
    return h.div
      .class("rr-plan-status")
      .attr("data-save", view)
      .children(
        h.p
          .attr("role", "alert")
          .class("rr-alert")
          .children(`Plan not saved. ${model.saveFailure ?? ""}`),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet", "rr-button-sm")
          .on("click", PlanMessage.RetriedSave())
          .children("Retry"),
      );
  }
  const { text, tone } = SAVE_TEXTS[view];
  return h.div
    .class("rr-plan-status")
    .attr("data-save", view)
    .children(
      h.p
        .attrs({ role: "status", "aria-busy": ariaFlag(view === "saving") })
        .class(tone)
        .children(view === "saved" ? icon(h, "check", 14) : null, text),
    );
};

/**
 * The season card: the strip, the legend, and the plan change with its
 * preview. The strip shows the block weeks as they are: each adaptation is
 * already in them.
 */
const seasonCard = (h: Html.H<PlanMessage>, model: PlanModel, block: PlanBlock) => {
  const applied = seasonOf(block.weeks);
  const proposal = model.previewing ? proposalOf(model, block) : null;
  const preview = proposal === null ? applied : seasonOf(withAdaptation(block, proposal).weeks);
  const changed = Arr.map(planDiff(applied, preview), (row) => row.week);
  const currentWeek = activeWeekNumber(block.weeks, model.todayDate);
  return h.section
    .class("rr-card", "rr-card-pad", "rr-stack")
    .attr("aria-label", "Season")
    .children(
      h.div
        .class("rr-card-head")
        .style({ margin: "0" })
        .children(cardHeading(h, "12-week season"), phaseLegend(h)),
      seasonStrip(h, preview, changed, currentWeek),
      changeControls(h, model, changeWeeks(applied), model.history.length),
      proposal === null ? null : diffTable(h, applied, preview),
      block.adaptations.length === 0
        ? null
        : changeList(h, block, firstNewAdaptation({ block, history: model.history })),
    );
};

const SPLIT_COLUMNS: ReadonlyArray<readonly [string, boolean]> = [
  ["Split", false],
  ["km", true],
  ["Target", true],
  ["Power W", true],
  ["Pace /km", true],
  ["Split time", true],
  ["Fuel", false],
];

/** Formats a split distance edge without trailing `.0`. */
const kmEdge = (km: number): string => numberText(km, km % 1 === 0 ? 0 : 1);

/** Computes the split duration, speed, and target watts for one race split. */
const splitMetrics = (
  metres: number,
  share: number,
  targetSec: number | null,
  weightedMetres: number,
  economy: number | null,
): {
  readonly seconds: number | null;
  readonly speed: number | null;
  readonly watts: number | null;
} => {
  if (targetSec === null || weightedMetres <= 0) {
    return { seconds: null, speed: null, watts: null };
  }
  const seconds = (metres / share / weightedMetres) * targetSec;
  const speed = seconds > 0 ? metres / seconds : null;
  const watts = speed !== null && economy !== null && economy > 0 ? speed / economy : null;
  return { seconds, speed, watts };
};

/** The race power plan: a row per split with its target, pace, time and fuel marks. */
const powerPlanCard = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  goalSec: number | null,
  prediction: RacePrediction | null,
) => {
  const splits = raceSplits(distance);
  const targetSec = goalSec ?? prediction?.seconds ?? null;
  const economy = prediction?.economy ?? null;
  const weightedMetres = Arr.reduce(
    splits,
    0,
    (sum, split) => sum + ((split.toKm - split.fromKm) * 1000) / split.share,
  );
  return h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Race power plan")
    .children(
      h.div
        .class("rr-card-head")
        .children(
          cardHeading(h, "Race power plan"),
          h.span
            .class("rr-muted")
            .children(
              `${numberText(RACE_METRES[distance] / 1000, 1)} km${targetSec === null ? "" : ` · ${clockText(targetSec)}`}`,
            ),
        ),
      h.div
        .class("rr-table-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Race power plan table" })
        .children(
          h.table
            .class("rr-table")
            .attr("aria-label", "Race power plan")
            .children(
              h.thead(
                h.tr(Arr.map(SPLIT_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
              ),
              h.tbody(
                Arr.map(splits, (split, index) => {
                  const metres = (split.toKm - split.fromKm) * 1000;
                  const metrics = splitMetrics(
                    metres,
                    split.share,
                    targetSec,
                    weightedMetres,
                    economy,
                  );
                  return h.tr
                    .key(String(index))
                    .children(
                      h.td(`${kmEdge(split.fromKm)} to ${kmEdge(split.toKm)}`),
                      numberCell(h, numberText(metres / 1000, 1)),
                      numberCell(h, `${numberText(split.share * 100)}%`),
                      numberCell(h, numberText(metrics.watts), true),
                      numberCell(h, paceText(metrics.speed)),
                      numberCell(h, clockText(metrics.seconds)),
                      h.td.children(
                        Arr.map(split.fuelKm, (km) =>
                          h.span.key(String(km)).class("rr-fuel").children(`Fuel ${km} km`),
                        ),
                      ),
                    );
                }),
              ),
            ),
        ),
    );
};

/**
 * The editor of a loaded plan: the race goal with the predicted range, the
 * 12-week season with its phases and weekly load, a plan change for a
 * vacation, an illness, a missed week or a B-race that the runner previews
 * before it applies, the applied changes, and the power plan of the race.
 *
 * The block weeks of `GET /plan` are the current weeks, as the iPhone
 * stores them: the editor shows them as they are and never applies the
 * adaptations again. A new change applies once to the weeks and goes to the
 * end of the adaptations. Each save sends every field that the runner did
 * not change as the API gave it. Without a saved plan, the editor starts
 * from the starter season. Each applied or removed change, and each new
 * race or goal time, saves the whole plan with `PUT /plan`.
 */
const PlanEditor = Html.component({
  name: "PlanEditor",
  props: Schema.Struct({ userId: Schema.String, saved: Schema.NullOr(TrainingPlan) }),
  model: PlanModel,
  message: PlanMessage,
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
  },
})
  .make({
    init: ($) => $.set(initialModel($.props.saved)).run(StartSeason.make({})),
    update: {
      StartedSeason: ($, { startDate, todayDate }) => {
        if ($.model.startDate !== null) {
          return $.evolve({ todayDate });
        }
        const goalSec = parseGoalClock($.model.goal, $.model.distance);
        const starterGoal =
          $.props.saved === null && goalSec !== null
            ? goalRaceWith(null, $.model.distance, goalSec, startDate)
            : null;
        return $.evolve({ startDate, todayDate, goalRace: $.model.goalRace ?? starterGoal });
      },
      ChoseDistance: ($, { value }) => {
        const block = currentBlock($.model, fitnessOf($.queries.fitness));
        if (
          !isRaceDistance(value) ||
          value === $.model.distance ||
          block === null ||
          $.model.startDate === null
        ) {
          return $.evolve({});
        }
        const goalSec = DEFAULT_GOAL_SEC[value];
        const goalRace = goalRaceWith($.model.goalRace, value, goalSec, $.model.startDate);
        return $.evolve({
          distance: value,
          goal: clockText(goalSec),
          goalInvalid: false,
          goalRace,
          block,
          ...savingFields($.model),
        }).run(saveOf($.props.userId, goalRace, block));
      },
      UpdatedGoal: ($, { text }) =>
        $.evolve({
          goal: text,
          goalInvalid: $.model.goalInvalid && parseGoalClock(text, $.model.distance) === null,
        }),
      CommittedGoal: ($) => {
        const goalSec = parseGoalClock($.model.goal, $.model.distance);
        const block = currentBlock($.model, fitnessOf($.queries.fitness));
        if (goalSec === null) {
          return $.evolve({ goalInvalid: true });
        }
        if (block === null || $.model.startDate === null) {
          return $.evolve({ goalInvalid: false });
        }
        const goalRace = goalRaceWith(
          $.model.goalRace,
          $.model.distance,
          goalSec,
          $.model.startDate,
        );
        return goalRace === $.model.goalRace
          ? $.evolve({ goalInvalid: false })
          : $.evolve({ goalInvalid: false, goalRace, block, ...savingFields($.model) }).run(
              saveOf($.props.userId, goalRace, block),
            );
      },
      ChoseChangeKind: ($, { value }) =>
        $.evolve(isAdaptation(value) ? { changeKind: value, previewing: false } : {}),
      ChoseChangeWeek: ($, { value }) => {
        const week = Number(value);
        return $.evolve(Number.isInteger(week) ? { changeWeek: week, previewing: false } : {});
      },
      PreviewedChange: ($) => $.evolve({ previewing: true }),
      AppliedChange: ($) => {
        const block = currentBlock($.model, fitnessOf($.queries.fitness));
        const proposal = block === null ? null : proposalOf($.model, block);
        if (block === null || proposal === null) {
          return $.evolve({ previewing: false });
        }
        const next = withAdaptation(block, proposal);
        return $.evolve({
          previewing: false,
          block: next,
          history: [...$.model.history, block],
          ...savingFields($.model),
        }).run(saveOf($.props.userId, $.model.goalRace, next));
      },
      DiscardedChange: ($) => $.evolve({ previewing: false }),
      RemovedChange: ($, { index }) => {
        const edit =
          $.model.block === null
            ? null
            : withoutAdaptation({ block: $.model.block, history: $.model.history }, index);
        return edit === null
          ? $.evolve({})
          : $.evolve({ ...edit, previewing: false, ...savingFields($.model) }).run(
              saveOf($.props.userId, $.model.goalRace, edit.block),
            );
      },
      UndidChanges: ($) => {
        const [before] = $.model.history;
        return before === undefined
          ? $.evolve({ previewing: false })
          : $.evolve({
              block: before,
              history: [],
              previewing: false,
              ...savingFields($.model),
            }).run(saveOf($.props.userId, $.model.goalRace, before));
      },
      RetriedSave: ($) => {
        const block = currentBlock($.model, fitnessOf($.queries.fitness));
        return block === null
          ? $.evolve({})
          : $.evolve({ block, ...savingFields($.model) }).run(
              saveOf($.props.userId, $.model.goalRace, block),
            );
      },
      SavedPlan: ($, { document }) =>
        $.evolve({
          saving: Math.max(0, $.model.saving - 1),
          saveState: "saved",
          saveFailure: null,
        }).run(StorePlan.make({ userId: $.props.userId, document })),
      FailedPlan: ($, { reason }) =>
        $.evolve({
          saving: Math.max(0, $.model.saving - 1),
          saveState: "failed",
          saveFailure: reason,
        }),
    },
    view: (h, model) => {
      const fitness = AsyncResult.isSuccess(h.queries.fitness) ? h.queries.fitness.value : null;
      const runs = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : [];
      const settings = AsyncResult.isSuccess(h.queries.settings)
        ? h.queries.settings.value.settings
        : null;
      const block = shownBlock(model, latestFitness(fitness));
      const prediction = predictionOf(model, fitness, settings, runs);
      const activeGoalSec =
        parseGoalClock(model.goal, model.distance) ?? model.goalRace?.targetMinSec ?? null;
      return h.div
        .class("rr-stack")
        .children(
          saveStatus(h, model, h.props.saved !== null),
          goalCard(h, model, prediction),
          seasonCard(h, model, block),
          powerPlanCard(h, model.distance, activeGoalSec, prediction),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetFitness.layer,
        GetSettings.layer,
        ListRuns.layer,
        PutPlan.layer,
        StorePlan.layer,
      ),
    ),
  );

/**
 * The training plan page. It loads the saved plan with `GET /plan`, then
 * shows the plan editor. Without a saved plan the editor starts from the
 * starter 12-week season. A failed load after a good one keeps the editor,
 * so a failed refresh never drops a draft or its Retry button.
 */
export const PlanPage = Html.component({
  name: "PlanPage",
  props: Schema.Struct({ userId: Schema.String }),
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
        pageHeading(h, "Plan"),
        Option.match(AsyncResult.value(h.queries.plan), {
          onSome: (document) =>
            PlanEditor(h, {
              key: `plan-${h.props.userId}`,
              props: { userId: h.props.userId, saved: document.plan },
            }),
          onNone: () =>
            AsyncResult.match(h.queries.plan, {
              onInitial: () => loading(h),
              onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
              onSuccess: () => loading(h),
            }),
        }),
      ),
  })
  .pipe(Component.provide(GetPlan.layer));

import { PlanAdaptationKind, TrainingPlan, TrainingPlanDocument } from "@leveret/contract/Plan";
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
  ADAPTATION_NAMES,
  adaptedWeeks,
  mondayOf,
  parseClock,
  PHASE_NAMES,
  type PlanChange,
  planDiff,
  planRequest,
  planState,
  predictRace,
  RACE_METRES,
  RACE_NAMES,
  type RaceDistance,
  type RacePrediction,
  raceSplits,
  seasonFromPlan,
  type SeasonPhase,
  type SeasonWeek,
  seasonWeeks,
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
const PlanChangeSchema = Schema.Struct({ kind: AdaptationSchema, week: Schema.Int });

/** The result of the last save of the plan: nothing to report, saved, or failed. */
const SaveState = Schema.Literals(["idle", "saved", "failed"]);

type SaveState = typeof SaveState.Type;

const PlanModel = Schema.Struct({
  distance: RaceDistanceSchema,
  goal: Schema.String,
  changeKind: AdaptationSchema,
  changeWeek: Schema.Int,
  previewing: Schema.Boolean,
  changes: Schema.Array(PlanChangeSchema),
  saving: Schema.Int,
  saveState: SaveState,
  saveFailure: Schema.NullOr(Schema.String),
});

type PlanModel = typeof PlanModel.Type;

const PlanMessage = UiSchema.TaggedEnum({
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

/** One week of the season as a save sends it. */
const SeasonWeekSchema = Schema.Struct({
  week: Schema.Int,
  phase: Schema.Literals(["base", "build", "peak", "taper"]),
  load: Schema.Finite,
});

/**
 * What a save sends: the race, the goal time, the season without the
 * changes, and the changes. A plan that the API does not hold yet has no
 * start date: the save starts it on the Monday of the current week.
 */
const PlanDraftSchema = Schema.Struct({
  distance: RaceDistanceSchema,
  goalSec: Schema.NullOr(Schema.Finite),
  startDate: Schema.NullOr(Schema.String),
  raceDate: Schema.NullOr(Schema.String),
  weeks: Schema.Array(SeasonWeekSchema),
  changes: Schema.Array(PlanChangeSchema),
});

type PlanDraftInput = typeof PlanDraftSchema.Type;

/**
 * Saves the whole plan with `PUT /plan` and writes the answer into the
 * cache. The saves run one after the other, so the API keeps the last
 * change of the runner.
 */
class PutPlan extends Command.Service<PutPlan>()("leveret/PutPlan", {
  args: { userId: Schema.String, draft: PlanDraftSchema },
  success: PlanMessage,
  mode: "queue",
  invalidates: () => [PlanTag],
  writes: (message, { userId }) =>
    message._tag === "SavedPlan" ? [GetPlan.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ draft }) =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) =>
            client.plan.put({
              payload: planRequest({ ...draft, startDate: draft.startDate ?? mondayOf(now) }),
            }),
          ),
          Effect.match({
            onSuccess: (document) => PlanMessage.SavedPlan({ document }),
            onFailure: (error) => PlanMessage.FailedPlan({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The fitness of the latest day of a report, or `null`. */
const latestFitness = (fitness: FitnessReportDocument | null): number | null => {
  const latest = fitness === null ? null : Option.getOrNull(Arr.last(fitness.series));
  return latest === null ? null : latest.fitness;
};

/**
 * The season without the changes: the block weeks of the saved plan, or
 * the starter season from the current fitness when the API holds no plan.
 */
const baseWeeks = (
  saved: TrainingPlan | null,
  fitness: FitnessReportDocument | null,
): ReadonlyArray<SeasonWeek> =>
  saved !== null && saved.blockWeeks.length > 0
    ? seasonFromPlan(saved)
    : seasonWeeks(latestFitness(fitness));

/** The start date of week 1 of a saved plan, or `null`. */
const startDateOf = (saved: TrainingPlan | null): string | null =>
  saved === null
    ? null
    : Option.getOrNull(
        Option.map(
          Arr.findFirst(saved.blockWeeks, (week) => week.weekNumber === 1),
          (week) => week.startDate,
        ),
      );

/** The draft that a save sends for the plan fields of a model. */
const draftOf = (
  saved: TrainingPlan | null,
  fitness: FitnessReportDocument | null,
  model: Pick<PlanModel, "distance" | "goal" | "changes">,
): PlanDraftInput => ({
  distance: model.distance,
  goalSec: parseClock(model.goal),
  startDate: startDateOf(saved),
  raceDate: saved?.goalRace?.date ?? null,
  weeks: baseWeeks(saved, fitness),
  changes: model.changes,
});

/** The save of the plan fields of a model, with the fitness report that the page loaded. */
const saveOf = (
  props: { readonly userId: string; readonly saved: TrainingPlan | null },
  fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>,
  fields: Pick<PlanModel, "distance" | "goal" | "changes">,
) =>
  PutPlan.make({
    userId: props.userId,
    draft: draftOf(props.saved, AsyncResult.isSuccess(fitness) ? fitness.value : null, fields),
  });

/** The plan fields of a model for a saved plan, or the starter plan without one. */
const initialFields = (
  saved: TrainingPlan | null,
): Pick<PlanModel, "distance" | "goal" | "changes"> => {
  if (saved === null) {
    return { distance: "half", goal: DEFAULT_GOALS.half, changes: [] };
  }
  const state = planState(saved);
  return {
    distance: state.distance,
    goal: state.goalSec === null ? DEFAULT_GOALS[state.distance] : clockText(state.goalSec),
    changes: state.changes,
  };
};

/** The first week that a plan change can start: the week after the current one. */
const FIRST_CHANGE_WEEK = 2;

/** The current week of the season. */
const CURRENT_WEEK = 1;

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

/** The race goal card: the distance, the goal time and the predicted range bar. */
const goalCard = (h: Html.H<PlanMessage>, model: PlanModel, prediction: RacePrediction | null) => {
  const goal = parseClock(model.goal);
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
                  "aria-invalid": ariaFlag(goal === null),
                })
                .value(model.goal)
                .on("input", ({ value }) => PlanMessage.UpdatedGoal({ text: value }))
                .on("change", () => PlanMessage.CommittedGoal()),
            ),
          ),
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

/** The season strip: a bar per week, its height the planned load, its colour the phase. */
const seasonStrip = <M>(
  h: Html.H<M>,
  weeks: ReadonlyArray<SeasonWeek>,
  changed: ReadonlyArray<number>,
) => {
  const peak = Arr.reduce(weeks, 1, (high, week) => Math.max(high, week.load));
  return h.div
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
            "aria-current": week.week === CURRENT_WEEK ? "true" : undefined,
            "aria-label": `Week ${week.week}, ${PHASE_NAMES[week.phase]}, load ${week.load}`,
          })
          .children(
            h.span.style({ height: `${Math.round((week.load / peak) * SEASON_BAR_HEIGHT)}px` }),
            h.small(String(week.load)),
            h.small(`W${week.week}`),
          ),
      ),
    );
};

const PHASE_ORDER: ReadonlyArray<SeasonPhase> = ["base", "build", "peak", "taper"];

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
};

/** The before and after table of a plan change. */
const diffTable = <M>(
  h: Html.H<M>,
  before: ReadonlyArray<SeasonWeek>,
  after: ReadonlyArray<SeasonWeek>,
) =>
  h.div.class("rr-table-wrap").children(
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
const changeControls = (h: Html.H<PlanMessage>, model: PlanModel) =>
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
          Arr.map(Arr.range(FIRST_CHANGE_WEEK, 12), (week) =>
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
      model.changes.length === 0
        ? null
        : h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", PlanMessage.UndidChanges())
            .children(
              `Undo ${model.changes.length} ${model.changes.length === 1 ? "change" : "changes"}`,
            ),
    ),
  );

/** The applied plan changes, each with a Remove button. */
const changeList = (h: Html.H<PlanMessage>, changes: ReadonlyArray<PlanChange>) =>
  h.ul
    .class("rr-plan-changes")
    .attr("aria-label", "Applied changes")
    .children(
      Arr.map(changes, (change, index) => {
        const name = `${ADAPTATION_NAMES[change.kind]}, week ${change.week}`;
        return h.li.key(`${index}-${change.kind}-${change.week}`).children(
          h.span(name),
          h.button
            .attrs({ type: "button", "aria-label": `Remove ${name}` })
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", PlanMessage.RemovedChange({ index }))
            .children("Remove"),
        );
      }),
    );

/** What the save status shows: a save on its way, a saved plan, the starter plan, or a failure. */
type SaveView = "saving" | "saved" | "starter" | "failed";

/** The save view of a model. A plan that the API holds shows as saved until a new save. */
const saveView = (
  model: Pick<PlanModel, "saving" | "saveState">,
  hasSavedPlan: boolean,
): SaveView => {
  if (model.saving > 0) {
    return "saving";
  }
  if (model.saveState === "failed") {
    return "failed";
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
};

/** The save status of the plan: saving, saved, the starter plan, or a failure with a retry. */
const saveStatus = (
  h: Html.H<PlanMessage>,
  model: Pick<PlanModel, "saving" | "saveState" | "saveFailure">,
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

/** The season card: the strip, the legend, and the plan change with its preview. */
const seasonCard = (h: Html.H<PlanMessage>, model: PlanModel, base: ReadonlyArray<SeasonWeek>) => {
  const applied = adaptedWeeks(base, model.changes);
  const proposal: PlanChange = { kind: model.changeKind, week: model.changeWeek };
  const preview = adaptedWeeks(base, [...model.changes, proposal]);
  const shown = model.previewing ? preview : applied;
  const changed = Arr.map(planDiff(model.previewing ? applied : base, shown), (row) => row.week);
  return h.section
    .class("rr-card", "rr-card-pad", "rr-stack")
    .attr("aria-label", "Season")
    .children(
      h.div
        .class("rr-card-head")
        .style({ margin: "0" })
        .children(cardHeading(h, "12-week season"), phaseLegend(h)),
      seasonStrip(h, shown, changed),
      changeControls(h, model),
      model.previewing ? diffTable(h, applied, preview) : null,
      model.changes.length === 0 ? null : changeList(h, model.changes),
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

/** The race power plan: a row per split with its target, pace, time and fuel marks. */
const powerPlanCard = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  prediction: RacePrediction | null,
) =>
  h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Race power plan")
    .children(
      h.div
        .class("rr-card-head")
        .children(
          cardHeading(h, "Race power plan"),
          h.span.class("rr-muted").children(`${numberText(RACE_METRES[distance] / 1000, 1)} km`),
        ),
      h.div.class("rr-table-wrap").children(
        h.table
          .class("rr-table")
          .attr("aria-label", "Race power plan")
          .children(
            h.thead(
              h.tr(Arr.map(SPLIT_COLUMNS, ([label, numeric]) => headCell(h, label, numeric))),
            ),
            h.tbody(
              Arr.map(raceSplits(distance), (split, index) => {
                const watts = prediction === null ? null : prediction.powerWatts * split.share;
                const speed =
                  prediction === null || watts === null ? null : prediction.economy * watts;
                const metres = (split.toKm - split.fromKm) * 1000;
                return h.tr
                  .key(String(index))
                  .children(
                    h.td(
                      `${numberText(split.fromKm, split.fromKm % 1 === 0 ? 0 : 1)} to ${numberText(split.toKm, split.toKm % 1 === 0 ? 0 : 1)}`,
                    ),
                    numberCell(h, numberText(metres / 1000, 1)),
                    numberCell(h, `${numberText(split.share * 100)}%`),
                    numberCell(h, numberText(watts), true),
                    numberCell(h, paceText(speed)),
                    numberCell(h, clockText(speed === null ? null : metres / speed)),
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

/** The default goal time of each race distance. */
const DEFAULT_GOALS: Readonly<Record<RaceDistance, string>> = {
  "5k": "22:00",
  "10k": "46:00",
  half: "1:45:00",
  marathon: "3:45:00",
};

/** The save fields of a model while one more save is on its way. */
const savingFields = (model: PlanModel): Pick<PlanModel, "saving" | "saveFailure"> => ({
  saving: model.saving + 1,
  saveFailure: null,
});

/**
 * The editor of a loaded plan: the race goal with the predicted range, the
 * 12-week season with its phases and weekly load, a plan change for a
 * vacation, an illness, a missed week or a B-race that the runner previews
 * before it applies, the applied changes, and the power plan of the race.
 * The plan starts from the saved plan of `GET /plan`, or from the starter
 * season when the API holds no plan. Each applied or removed change, and
 * each new race or goal time, saves the whole plan with `PUT /plan`.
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
    init: ({ props }) => ({
      ...initialFields(props.saved),
      changeKind: "vacation" as const,
      changeWeek: 5,
      previewing: false,
      saving: 0,
      saveState: "idle" as const,
      saveFailure: null,
    }),
    update: {
      ChoseDistance: ($, { value }) => {
        if (!isRaceDistance(value) || value === $.model.distance) {
          return $.evolve({});
        }
        const fields = { distance: value, goal: DEFAULT_GOALS[value], changes: $.model.changes };
        return $.evolve({ ...fields, ...savingFields($.model) }).run(
          saveOf($.props, $.queries.fitness, fields),
        );
      },
      UpdatedGoal: ($, { text }) => $.evolve({ goal: text }),
      CommittedGoal: ($) =>
        parseClock($.model.goal) === null
          ? $.evolve({})
          : $.evolve(savingFields($.model)).run(saveOf($.props, $.queries.fitness, $.model)),
      ChoseChangeKind: ($, { value }) =>
        $.evolve(isAdaptation(value) ? { changeKind: value, previewing: false } : {}),
      ChoseChangeWeek: ($, { value }) => {
        const week = Number(value);
        return $.evolve(Number.isInteger(week) ? { changeWeek: week, previewing: false } : {});
      },
      PreviewedChange: ($) => $.evolve({ previewing: true }),
      AppliedChange: ($) => {
        const changes = [
          ...$.model.changes,
          { kind: $.model.changeKind, week: $.model.changeWeek },
        ];
        return $.evolve({ previewing: false, changes, ...savingFields($.model) }).run(
          saveOf($.props, $.queries.fitness, { ...$.model, changes }),
        );
      },
      DiscardedChange: ($) => $.evolve({ previewing: false }),
      RemovedChange: ($, { index }) => {
        if (index < 0 || index >= $.model.changes.length) {
          return $.evolve({});
        }
        const changes = Arr.remove($.model.changes, index);
        return $.evolve({ changes, ...savingFields($.model) }).run(
          saveOf($.props, $.queries.fitness, { ...$.model, changes }),
        );
      },
      UndidChanges: ($) =>
        $.model.changes.length === 0
          ? $.evolve({ previewing: false })
          : $.evolve({ changes: [], previewing: false, ...savingFields($.model) }).run(
              saveOf($.props, $.queries.fitness, { ...$.model, changes: [] }),
            ),
      RetriedSave: ($) =>
        $.evolve(savingFields($.model)).run(saveOf($.props, $.queries.fitness, $.model)),
      SavedPlan: ($) =>
        $.evolve({
          saving: Math.max(0, $.model.saving - 1),
          saveState: "saved",
          saveFailure: null,
        }),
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
      const prediction = predictionOf(model, fitness, settings, runs);
      return h.div
        .class("rr-stack")
        .children(
          saveStatus(h, model, h.props.saved !== null),
          goalCard(h, model, prediction),
          seasonCard(h, model, baseWeeks(h.props.saved, fitness)),
          powerPlanCard(h, model.distance, prediction),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetFitness.layer, GetSettings.layer, ListRuns.layer, PutPlan.layer),
    ),
  );

/**
 * The training plan page. It loads the saved plan with `GET /plan`, then
 * shows the plan editor. Without a saved plan the editor starts from the
 * starter 12-week season.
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
        AsyncResult.match(h.queries.plan, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            PlanEditor(h, {
              key: `plan-${h.props.userId}`,
              props: { userId: h.props.userId, saved: value.plan },
            }),
        }),
      ),
  })
  .pipe(Component.provide(GetPlan.layer));

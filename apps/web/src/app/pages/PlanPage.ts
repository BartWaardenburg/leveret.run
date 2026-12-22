import {
  GoalRace,
  PlanAdaptation,
  PlanAdaptationKind,
  PlanBlockWeek,
  TrainingPlan,
  TrainingPlanDocument,
} from "@leveret/contract/Plan";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "../criticalPower.ts";
import { compareTable } from "../compareTable.ts";
import { dateText, dayMonthText, rangeText } from "../dateText.ts";
import { DeviceTimeZone, wallClock } from "../days.ts";
import { clockText, numberText, paceSecPerKm, wholeChange } from "../format.ts";
import { distanceText, paceNumber, shortDistance, unitOf } from "../units.ts";
import {
  GetFitness,
  GetPlan,
  GetSettings,
  isOld,
  LeveretClient,
  ListRuns,
  PlanTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
  writeFailureText,
} from "../leveret.ts";
import { asUser } from "../pageUser.ts";
import {
  activeWeekNumber,
  ADAPTATION_NAMES,
  addDays,
  daysBetween,
  firstNewAdaptation,
  firstWeekStart,
  goalCpWatts,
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
  type SeasonWeek,
  starterWeeks,
  weekOfDate,
  weekStart,
  withAdaptation,
  withoutAdaptation,
} from "../plan.ts";
import { unsavedChanges } from "../leaveGuard.ts";
import { PlanSave } from "../planSave.ts";
import { CpUpdateCard } from "./plan/CpUpdateCard.ts";
import { WeekTable } from "./plan/WeekTable.ts";
import { ariaFlag, loading, notRefreshed, oldBanner, pageHeading, readFailure } from "../view.ts";

const RaceDistanceSchema = Schema.Literals(["5k", "10k", "half", "marathon"]);
const AdaptationSchema = PlanAdaptationKind;

/**
 * The saves of the plan. Each change of the goal or the block makes a new
 * edit with the next number, and edit 0 is the plan that the editor opened
 * with. `shown` is the edit on the screen, `stored` is the edit that the API
 * has, and `sending` holds the edits on their way. An edit that is neither
 * stored nor on its way is not saved. `failure` tells why the save of the
 * shown edit failed.
 */
const PlanSaves = Schema.Struct({
  shown: Schema.Int,
  stored: Schema.Int,
  sending: Schema.Array(Schema.Int),
  failure: Schema.NullOr(Schema.String),
});

type PlanSaves = typeof PlanSaves.Type;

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
 * the start of a starter season. `editingGoal` shows the goal fields in
 * the page head.
 */
const PlanModel = Schema.Struct({
  distance: RaceDistanceSchema,
  goal: Schema.String,
  goalRace: Schema.NullOr(GoalRace),
  goalInvalid: Schema.Boolean,
  editingGoal: Schema.Boolean,
  startDate: Schema.NullOr(Schema.String),
  todayDate: Schema.NullOr(Schema.String),
  block: Schema.NullOr(PlanBlockSchema),
  history: Schema.Array(PlanBlockSchema),
  changeKind: AdaptationSchema,
  changeWeek: Schema.Int,
  previewing: Schema.Boolean,
  saves: PlanSaves,
});

type PlanModel = typeof PlanModel.Type;

const PlanMessage = UiSchema.TaggedEnum({
  StartedSeason: { startDate: Schema.String, todayDate: Schema.String },
  ChoseDistance: { value: Schema.String },
  UpdatedGoal: { text: Schema.String },
  CommittedGoal: {},
  ToggledGoalEditor: {},
  ChoseChangeKind: { value: Schema.String },
  ChoseChangeWeek: { value: Schema.String },
  PreviewedChange: {},
  AppliedChange: {},
  DiscardedChange: {},
  RemovedChange: { index: Schema.Int },
  UndidChanges: {},
  RetriedSave: {},
  SavedPlan: { edit: Schema.Int, document: TrainingPlanDocument },
  FailedPlan: { edit: Schema.Int, reason: Schema.String },
});

type PlanMessage = typeof PlanMessage.Type;

/**
 * Saves the whole plan of one edit with `PUT /plan`. The saves run one after the other,
 * so the API keeps the last change of the runner. The save does not touch
 * the query cache: `StorePlan` writes the saved plan after a success. A
 * failed save leaves the cache as it is, so the page keeps the editor with
 * the draft and its Retry button.
 */
class PutPlan extends Command.Service<PutPlan>()("leveret/PutPlan", {
  args: {
    userId: Schema.String,
    edit: Schema.Int,
    goalRace: Schema.NullOr(GoalRace),
    block: PlanBlockSchema,
  },
  success: PlanMessage,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, edit, goalRace, block }) =>
        client.plan.put({ payload: planRequest(goalRace, block) }).pipe(
          Effect.match({
            onSuccess: (document) => PlanMessage.SavedPlan({ edit, document }),
            onFailure: (error) => PlanMessage.FailedPlan({ edit, reason: writeFailureText(error) }),
          }),
          asUser(userId),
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

/** Gives the start of a starter season and the date of today in the time zone of the browser. */
const StartSeason = Command.make("leveret/StartSeason", {}, () =>
  Effect.gen(function* () {
    const now = wallClock(yield* Clock.currentTimeMillis, yield* DeviceTimeZone);
    return PlanMessage.StartedSeason({ startDate: mondayOf(now), todayDate: isoDateOf(now) });
  }),
);

/** The fitness of the latest day of a report, or `null`. */
const latestFitness = (fitness: FitnessReportDocument | null): number | null => {
  const latest = fitness === null ? null : Option.getOrNull(Arr.last(fitness.series));
  return latest === null ? null : latest.fitness;
};

/** The fitness of a loaded report, or `null`. */
const fitnessOf = (fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>) =>
  latestFitness(shownValue(fitness));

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

/** The goal race and the block after a new goal time, or `null` when the time changes nothing. */
const goalEdit = (
  model: PlanModel,
  fitness: number | null,
  goalSec: number,
): { readonly goalRace: GoalRace | null; readonly block: PlanBlock } | null => {
  const block = currentBlock(model, fitness);
  if (block === null || model.startDate === null) {
    return null;
  }
  const goalRace = goalRaceWith(model.goalRace, model.distance, goalSec, model.startDate);
  return goalRace === model.goalRace ? null : { goalRace, block };
};

/** The saves of an editor that just opened. */
const NO_SAVES: PlanSaves = { shown: 0, stored: 0, sending: [], failure: null };

/** The saves after a new edit that no save sends. */
const withEdit = (saves: PlanSaves): PlanSaves => ({
  ...saves,
  shown: saves.shown + 1,
  failure: null,
});

/** The saves while the shown edit is on its way. */
const withSending = (saves: PlanSaves): PlanSaves => ({
  ...saves,
  sending: [...saves.sending, saves.shown],
  failure: null,
});

/** The edits on their way after the oldest save of an edit ends. */
const withoutSending = (saves: PlanSaves, edit: number): ReadonlyArray<number> => {
  const index = saves.sending.indexOf(edit);
  return Arr.filter(saves.sending, (_, at) => at !== index);
};

/** The saves after the API stored an edit. */
const withStored = (saves: PlanSaves, edit: number): PlanSaves => ({
  ...saves,
  stored: edit,
  sending: withoutSending(saves, edit),
});

/** The saves after the save of an edit failed. The reason shows only for the shown edit. */
const withFailure = (saves: PlanSaves, edit: number, reason: string): PlanSaves => ({
  ...saves,
  sending: withoutSending(saves, edit),
  failure: edit === saves.shown ? reason : saves.failure,
});

/** Where the shown edit is: on its way to the API, stored, or not saved. */
const shownEditState = ({ shown, stored, sending }: PlanSaves): "saving" | "saved" | "failed" => {
  if (Arr.contains(sending, shown)) {
    return "saving";
  }
  return stored === shown ? "saved" : "failed";
};

/** Tells if the editor holds an edit or a goal time that the API did not store. */
const isUnsaved = ({
  saves,
  goal,
  goalRace,
  distance,
}: Pick<PlanModel, "saves" | "goal" | "goalRace" | "distance">): boolean =>
  shownEditState(saves) !== "saved" ||
  parseGoalClock(goal, distance) !== (goalRace?.targetMinSec ?? DEFAULT_GOAL_SEC[distance]);

/** Tells the plan ribbon where the shown edit of an editor is. */
const tellRibbon = (userId: string, saves: PlanSaves, goalRace: GoalRace | null) =>
  PlanSave.set(userId, { kind: shownEditState(saves), goalRace });

/** The commands that send the shown edit: its save, and the news for the plan ribbon. */
const sendEdit = (userId: string, saves: PlanSaves, goalRace: GoalRace | null, block: PlanBlock) =>
  [
    PutPlan.make({ userId, edit: saves.shown, goalRace, block }),
    tellRibbon(userId, saves, goalRace),
  ] as const;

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
  editingGoal: false,
  todayDate: null,
  history: [],
  changeKind: "vacation",
  previewing: false,
  saves: NO_SAVES,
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
const SEASON_BAR_HEIGHT = 128;

const isRaceDistance = Schema.is(RaceDistanceSchema);
const isAdaptation = Schema.is(AdaptationSchema);

/** A plan distance in the unit without a trailing `.0`. A plan stores its distances in km. */
const planDistance = (km: number, unit: DistanceUnit): string => shortDistance(km * 1000, unit);

/** The CP that the plan uses: the manual CP or the fitted CP, or `null`. */
const cpOf = (
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
): number | null => effectiveCp(settings, fitness?.latestCpWatts ?? null)?.watts ?? null;

/** The goal time of the editor: the typed time, else the goal that the plan keeps, in seconds. */
const activeGoalOf = (model: PlanModel): number | null =>
  parseGoalClock(model.goal, model.distance) ?? model.goalRace?.targetMinSec ?? null;

/** A whole number with thousands separators, such as `3,867`. */
const groupedText = (value: number): string => Math.round(value).toLocaleString("en-US");

/** A signed time difference: seconds below a minute, such as `+7 s`, else `+1:07`. */
const signedSecondsText = (seconds: number): string => {
  const whole = Math.round(seconds);
  const sign = whole < 0 ? "\u2212" : "+";
  const size = Math.abs(whole);
  return size < 60 ? `${sign}${size} s` : `${sign}${clockText(size)}`;
};

/** The problem text of a goal time that does not parse. */
const GOAL_PROBLEM =
  "Enter the goal time as H:MM:SS (for example 1:29:00). The plan keeps the last valid goal.";

/** The goal controls of the page head: the race distance and the goal time. */
const goalControls = (h: Html.H<PlanMessage>, model: PlanModel, old: boolean) => {
  const typed = parseGoalClock(model.goal, model.distance);
  const problem = model.goalInvalid && typed === null;
  return [
    h.label
      .key("distance")
      .class("rr-select-field")
      .children(
        "Distance",
        h.select
          .class("rr-select")
          .disabled(old)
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
    h.label
      .key("goal")
      .class("rr-select-field", "rr-plan-goal-field")
      .children(
        "Goal time",
        h.input
          .class("rr-plan-goal-input")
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
  ];
};

/**
 * The Edit goal button of the page head and the goal fields that it shows.
 * The fields stay open while the goal time does not parse, so the runner
 * can fix it.
 */
const goalEditor = (h: Html.H<PlanMessage>, model: PlanModel, problem: boolean, old: boolean) => {
  const open = model.editingGoal || problem;
  return [
    h.button
      .key("edit-goal")
      .class("rr-button", "rr-button-quiet")
      .attrs({
        type: "button",
        "aria-expanded": ariaFlag(open),
        "aria-controls": open ? "plan-goal-fields" : undefined,
      })
      .on("click", PlanMessage.ToggledGoalEditor())
      .children("Edit goal"),
    open
      ? h.div
          .key("goal-fields")
          .class("rr-plan-goal-fields")
          .attrs({ id: "plan-goal-fields", role: "group", "aria-label": "Goal" })
          .children(goalControls(h, model, old))
      : null,
  ];
};

/** The tick intervals of the range track, in seconds: 1, 2, 5, 10, 15, 20 and 30 minutes, and 1 hour. */
const TICK_STEPS: ReadonlyArray<number> = [60, 120, 300, 600, 900, 1200, 1800, 3600];

/** The most intervals between ticks on the range track. */
const MAX_TICK_INTERVALS = 12;

/** The most intervals between labelled ticks, for a narrow range track. */
const MAX_MAJOR_INTERVALS = 5;

/** The scale of the range track, in seconds. A major tick keeps its label on a narrow track. */
interface RangeScale {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly major: number;
}

/** The intervals of a step between `low` and `high`, on whole steps. */
const intervalsOf = (low: number, high: number, step: number): number =>
  Math.ceil(high / step) - Math.floor(low / step);

/** The first step whose intervals between `low` and `high` stay within `most`, or the longest step. */
const stepFor = (low: number, high: number, most: number, steps: ReadonlyArray<number>): number =>
  Option.getOrElse(
    Arr.findFirst(steps, (step) => intervalsOf(low, high, step) <= most),
    () => Option.getOrElse(Arr.last(steps), () => 3600),
  );

/**
 * The scale of the range track: whole steps around the range and the goal.
 * The step keeps the ticks to 13 or less. The major step is a multiple of
 * the step and keeps the labelled ticks of a narrow track to 6 or less.
 */
const rangeScale = (prediction: RacePrediction, goal: number | null): RangeScale => {
  const low = Math.min(prediction.lowSeconds, goal ?? prediction.lowSeconds) - 60;
  const high = Math.max(prediction.highSeconds, goal ?? prediction.highSeconds) + 60;
  const step = stepFor(low, high, MAX_TICK_INTERVALS, TICK_STEPS);
  const major = stepFor(
    low,
    high,
    MAX_MAJOR_INTERVALS,
    Arr.filter(TICK_STEPS, (candidate) => candidate % step === 0),
  );
  return { min: Math.floor(low / step) * step, max: Math.ceil(high / step) * step, step, major };
};

/** The ticks of a range scale, in seconds. */
const scaleTicks = (scale: RangeScale): ReadonlyArray<number> =>
  Arr.makeBy(
    Math.round((scale.max - scale.min) / scale.step) + 1,
    (index) => scale.min + index * scale.step,
  );

/** A tick label of the range track: whole minutes as `1:24` or `24`. */
const tickText = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}:${Str.padStart(2, "0")(String(rest))}` : String(rest);
};

/**
 * The predicted finish range on a time axis: bounded ticks, the range as
 * a band with olive ends, the likely time inside it, and the goal as an ink
 * line with its label.
 */
const rangeTrack = <M>(h: Html.H<M>, prediction: RacePrediction, goal: number | null) => {
  const scale = rangeScale(prediction, goal);
  const at = (seconds: number): string =>
    `${(((seconds - scale.min) / (scale.max - scale.min)) * 100).toFixed(2)}%`;
  const low = prediction.lowSeconds;
  const high = prediction.highSeconds;
  return h.div
    .class("rr-plan-range")
    .attrs({
      role: "img",
      "aria-label": `Predicted ${clockText(low)} to ${clockText(high)}, goal ${clockText(goal)}`,
    })
    .children(
      h.div.class("rr-plan-range-axis").children(
        h.span.class("rr-plan-range-base"),
        Arr.map(scaleTicks(scale), (tick) =>
          h.span
            .key(String(tick))
            .class("rr-plan-range-tick")
            .attr("data-major", String(tick % scale.major === 0))
            .style({ left: at(tick) })
            .children(h.small(tickText(tick))),
        ),
        h.span
          .class("rr-plan-range-band")
          .style({ left: at(low), width: `calc(${at(high)} - ${at(low)})` }),
        h.span.class("rr-plan-range-end").style({ left: at(low) }),
        h.span.class("rr-plan-range-end").style({ left: at(high) }),
        h.span.class("rr-plan-range-mid").style({ left: at(prediction.seconds) }),
        goal === null
          ? null
          : h.span
              .class("rr-plan-range-goal")
              .style({ left: at(goal) })
              .children(h.small(h.span("Goal"), clockText(goal))),
      ),
    );
};

/** The days left until a race, or `null` without a race, a clock, or after the race. */
const daysLeftOf = (race: GoalRace | null, today: string | null): number | null => {
  const days = race === null || today === null ? null : daysBetween(today, race.date);
  return days === null || days < 0 ? null : days;
};

/** The head of the goal card: the race tag, the days to go, the race and its date. */
const goalHead = <M>(h: Html.H<M>, model: PlanModel) => {
  const race = model.goalRace;
  const daysLeft = daysLeftOf(race, model.todayDate);
  return [
    h.div
      .key("tags")
      .class("rr-plan-goal-tags")
      .children(
        h.span.class("rr-plan-tag").children("A race"),
        daysLeft === null
          ? null
          : h.span
              .class("rr-micro")
              .children(`${daysLeft} ${daysLeft === 1 ? "day" : "days"} to go`),
      ),
    h.div
      .key("name")
      .class("rr-plan-goal-name")
      .children(
        h.h2(race?.name ?? RACE_NAMES[model.distance]),
        race === null ? null : h.span(dateText(race.date)),
      ),
  ];
};

/** The facts below the predicted range: the midpoint and its gap to the goal. */
const rangeFacts = (
  prediction: RacePrediction | null,
  goal: number | null,
): ReadonlyArray<string> => {
  if (prediction === null) {
    return ["No prediction"];
  }
  const mid = (prediction.lowSeconds + prediction.highSeconds) / 2;
  const midpoint = `Midpoint ${clockText(mid)}`;
  return goal === null ? [midpoint] : [midpoint, `${signedSecondsText(mid - goal)} vs target`];
};

/** The CP now, the CP that the goal needs, and the gap, with the numbers in one column. */
const cpRows = (
  cpWatts: number | null,
  targetCp: number | null,
): ReadonlyArray<readonly [string, string]> => [
  ["Now", numberText(cpWatts)],
  ...(targetCp === null ? [] : [["Target", numberText(targetCp)] as const]),
  ...(targetCp === null || cpWatts === null
    ? []
    : [["Gap", wholeChange(cpWatts, targetCp)] as const]),
];

/** Whether a goal time lies inside the predicted range. */
const goalInRange = (prediction: RacePrediction | null, goal: number | null): boolean =>
  prediction !== null &&
  goal !== null &&
  goal >= prediction.lowSeconds &&
  goal <= prediction.highSeconds;

/** The readouts of the goal card: the target, the predicted range and the CP. */
const goalStats = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  goal: number | null,
  prediction: RacePrediction | null,
  cpWatts: number | null,
  targetCp: number | null,
  unit: DistanceUnit,
) =>
  h.dl.class("rr-plan-goal-stats").children(
    h.div.children(
      h.dt("Target"),
      h.dd.class("rr-plan-goal-value").children(clockText(goal)),
      h.dd.children(
        `${paceNumber(goal === null ? null : goal / (RACE_METRES[distance] / 1000), unit)} /${unit}`,
      ),
    ),
    h.div.children(
      h.dt("Predicted range"),
      h.dd
        .class("rr-plan-goal-value")
        .children(
          prediction === null
            ? "-"
            : [
                clockText(prediction.lowSeconds),
                h.small(" to "),
                clockText(prediction.highSeconds),
              ],
        ),
      h.dd
        .attr("data-tone", goalInRange(prediction, goal) ? "in" : undefined)
        .class("rr-plan-goal-facts")
        .children(
          Arr.map(rangeFacts(prediction, goal), (fact, index) =>
            h.span.key(String(index)).children(fact),
          ),
        ),
    ),
    h.div.children(
      h.dt("CP W"),
      h.dd.children(
        h.dl
          .class("rr-plan-cp")
          .children(
            Arr.map(cpRows(cpWatts, targetCp), ([name, value]) =>
              h.div.key(name).children(h.dt(name), h.dd(value)),
            ),
          ),
      ),
    ),
  );

/**
 * The race goal card: the race and its date, the target with its pace, the
 * predicted range with its midpoint, the CP now against the CP that the goal
 * needs, and the range on a time axis.
 */
const goalCard = (
  h: Html.H<PlanMessage>,
  model: PlanModel,
  prediction: RacePrediction | null,
  cpWatts: number | null,
  unit: DistanceUnit,
) => {
  const goal = activeGoalOf(model);
  const targetCp =
    prediction === null || goal === null
      ? null
      : goalCpWatts(model.distance, goal, prediction.economy);
  return h.section
    .class("rr-card", "rr-plan-goal")
    .attr("aria-label", "Race goal")
    .children(
      goalHead(h, model),
      goalStats(h, model.distance, goal, prediction, cpWatts, targetCp, unit),
      prediction === null ? null : rangeTrack(h, prediction, goal),
    );
};

/** Accessible label of one week in the season strip. */
const weekAriaLabel = (week: SeasonWeek): string => {
  const tags = [...(week.isDeload ? ["Deload"] : []), ...(week.isBRace ? ["B-race"] : [])];
  const suffix = tags.length === 0 ? "" : `, ${Arr.join(tags, ", ")}`;
  return `Week ${week.week}, ${PHASE_NAMES[week.phase]}${suffix}, load ${week.load}`;
};

/** The short name of each change in the tag of a changed week. */
const CHANGE_TAGS: Readonly<Record<PlanAdaptationKind, string>> = {
  vacation: "vacation",
  illness: "illness",
  missed_week: "missed week",
  b_race: "B-race",
};

/** The weeks of a block that an adaptation covers, first and last, or `null`. */
const coveredWeeks = (
  weeks: ReadonlyArray<PlanBlockWeek>,
  adaptation: PlanAdaptation | null,
): readonly [number, number] | null => {
  if (adaptation === null) {
    return null;
  }
  const first = weekOfDate(weeks, adaptation.startDate);
  const last = weekOfDate(weeks, adaptation.endDate);
  return first === null || last === null ? null : [first, last];
};

/** A phase of the season. */
type Phase = SeasonWeek["phase"];

/**
 * The phase that the band of each week shows. With `joinRace`, a race week
 * joins the band of the week before it, because the race column after the
 * strip marks the race. The week keeps its stored phase.
 */
const bandPhases = (weeks: ReadonlyArray<SeasonWeek>, joinRace: boolean): ReadonlyArray<Phase> => {
  let previous: Phase | null = null;
  return Arr.map(weeks, (week) => {
    const phase = joinRace && week.phase === "race" && previous !== null ? previous : week.phase;
    previous = phase;
    return phase;
  });
};

/** The weeks from `index` on that share the band phase of the week at `index`. */
const phaseRun = (phases: ReadonlyArray<Phase>, index: number): number => {
  const phase = phases[index];
  let count = 0;
  while (phases[index + count] === phase && phase !== undefined) {
    count += 1;
  }
  return count;
};

/** The tag below a week: its number, with the change, the B-race or the deload. */
const weekTag = (
  week: SeasonWeek,
  change: string | null,
): { readonly text: string; readonly tone: string | undefined } => {
  if (change !== null) {
    return { text: `W${week.week}, ${change}`, tone: "changed" };
  }
  if (week.isBRace) {
    return { text: `W${week.week}, B-race`, tone: "b-race" };
  }
  return { text: week.isDeload ? `W${week.week}, deload` : `W${week.week}`, tone: undefined };
};

/** The inputs of one column of the season strip. */
interface WeekColumn {
  readonly week: SeasonWeek;
  readonly band: Phase;
  readonly before: SeasonWeek | null;
  readonly change: string | null;
  readonly first: boolean;
  readonly last: boolean;
  readonly run: number;
  readonly current: boolean;
  readonly longRun: number | null;
}

/** The height of a bar for a load, in pixels. */
const barHeight = (load: number, peak: number): string =>
  `${Math.max(2, Math.round((load / peak) * SEASON_BAR_HEIGHT))}px`;

/** One week of the season strip: the phase band, the load bar, the load and the tag. */
const weekColumn = <M>(h: Html.H<M>, column: WeekColumn, peak: number, unit: DistanceUnit) => {
  const { week, before } = column;
  const tag = weekTag(week, column.change);
  return h.div
    .key(String(week.week))
    .class("rr-plan-week")
    .attrs({
      role: "listitem",
      "data-phase": column.band,
      "data-first": String(column.first),
      "data-last": String(column.last),
      "data-changed": String(before !== null),
      "data-deload": String(week.isDeload),
      "data-b-race": String(week.isBRace),
      "aria-current": column.current ? "true" : undefined,
      "aria-label": weekAriaLabel(week),
    })
    .children(
      h.div
        .class("rr-plan-phase")
        .attr("aria-hidden", "true")
        .children(
          column.first ? h.span(PHASE_NAMES[column.band], " ", h.small(`${column.run} wk`)) : null,
        ),
      h.div
        .class("rr-plan-week-body")
        .children(
          h.div
            .class("rr-plan-bar-area")
            .children(
              h.span.class("rr-plan-bar").style({ height: barHeight(week.load, peak) }),
              before === null
                ? null
                : h.span
                    .class("rr-plan-bar-before")
                    .style({ height: barHeight(before.load, peak) }),
              column.current ? h.span.class("rr-plan-now").children("Now") : null,
            ),
          h.span.class("rr-plan-week-load").children(`${week.load} load`),
          column.longRun === null
            ? null
            : h.span
                .class("rr-plan-week-sub")
                .children(
                  column.longRun > 0 ? `Long ${planDistance(column.longRun, unit)} ${unit}` : "",
                ),
          h.span.class("rr-plan-week-tag").attr("data-tone", tag.tone).children(tag.text),
        ),
    );
};

/** The flag of the race column, as the Paper design draws it. */
const raceFlag = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 34 60", width: "34", height: "60", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M9 58V4",
      stroke: "var(--color-ink)",
      "stroke-width": "2",
      "stroke-linecap": "round",
    }),
    h.path.attrs({ d: "M10 5h18l-5 7 5 7H10z", fill: "var(--color-ink)" }),
  );

/** The race at the end of the season strip: its date, distance, goal time and name. */
const raceColumn = <M>(h: Html.H<M>, race: GoalRace, unit: DistanceUnit) =>
  h.div
    .class("rr-plan-race")
    .attrs({ role: "group", "aria-label": `Race, ${race.name}, ${dateText(race.date)}` })
    .children(
      h.div
        .class("rr-plan-phase")
        .attr("data-phase", "race")
        .children(h.span("Race ", h.small(dayMonthText(race.date)))),
      h.div
        .class("rr-plan-week-body")
        .children(
          h.div.class("rr-plan-bar-area").children(raceFlag(h)),
          h.span.class("rr-plan-week-load").children(distanceText(race.distanceKm * 1000, unit, 1)),
          h.span.class("rr-plan-week-sub").children(clockText(race.targetMinSec)),
          h.span.class("rr-plan-week-tag").attr("data-tone", "race").children(race.name),
        ),
    );

/** The legend of the season strip. The change marks show only while a change is previewed. */
const seasonLegend = <M>(h: Html.H<M>, previewing: boolean) =>
  h.div
    .class("rr-legend")
    .children(
      h.span
        .key("planned")
        .children(h.i.class("rr-swatch").attr("data-mark", "planned"), "Planned load"),
      previewing
        ? [
            h.span
              .key("after")
              .children(h.i.class("rr-swatch").attr("data-mark", "after"), "After change"),
            h.span
              .key("before")
              .children(h.i.class("rr-swatch").attr("data-mark", "before"), "Before change"),
          ]
        : null,
    );

/** The load of all weeks of a season. */
const loadOf = (weeks: ReadonlyArray<SeasonWeek>): number =>
  Arr.reduce(weeks, 0, (sum, week) => sum + week.load);

/** The season of a block, the change that the editor previews, and the season after it. */
const seasonPreview = (model: PlanModel, block: PlanBlock) => {
  const applied = seasonOf(block.weeks);
  const proposal = model.previewing ? proposalOf(model, block) : null;
  const after = proposal === null ? null : withAdaptation(block, proposal);
  return {
    applied,
    proposal,
    preview: after === null ? applied : seasonOf(after.weeks),
    weeks: after === null ? block.weeks : after.weeks,
  };
};

/**
 * The season card: a phase band over the 12 weeks, a load bar per week, and
 * the race at the end. A previewed change shows the new load in wheat over
 * a dashed outline of the old load. The strip shows the block weeks as they
 * are: each adaptation is already in them.
 */
const seasonCard = (
  h: Html.H<PlanMessage>,
  model: PlanModel,
  block: PlanBlock,
  unit: DistanceUnit,
) => {
  const { applied, proposal, preview, weeks: shownWeeks } = seasonPreview(model, block);
  const changed = Arr.map(planDiff(applied, preview), (row) => row.week);
  const covered = coveredWeeks(block.weeks, proposal);
  const currentWeek = activeWeekNumber(block.weeks, model.todayDate);
  const peak = Arr.reduce([...applied, ...preview], 1, (high, week) => Math.max(high, week.load));
  const bands = bandPhases(preview, model.goalRace !== null);
  const longRuns = Arr.some(shownWeeks, (week) => week.longRunKm > 0);
  const longRunOf = (week: number): number | null =>
    longRuns
      ? Option.getOrElse(
          Option.map(
            Arr.findFirst(shownWeeks, (item) => item.weekNumber === week),
            (item) => item.longRunKm,
          ),
          () => 0,
        )
      : null;
  const changeOf = (week: number): string | null => {
    if (proposal === null || !Arr.contains(changed, week)) {
      return null;
    }
    return covered !== null && week >= covered[0] && week <= covered[1]
      ? CHANGE_TAGS[proposal.kind]
      : "return";
  };
  return h.section
    .class("rr-card", "rr-plan-season")
    .attr("aria-label", "Season")
    .children(
      h.div
        .class("rr-plan-card-head")
        .children(
          h.div
            .class("rr-plan-card-name")
            .children(
              h.h2("12-week season"),
              proposal === null ? h.span(`Load ${groupedText(loadOf(applied))}`) : null,
            ),
          seasonLegend(h, proposal !== null),
        ),
      h.div
        .class("rr-chart-scroll")
        .attrs({ tabindex: "0", role: "region", "aria-label": "12-week season strip" })
        .children(
          h.div.class("rr-plan-strip").children(
            h.div
              .class("rr-plan-weeks")
              .attrs({ role: "list", "aria-label": "12-week season" })
              .children(
                Arr.map(preview, (week, index) =>
                  weekColumn(
                    h,
                    {
                      week,
                      band: bands[index] ?? week.phase,
                      before: Arr.contains(changed, week.week) ? (applied[index] ?? null) : null,
                      change: changeOf(week.week),
                      first: bands[index - 1] !== bands[index],
                      last: bands[index + 1] !== bands[index],
                      run: phaseRun(bands, index),
                      current: week.week === currentWeek,
                      longRun: longRunOf(week.week),
                    },
                    peak,
                    unit,
                  ),
                ),
              ),
            model.goalRace === null ? null : raceColumn(h, model.goalRace, unit),
          ),
        ),
    );
};

/** The kinds of a plan change in the order of the Paper design, with their segment names. */
const CHANGE_KINDS: ReadonlyArray<readonly [PlanAdaptationKind, string]> = [
  ["illness", "Illness"],
  ["vacation", "Vacation"],
  ["b_race", "Add B-Race"],
  ["missed_week", "Missed week"],
];

/** The calendar glyph of a plan change, as the Paper design draws it. */
const calendarGlyph = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({
      viewBox: "0 0 20 20",
      width: "18",
      height: "18",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "aria-hidden": "true",
    })
    .style({ flex: "none" })
    .children(
      h.rect.attrs({ x: "3", y: "4.5", width: "14", height: "12", rx: "2.5" }),
      h.path.attrs({ d: "M3 8.5h14M7 2.8v3M13 2.8v3" }),
    );

/**
 * The change that the editor holds: its kind, its days, its dates and its
 * first week. The dates wait for the clock: before it, a starter season has
 * draft dates only.
 */
const changeTrigger = (
  h: Html.H<PlanMessage>,
  model: PlanModel,
  block: PlanBlock,
  weeks: ReadonlyArray<number>,
) => {
  const proposal = proposalOf(model, block);
  const days = proposal === null ? null : daysBetween(proposal.startDate, proposal.endDate);
  const dated = proposal !== null && model.startDate !== null;
  return h.div.class("rr-plan-trigger").children(
    calendarGlyph(h),
    h.p.children(
      ADAPTATION_NAMES[model.changeKind],
      days === null ? null : `, ${days + 1} ${days === 0 ? "day" : "days"}`,
      dated ? [" ", h.span(`(${rangeText(proposal.startDate, proposal.endDate)})`)] : null,
    ),
    h.label.class("rr-select-field").children(
      "From",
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
  );
};

/**
 * The before and after table of a plan change: the load of the season, and a
 * row per changed week, with its dates when `dated`.
 */
const diffTable = <M>(
  h: Html.H<M>,
  block: PlanBlock,
  dated: boolean,
  before: ReadonlyArray<SeasonWeek>,
  after: ReadonlyArray<SeasonWeek>,
) => {
  const cells = (from: number, to: number) => [
    groupedText(from),
    groupedText(to),
    wholeChange(from, to),
  ];
  return compareTable(h, {
    label: "Plan change",
    columns: ["Measure", "Before", "After", "Change"],
    strong: [1, 2],
    rows: [
      { key: "season", name: "Season load", cells: cells(loadOf(before), loadOf(after)) },
      ...Arr.map(planDiff(before, after), (row) => {
        const start = dated ? weekStart(block.weeks, row.week) : null;
        return {
          key: String(row.week),
          name: `Week ${row.week} load`,
          note: start === null ? undefined : rangeText(start, addDays(start, 6)),
          cells: cells(row.before, row.after),
        };
      }),
    ],
  });
};

/**
 * The adaptations of the plan. Each adaptation of this visit has a Remove
 * button. An adaptation that came with the plan is already in the block
 * weeks, and the editor has no block from before it, so it has no button.
 */
const changeList = (h: Html.H<PlanMessage>, block: PlanBlock, firstNew: number, old: boolean) =>
  h.div.class("rr-plan-changes").children(
    h.p.attr("aria-hidden", "true").children("Applied changes"),
    h.ul.attr("aria-label", "Applied changes").children(
      Arr.map(block.adaptations, (adaptation, index) => {
        const week = weekOfDate(block.weeks, adaptation.startDate);
        const name = `${ADAPTATION_NAMES[adaptation.kind]}, ${week === null ? adaptation.startDate : `week ${week}`}`;
        return h.li.key(adaptation.id).children(
          h.span(name),
          index < firstNew
            ? null
            : h.button
                .attrs({ type: "button", "aria-label": `Remove ${name}` })
                .class("rr-button", "rr-button-quiet")
                .disabled(old)
                .on("click", PlanMessage.RemovedChange({ index }))
                .children("Remove"),
        );
      }),
    ),
  );

/** The segmented control of the kind of a plan change. */
const changeKindTabs = (h: Html.H<PlanMessage>, model: PlanModel) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "group", "aria-label": "Change" })
    .children(
      Arr.map(CHANGE_KINDS, ([kind, label]) =>
        h.button
          .key(kind)
          .class("rr-tab")
          .attrs({ type: "button", "aria-pressed": ariaFlag(kind === model.changeKind) })
          .on("click", PlanMessage.ChoseChangeKind({ value: kind }))
          .children(label),
      ),
    );

/** The actions of a plan change: undo, and preview, or cancel and apply while it shows. */
const adaptActions = (h: Html.H<PlanMessage>, model: PlanModel, old: boolean) => {
  const undo = model.history.length;
  const action = (key: string, quiet: boolean, message: PlanMessage, text: string) =>
    h.button
      .key(key)
      .attr("type", "button")
      .class("rr-button", quiet && "rr-button-quiet")
      .disabled(old && (key === "undo" || key === "apply"))
      .on("click", message)
      .children(text);
  return h.div
    .class("rr-plan-adapt-actions")
    .children(
      undo === 0
        ? null
        : action(
            "undo",
            true,
            PlanMessage.UndidChanges(),
            `Undo ${undo} ${undo === 1 ? "change" : "changes"}`,
          ),
      model.previewing
        ? [
            action("discard", true, PlanMessage.DiscardedChange(), "Cancel"),
            action("apply", false, PlanMessage.AppliedChange(), "Apply plan change"),
          ]
        : action("preview", false, PlanMessage.PreviewedChange(), "Preview change"),
    );
};

/**
 * The adapt plan card: the kind of a change, its days and its first week,
 * the preview of the changed weeks, the applied changes, and the actions.
 * A change applies only after its preview.
 */
const adaptCard = (h: Html.H<PlanMessage>, model: PlanModel, block: PlanBlock, old: boolean) => {
  const { applied, proposal, preview } = seasonPreview(model, block);
  const rows = planDiff(applied, preview);
  return h.section
    .class("rr-card", "rr-plan-adapt")
    .attr("aria-label", "Adapt plan")
    .children(
      h.div
        .class("rr-plan-card-head")
        .children(h.h2.class("rr-plan-card-name").children("Adapt plan"), changeKindTabs(h, model)),
      changeTrigger(h, model, block, changeWeeks(applied)),
      proposal === null ? null : diffTable(h, block, model.startDate !== null, applied, preview),
      block.adaptations.length === 0
        ? null
        : changeList(h, block, firstNewAdaptation({ block, history: model.history }), old),
      h.div
        .class("rr-plan-adapt-foot")
        .children(
          h.p.children(
            proposal === null
              ? null
              : `${rows.length} ${rows.length === 1 ? "week changes" : "weeks change"}`,
          ),
          adaptActions(h, model, old),
        ),
    );
};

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

/** The share of the CP of a power, in percent, or `null`. */
const cpShare = (watts: number | null, cpWatts: number | null): number | null =>
  watts === null || cpWatts === null || cpWatts <= 0 ? null : (watts / cpWatts) * 100;

/** The column heads of the split targets, with the numeric columns aligned to the right. */
const splitColumns = (unit: DistanceUnit): ReadonlyArray<readonly [string, boolean]> => [
  ["Segment", false],
  ["Fuel", false],
  ["Target W", true],
  ["% CP", true],
  [`Est. pace /${unit}`, true],
  ["Split", true],
  ["Cumulative", true],
];

/** A share of the CP as `94%`, or `-`. */
const shareText = (share: number | null): string =>
  share === null ? "-" : `${numberText(share)}%`;

/** One row of the split targets, with the texts that the table shows. */
interface SplitRow {
  readonly label: string;
  readonly gels: ReadonlyArray<string>;
  readonly watts: number | null;
  readonly share: number | null;
  readonly speed: number | null;
  readonly seconds: number | null;
  readonly cumulative: number | null;
}

/** The split rows of a race at a goal time, with the gels numbered along the race. */
const splitRows = (
  distance: RaceDistance,
  targetSec: number | null,
  economy: number | null,
  cpWatts: number | null,
  unit: DistanceUnit,
): ReadonlyArray<SplitRow> => {
  const splits = raceSplits(distance);
  const weightedMetres = Arr.reduce(
    splits,
    0,
    (sum, split) => sum + ((split.toKm - split.fromKm) * 1000) / split.share,
  );
  const gels = Arr.flatMap(splits, (split) => split.fuelKm);
  let running: number | null = 0;
  return Arr.map(splits, (split, index) => {
    const metrics = splitMetrics(
      (split.toKm - split.fromKm) * 1000,
      split.share,
      targetSec,
      weightedMetres,
      economy,
    );
    running = running === null || metrics.seconds === null ? null : running + metrics.seconds;
    return {
      label:
        index > 0 && index === splits.length - 1
          ? `${planDistance(split.fromKm, unit)} ${unit} to Finish`
          : `${planDistance(split.fromKm, unit)} to ${planDistance(split.toKm, unit)} ${unit}`,
      gels: Arr.map(
        split.fuelKm,
        (km) => `Gel ${gels.indexOf(km) + 1} at ${planDistance(km, unit)} ${unit}`,
      ),
      watts: metrics.watts,
      share: cpShare(metrics.watts, cpWatts),
      speed: metrics.speed,
      seconds: metrics.seconds,
      cumulative: running,
    };
  });
};

/** One row of the split targets. A split above the CP shows in deep heather. */
const splitRow = <M>(h: Html.H<M>, row: SplitRow, index: number, unit: DistanceUnit) =>
  h.tr
    .key(String(index))
    .attr("data-over", row.share !== null && row.share > 100 ? "true" : undefined)
    .children(
      h.th.attr("scope", "row").children(row.label),
      h.td.children(Arr.map(row.gels, (gel) => h.span.key(gel).class("rr-plan-gel").children(gel))),
      h.td.class("rr-num", "rr-plan-power").children(numberText(row.watts)),
      h.td.class("rr-num", "rr-plan-share").children(shareText(row.share)),
      h.td.class("rr-num").children(paceNumber(paceSecPerKm(row.speed), unit)),
      h.td.class("rr-num").children(clockText(row.seconds)),
      h.td.class("rr-num", "rr-plan-power").children(clockText(row.cumulative)),
    );

/** The total row of the split targets: the distance, the gels, the mean power, the pace and the time. */
const splitTotal = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  rows: ReadonlyArray<SplitRow>,
  targetSec: number | null,
  cpWatts: number | null,
  unit: DistanceUnit,
) => {
  const gels = Arr.reduce(rows, 0, (sum, row) => sum + row.gels.length);
  const work = Arr.reduce(rows, 0, (sum, row) => sum + (row.watts ?? 0) * (row.seconds ?? 0));
  const known = Arr.every(rows, (row) => row.watts !== null && row.seconds !== null);
  const averageWatts = known && targetSec !== null && targetSec > 0 ? work / targetSec : null;
  const km = RACE_METRES[distance] / 1000;
  const gelText = gels === 0 ? "" : `, ${gels} ${gels === 1 ? "gel" : "gels"}`;
  return h.tr(
    h.th.attr("scope", "row").children("Total and average"),
    h.td(`${planDistance(km, unit)} ${unit}${gelText}`),
    h.td.class("rr-num", "rr-plan-power").children(numberText(averageWatts)),
    h.td.class("rr-num", "rr-plan-share").children(shareText(cpShare(averageWatts, cpWatts))),
    h.td.class("rr-num").children(paceNumber(targetSec === null ? null : targetSec / km, unit)),
    h.td,
    h.td.class("rr-num", "rr-plan-total").children(clockText(targetSec)),
  );
};

/**
 * The split targets of the race: a row per split with its target power,
 * its share of the CP, the pace, the split time, the time so far and the
 * gels, and a total row.
 */
const powerPlanCard = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  goalSec: number | null,
  prediction: RacePrediction | null,
  cpWatts: number | null,
  unit: DistanceUnit,
) => {
  const targetSec = goalSec ?? prediction?.seconds ?? null;
  const rows = splitRows(distance, targetSec, prediction?.economy ?? null, cpWatts, unit);
  return h.section
    .class("rr-card", "rr-plan-splits")
    .attr("aria-label", "Race power plan")
    .children(
      h.div.class("rr-plan-splits-head").children(h.h2("Split targets")),
      h.div
        .class("rr-table-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Race power plan table" })
        .children(
          h.table
            .class("rr-plan-split-table")
            .attr("aria-label", "Race power plan")
            .children(
              h.thead(
                h.tr(
                  Arr.map(splitColumns(unit), ([label, numeric]) =>
                    h.th
                      .key(label)
                      .attr("scope", "col")
                      .class(numeric && "rr-num")
                      .children(label),
                  ),
                ),
              ),
              h.tbody(Arr.map(rows, (row, index) => splitRow(h, row, index, unit))),
              h.tfoot(splitTotal(h, distance, rows, targetSec, cpWatts, unit)),
            ),
        ),
    );
};

/** What the save status shows: a save on its way, a saved plan, the starter plan, invalid goal, or a failure. */
type SaveView = "saving" | "saved" | "starter" | "invalid" | "failed";

/** The save view of a model. A plan with an invalid goal never shows as saved. */
const saveView = (
  model: Pick<PlanModel, "saves" | "goalInvalid" | "goal" | "distance">,
  hasSavedPlan: boolean,
): SaveView => {
  const state = shownEditState(model.saves);
  if (state !== "saved") {
    return state;
  }
  if (model.goalInvalid || parseGoalClock(model.goal, model.distance) === null) {
    return "invalid";
  }
  return model.saves.stored > 0 || hasSavedPlan ? "saved" : "starter";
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
  model: Pick<PlanModel, "saves" | "goalInvalid" | "goal" | "distance">,
  hasSavedPlan: boolean,
  old: boolean,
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
          .children(
            model.saves.failure === null
              ? "Plan not saved."
              : `Plan not saved. ${model.saves.failure}`,
          ),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet", "rr-button-sm")
          .disabled(old)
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
 * race or goal time, saves the whole plan with `PUT /plan`. `old` tells that
 * the plan is older than its last read. The editor computes each save from the
 * plan, so no save starts then, and a new goal time waits for `Retry`.
 */
const PlanEditor = Html.component({
  name: "PlanEditor",
  props: Schema.Struct({
    userId: Schema.String,
    saved: Schema.NullOr(TrainingPlan),
    old: Schema.Boolean,
    shown: Schema.Boolean,
  }),
  model: PlanModel,
  message: PlanMessage,
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
  },
})
  .make({
    init: ($) =>
      $.set(initialModel($.props.saved)).run(
        StartSeason.make({}),
        PlanSave.set($.props.userId, null),
      ),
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
        const saves = withSending(withEdit($.model.saves));
        return $.evolve({
          distance: value,
          goal: clockText(goalSec),
          goalInvalid: false,
          goalRace,
          block,
          saves,
        }).run(...sendEdit($.props.userId, saves, goalRace, block));
      },
      UpdatedGoal: ($, { text }) =>
        $.evolve({
          goal: text,
          goalInvalid: $.model.goalInvalid && parseGoalClock(text, $.model.distance) === null,
        }),
      CommittedGoal: ($) => {
        const goalSec = parseGoalClock($.model.goal, $.model.distance);
        if (goalSec === null) {
          return $.evolve({ goalInvalid: true });
        }
        const edit = goalEdit($.model, fitnessOf($.queries.fitness), goalSec);
        if (edit === null) {
          return $.evolve({ goalInvalid: false });
        }
        const { userId } = $.props;
        const unsent = withEdit($.model.saves);
        if ($.props.old || isOld($.queries.fitness)) {
          return $.evolve({ goalInvalid: false, ...edit, saves: unsent }).run(
            tellRibbon(userId, unsent, edit.goalRace),
          );
        }
        const saves = withSending(unsent);
        return $.evolve({ goalInvalid: false, ...edit, saves }).run(
          ...sendEdit(userId, saves, edit.goalRace, edit.block),
        );
      },
      ToggledGoalEditor: ($) => $.evolve({ editingGoal: !$.model.editingGoal }),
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
        const saves = withSending(withEdit($.model.saves));
        return $.evolve({
          previewing: false,
          block: next,
          history: [...$.model.history, block],
          saves,
        }).run(...sendEdit($.props.userId, saves, $.model.goalRace, next));
      },
      DiscardedChange: ($) => $.evolve({ previewing: false }),
      RemovedChange: ($, { index }) => {
        const edit =
          $.model.block === null
            ? null
            : withoutAdaptation({ block: $.model.block, history: $.model.history }, index);
        const saves = withSending(withEdit($.model.saves));
        return edit === null
          ? $.evolve({})
          : $.evolve({ ...edit, previewing: false, saves }).run(
              ...sendEdit($.props.userId, saves, $.model.goalRace, edit.block),
            );
      },
      UndidChanges: ($) => {
        const [before] = $.model.history;
        const saves = withSending(withEdit($.model.saves));
        return before === undefined
          ? $.evolve({ previewing: false })
          : $.evolve({
              block: before,
              history: [],
              previewing: false,
              saves,
            }).run(...sendEdit($.props.userId, saves, $.model.goalRace, before));
      },
      RetriedSave: ($) => {
        const block = currentBlock($.model, fitnessOf($.queries.fitness));
        const saves = withSending($.model.saves);
        return block === null
          ? $.evolve({})
          : $.evolve({ block, saves }).run(
              ...sendEdit($.props.userId, saves, $.model.goalRace, block),
            );
      },
      SavedPlan: ($, { edit, document }) => {
        const saves = withStored($.model.saves, edit);
        return $.evolve({ saves }).run(
          StorePlan.make({ userId: $.props.userId, document }),
          tellRibbon($.props.userId, saves, $.model.goalRace),
        );
      },
      FailedPlan: ($, { edit, reason }) => {
        const saves = withFailure($.model.saves, edit, reason);
        return $.evolve({ saves }).run(tellRibbon($.props.userId, saves, $.model.goalRace));
      },
    },
    view: (h, model) => {
      const fitness = shownValue(h.queries.fitness);
      const runs = shownRuns(h.queries.runs) ?? [];
      const settings = shownSettings(h.queries.settings);
      const unit = unitOf(h.queries.settings);
      const old = h.props.old || isOld(h.queries.fitness);
      const block = shownBlock(model, latestFitness(fitness));
      const cpWatts = cpOf(fitness, settings);
      const prediction = predictRace(model.distance, cpWatts, runs);
      const problem = model.goalInvalid && parseGoalClock(model.goal, model.distance) === null;
      return h.div.class("rr-plan").children(
        h.div
          .class("rr-page-head")
          .children(
            pageHeading(h, "Training plan"),
            h.div
              .class("rr-plan-actions")
              .children(
                saveStatus(h, model, h.props.saved !== null, old),
                goalEditor(h, model, problem, old),
              ),
          ),
        h.props.old
          ? notRefreshed(h)
          : oldBanner(h, [h.queries.fitness, h.queries.settings, h.queries.runs]),
        problem
          ? h.p
              .class("rr-alert", "rr-plan-problem")
              .attrs({ id: "plan-goal-problem", role: "alert" })
              .children(GOAL_PROBLEM)
          : null,
        WeekTable(h, {
          key: `week-${h.props.userId}`,
          props: { userId: h.props.userId, weeks: model.block?.weeks ?? [], shown: h.props.shown },
        }),
        goalCard(h, model, prediction, cpWatts, unit),
        seasonCard(h, model, block, unit),
        h.div.class("rr-plan-bottom").children(
          adaptCard(h, model, block, old),
          CpUpdateCard(h, {
            key: `cp-update-${h.props.userId}`,
            props: { userId: h.props.userId },
          }),
        ),
        powerPlanCard(h, model.distance, activeGoalOf(model), prediction, cpWatts, unit),
        unsavedChanges(h, h.props.shown && isUnsaved(model)),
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
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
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

import type { GoalRace, TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "./clock.ts";
import { effectiveCp } from "./criticalPower.ts";
import { dayIn, timeZoneOf } from "./days.ts";
import { clockText, numberText, MISSING } from "./format.ts";
import {
  GetFitness,
  GetPlan,
  GetPrediction,
  GetSettings,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "./leveret.ts";
import { daysBetween, goalSeconds, raceInText } from "./plan.ts";
import { PlanSave, type PlanSaveState } from "./planSave.ts";
import { predictionFor, rangeTextOf } from "./prediction.ts";
import { HeaderPlace, type HeaderSync, readSync, workspaceHeader } from "./workspaceHeader.ts";

/** The readouts of the plan header. A missing value is `-`, which the header does not show. */
interface PlanReadouts {
  /** The name of the goal race, or `null` without one. */
  readonly goal: string | null;
  /** The time to the race, such as `in 8 weeks`, or `null` when it is not known or in the past. */
  readonly raceIn: string | null;
  readonly target: string;
  readonly predicted: string;
  readonly cp: string;
}

/**
 * The readouts of the plan header: the goal race, the time to the race, the
 * target time, the predicted range and the CP. The time to the race needs the
 * clock of the browser, so it is `null` while `now` is `null`.
 */
export const planReadouts = (
  race: GoalRace | null,
  prediction: PredictionDocument | null,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
  now: number | null,
): PlanReadouts => {
  const cp = effectiveCp(settings, fitness?.latestCpWatts ?? null)?.watts ?? null;
  const today = now === null ? null : dayIn(now, timeZoneOf(settings));
  const days = race === null || today === null ? null : daysBetween(today, race.date);
  const metres = race === null ? null : race.distanceKm * 1000;
  const predicted = metres === null ? null : predictionFor(prediction, metres);
  return {
    goal: race?.name ?? null,
    raceIn: days === null || days < 0 ? null : days === 0 ? "today" : `in ${raceInText(days)}`,
    target: race === null ? MISSING : clockText(goalSeconds(race)),
    predicted: predicted === null ? MISSING : rangeTextOf(predicted),
    cp: cp === null ? MISSING : `${numberText(cp)} W`,
  };
};

/** The sync state of the header: the open write of the page first, else a failed read of the plan. */
const syncStateOf = (
  save: PlanSaveState,
  plan: AsyncResult.AsyncResult<unknown, unknown>,
): HeaderSync | null => {
  if (save !== null) {
    return save.kind === "saving" ? "Saving" : "Not saved";
  }
  return readSync(plan);
};

/** The goal race that the page shows: the one of its open write, else the stored one. */
const shownGoal = (plan: TrainingPlan | null, save: PlanSaveState): GoalRace | null =>
  save === null ? (plan?.goalRace ?? null) : save.goalRace;

const PlanHeaderMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
});

/** Reads the clock of the browser, for the time to the race. */
const ReadClock = Command.make("leveret/PlanHeaderReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => PlanHeaderMessage.ReadClock({ now }))),
);

/**
 * The place of a plan page. The plan page takes the name of its goal race.
 * The race page has a name, so the race comes after it as the detail.
 */
const planPlace = (
  place: HeaderPlace,
  { goal, raceIn }: PlanReadouts,
): {
  readonly place: HeaderPlace;
  readonly detail: string | null;
  readonly note: string | null;
} => {
  const note = goal === null ? null : raceIn;
  return place.page === null
    ? { place: { ...place, page: goal }, detail: null, note }
    : { place, detail: goal, note };
};

/**
 * The workspace header of the plan page and of the race page, as in the Paper
 * design: the goal race with the time to it, the target time, the predicted
 * range and the CP. The sync state shows an open or failed write of the page.
 */
export const PlanHeader = Html.component({
  name: "PlanHeader",
  props: Schema.Struct({ userId: Schema.String, place: HeaderPlace }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: PlanHeaderMessage,
  queries: {
    plan: { query: GetPlan, args: userQueryArgs },
    prediction: { query: GetPrediction, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
  reads: { save: { owner: PlanSave, select: (_model, props) => props.userId } },
})
  .make({
    init: ($) => $.set({ now: null }).run(ReadClock.make({})),
    update: {
      ReadClock: ($, { now }) => $.set({ now }),
    },
    subscriptions: () => [clockSubscription((now) => PlanHeaderMessage.ReadClock({ now }))],
    view: (h, model) => {
      const plan = shownValue(h.queries.plan)?.plan ?? null;
      const fitness = shownValue(h.queries.fitness);
      const settings = shownSettings(h.queries.settings);
      const values = planReadouts(
        shownGoal(plan, h.reads.save),
        shownValue(h.queries.prediction),
        fitness,
        settings,
        model.now,
      );
      return workspaceHeader(h, {
        label: "Plan status",
        ...planPlace(h.props.place, values),
        readouts: [
          { key: "target", label: "Target", value: values.target },
          { key: "predicted", label: "Predicted", value: values.predicted },
          { key: "cp", label: "CP", value: values.cp },
        ],
        sync: syncStateOf(h.reads.save, h.queries.plan),
      });
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetPlan.layer, GetPrediction.layer, GetFitness.layer, GetSettings.layer),
    ),
  );

import type { GoalRace, TrainingPlan } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "./clock.ts";
import { effectiveCp } from "./criticalPower.ts";
import { dayIn, timeZoneOf } from "./days.ts";
import { clockText, numberText } from "./format.ts";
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
import { predictionFor, raceName, rangeTextOf } from "./prediction.ts";

/** The text of a value that is not loaded yet. */
const MISSING = "-";

/** The readouts of the plan ribbon. A value that is not loaded yet is `-`. */
interface PlanReadouts {
  readonly goal: string;
  readonly raceIn: string;
  readonly target: string;
  readonly predicted: string;
  readonly cp: string;
}

/**
 * The readouts of the plan ribbon: the goal race distance, the time to the
 * race, the target time, the predicted range and the CP. The time to the
 * race needs the clock of the browser, so it is `-` while `now` is `null`.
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
    goal: metres === null ? MISSING : raceName(metres, settings?.distanceUnit ?? "km"),
    raceIn: days === null || days < 0 ? MISSING : raceInText(days),
    target: race === null ? MISSING : clockText(goalSeconds(race)),
    predicted: predicted === null ? MISSING : rangeTextOf(predicted),
    cp: cp === null ? MISSING : `${numberText(cp)} W`,
  };
};

/** One cell of the ribbon: an uppercase micro label and the value in ink. */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string) =>
  h.div.key(key).class("rr-ribbon-cell").attr("data-cell", key).children(h.dt(label), h.dd(value));

/**
 * The state of the plan that the dot of the first cell shows: the load of
 * `GET /plan`, or the open write of the plan page.
 */
type SyncState = "synced" | "loading" | "offline" | "saving" | "failed";

/** The colour state and the text of the dot for each sync state. */
const SYNC_DOTS: Readonly<
  Record<SyncState, { readonly dot: "synced" | "waiting" | "offline"; readonly text: string }>
> = {
  synced: { dot: "synced", text: "Synced" },
  loading: { dot: "waiting", text: "Syncing" },
  offline: { dot: "offline", text: "Offline" },
  saving: { dot: "waiting", text: "Saving" },
  failed: { dot: "offline", text: "Not saved" },
};

/** The sync state of the ribbon: the open write of the page first, else the load of the plan. */
const syncStateOf = (
  save: PlanSaveState,
  plan: AsyncResult.AsyncResult<unknown, unknown>,
): SyncState => {
  if (save !== null) {
    return save.kind;
  }
  if (AsyncResult.isSuccess(plan)) {
    return "synced";
  }
  return AsyncResult.isFailure(plan) ? "offline" : "loading";
};

/** The goal race that the page shows: the one of its open write, else the stored one. */
const shownGoal = (plan: TrainingPlan | null, save: PlanSaveState): GoalRace | null =>
  save === null ? (plan?.goalRace ?? null) : save.goalRace;

const PlanRibbonMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
});

/** Reads the clock of the browser, for the time to the race. */
const ReadClock = Command.make("leveret/PlanRibbonReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => PlanRibbonMessage.ReadClock({ now }))),
);

/**
 * The telemetry ribbon of the plan page, as in the Paper design: the goal
 * race, the time to the race, the target time, the predicted range and the
 * CP. The dot of the first cell shows the load state of the plan, or a
 * pending or failed write of the plan page.
 */
export const PlanRibbon = Html.component({
  name: "PlanRibbon",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: PlanRibbonMessage,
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
    subscriptions: () => [clockSubscription((now) => PlanRibbonMessage.ReadClock({ now }))],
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
      const sync = SYNC_DOTS[syncStateOf(h.reads.save, h.queries.plan)];
      return h.div
        .class("rr-ribbon")
        .attrs({ role: "region", "aria-label": "Plan telemetry", tabindex: "0" })
        .children(
          h.dl(
            h.div
              .key("goal")
              .class("rr-ribbon-cell")
              .attr("data-cell", "goal")
              .children(
                h.dt(
                  h.span
                    .class("rr-live")
                    .attrs({ role: "img", "aria-label": sync.text, "data-state": sync.dot }),
                  "Goal",
                ),
                h.dd(values.goal),
              ),
            cell(h, "raceIn", "Race in", values.raceIn),
            cell(h, "target", "Target", values.target),
            cell(h, "predicted", "Predicted", values.predicted),
            cell(h, "cp", "CP", values.cp),
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetPlan.layer, GetPrediction.layer, GetFitness.layer, GetSettings.layer),
    ),
  );

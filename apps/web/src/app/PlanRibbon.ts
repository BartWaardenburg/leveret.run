import type { TrainingPlan } from "@leveret/contract/Plan";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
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
import { clockText, numberText } from "./format.ts";
import { GetFitness, GetPlan, GetSettings, ListRuns, userQueryArgs } from "./leveret.ts";
import { daysBetween, isoDateOf, predictRace, RACE_NAMES, raceDistanceOf } from "./plan.ts";
import { PlanSave, type PlanSaveState } from "./planSave.ts";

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

/** The time to a race: whole weeks, or days in the last week. */
const raceInText = (days: number): string => {
  if (days < 7) {
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  const weeks = Math.floor(days / 7);
  return `${weeks} ${weeks === 1 ? "week" : "weeks"}`;
};

/**
 * The readouts of the plan ribbon: the goal race distance, the time to the
 * race, the target time, the predicted range and the CP. The time to the
 * race needs the clock of the browser, so it is `-` while `now` is `null`.
 */
export const planReadouts = (
  plan: TrainingPlan | null,
  runs: ReadonlyArray<RunSummary> | null,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
  now: number | null,
): PlanReadouts => {
  const race = plan?.goalRace ?? null;
  const distance = raceDistanceOf(race);
  const cp = effectiveCp(settings, fitness?.latestCpWatts ?? null)?.watts ?? null;
  const prediction = runs === null ? null : predictRace(distance, cp, runs);
  const days = race === null || now === null ? null : daysBetween(isoDateOf(now), race.date);
  return {
    goal: race === null ? MISSING : RACE_NAMES[distance],
    raceIn: days === null || days < 0 ? MISSING : raceInText(days),
    target: race === null ? MISSING : clockText(race.targetMinSec),
    predicted:
      prediction === null
        ? MISSING
        : `${clockText(prediction.lowSeconds)} to ${clockText(prediction.highSeconds)}`,
    cp: cp === null ? MISSING : `${numberText(cp)} W`,
  };
};

/** One cell of the ribbon: an uppercase micro label and the value in ink. */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string) =>
  h.div.key(key).class("rr-ribbon-cell").attr("data-cell", key).children(h.dt(label), h.dd(value));

/**
 * The state of the plan that the dot of the first cell shows: the load of
 * `GET /plan`, or the last save of the plan editor.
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

/** The sync state of the ribbon: a pending or failed save of the editor first, else the load of the plan. */
const syncStateOf = (
  save: PlanSaveState,
  plan: AsyncResult.AsyncResult<unknown, unknown>,
): SyncState => {
  if (save !== null && save.kind !== "saved") {
    return save.kind;
  }
  if (AsyncResult.isSuccess(plan)) {
    return "synced";
  }
  return AsyncResult.isFailure(plan) ? "offline" : "loading";
};

/**
 * The plan that the readouts show. While a save of the editor is on its way
 * or failed, the goal race is the one of the editor, not the saved one.
 */
const shownPlan = (plan: TrainingPlan | null, save: PlanSaveState): TrainingPlan | null =>
  plan === null || save === null || save.kind === "saved"
    ? plan
    : { ...plan, goalRace: save.goalRace };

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
 * pending or failed save of the plan editor.
 */
export const PlanRibbon = Html.component({
  name: "PlanRibbon",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: PlanRibbonMessage,
  queries: {
    plan: { query: GetPlan, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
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
      const plan = AsyncResult.isSuccess(h.queries.plan) ? h.queries.plan.value.plan : null;
      const runs = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : null;
      const fitness = AsyncResult.isSuccess(h.queries.fitness) ? h.queries.fitness.value : null;
      const settings = AsyncResult.isSuccess(h.queries.settings)
        ? h.queries.settings.value.settings
        : null;
      const values = planReadouts(
        shownPlan(plan, h.reads.save),
        runs,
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
      Layer.mergeAll(GetPlan.layer, ListRuns.layer, GetFitness.layer, GetSettings.layer),
    ),
  );

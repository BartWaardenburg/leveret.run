import type { Workout } from "@leveret/contract/Workout";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { type CpSource, type EffectiveCp, effectiveCp } from "../../criticalPower.ts";
import { clockText, finite, numberText } from "../../format.ts";
import { GetFitness, GetSettings, ListRuns, userQueryArgs } from "../../leveret.ts";
import { criticalPowerFit } from "../../runStats.ts";
import {
  applyEdits,
  type BalancePoint,
  DEFAULT_CP_WATTS,
  DEFAULT_W_PRIME_J,
  editsOf,
  hasRepeat,
  lowestBalance,
  type Physiology,
  STARTER_CATALOGUE,
  stripSteps,
  structureLine,
  workoutSeconds,
  workoutVerdict,
  wPrimeTrace,
} from "../../workoutCatalogue.ts";
import { ariaFlag, cardHeading } from "../../view.ts";

/** The label of the CP in the readout, by the source of the CP. */
const CP_LABELS: Readonly<Record<CpSource | "default", string>> = {
  manual: "CP (manual)",
  fitted: "CP",
  default: "CP (default)",
};

/** The limits of the builder inputs: repeat count, work minutes and work intensity. */
const LIMITS = {
  reps: { min: 1, max: 20, step: 1 },
  workMinutes: { min: 0.5, max: 60, step: 0.5 },
  workPct: { min: 50, max: 150, step: 1 },
} as const;

/** The inputs of the builder. */
const BuilderField = Schema.Literals(["reps", "workMinutes", "workPct"]);

type BuilderField = typeof BuilderField.Type;

const BuilderModel = Schema.Struct({
  workoutId: Schema.String,
  reps: Schema.Finite,
  workMinutes: Schema.Finite,
  workPct: Schema.Finite,
});

type BuilderModel = typeof BuilderModel.Type;

const BuilderMessage = UiSchema.TaggedEnum({
  ChoseWorkout: { workoutId: Schema.String },
  UpdatedField: { field: BuilderField, text: Schema.String },
  ResetWorkout: {},
});

type BuilderMessage = typeof BuilderMessage.Type;

/** The first starter workout. */
const FIRST_WORKOUT: Workout = STARTER_CATALOGUE[0] ?? {
  version: 1,
  id: "empty",
  name: "Workout",
  family: "easy",
  elements: [],
};

/** The catalogue workout with an id, or the first one. */
const workoutById = (workoutId: string): Workout =>
  Option.getOrElse(
    Arr.findFirst(STARTER_CATALOGUE, (item) => item.id === workoutId),
    () => FIRST_WORKOUT,
  );

/** The builder model of a catalogue workout without edits. */
const modelOf = (base: Workout): BuilderModel => {
  const edits = editsOf(base);
  return {
    workoutId: base.id,
    reps: edits.reps,
    workMinutes: edits.workSeconds / 60,
    workPct: edits.workPct,
  };
};

/** The workout of a builder model: the catalogue workout with the edits applied. */
const builtWorkout = (model: BuilderModel): Workout =>
  applyEdits(workoutById(model.workoutId), {
    reps: model.reps,
    workSeconds: Math.round(model.workMinutes * 60),
    workPct: model.workPct,
  });

/** A typed number inside the limits of a field, or `null` for text that is not a number. */
const fieldValue = (field: BuilderField, text: string): number | null => {
  const value = Number(text);
  if (text === "" || !Number.isFinite(value)) {
    return null;
  }
  const limit = LIMITS[field];
  return Math.min(limit.max, Math.max(limit.min, field === "reps" ? Math.round(value) : value));
};

/** The size of the W' chart, in pixels. CSS scales it to the column. */
const CHART = { width: 640, height: 72, pad: 4 };

/** The path of the W' balance over the workout. */
const balancePath = (trace: ReadonlyArray<BalancePoint>, physiology: Physiology): string => {
  const total = Arr.reduce(trace, 0, (end, point) => Math.max(end, point.seconds));
  const x = (seconds: number): number => (total > 0 ? (seconds / total) * CHART.width : 0);
  const y = (joules: number): number => {
    const share = Math.min(1, Math.max(0, joules / physiology.wPrimeJoules));
    return CHART.pad + (1 - share) * (CHART.height - 2 * CHART.pad);
  };
  return Arr.join(
    Arr.map(
      trace,
      (point, index) =>
        `${index === 0 ? "M" : "L"}${x(point.seconds).toFixed(1)} ${y(point.joules).toFixed(1)}`,
    ),
    "",
  );
};

/** The W' chart: a hairline at empty W' and the balance line in olive. */
const balanceChart = <M>(
  h: Html.H<M>,
  trace: ReadonlyArray<BalancePoint>,
  physiology: Physiology,
) =>
  h.div.class("rr-wprime").children(
    h.svg
      .attrs({
        viewBox: `0 0 ${CHART.width} ${CHART.height}`,
        width: String(CHART.width),
        height: String(CHART.height),
        role: "img",
        "aria-label": "W' balance over the workout",
        preserveAspectRatio: "none",
      })
      .children(
        h.line.attrs({
          x1: "0",
          x2: String(CHART.width),
          y1: String(CHART.height - CHART.pad),
          y2: String(CHART.height - CHART.pad),
          stroke: palette.line,
          "stroke-width": "1",
        }),
        h.path.attrs({
          d: balancePath(trace, physiology),
          fill: "none",
          stroke: palette.olive,
          "stroke-width": "2",
          "stroke-linejoin": "round",
          "vector-effect": "non-scaling-stroke",
        }),
      ),
  );

/** One number input of the builder with its label. */
const numberInput = (
  h: Html.H<BuilderMessage>,
  field: BuilderField,
  label: string,
  value: number,
) =>
  h.label.class("rr-field").children(
    label,
    h.input
      .class("rr-input")
      .attrs({
        type: "number",
        inputmode: "decimal",
        name: field,
        min: String(LIMITS[field].min),
        max: String(LIMITS[field].max),
        step: String(LIMITS[field].step),
      })
      .value(String(value))
      .on("change", ({ value: text }) => BuilderMessage.UpdatedField({ field, text })),
  );

/** The catalogue list: one button per starter workout, the chosen one pressed. */
const catalogueList = (h: Html.H<BuilderMessage>, chosen: string) =>
  h.div.class("rr-card", "rr-card-pad").children(
    cardHeading(h, "Catalogue"),
    h.ul
      .class("rr-workout-list")
      .style({ marginTop: "10px" })
      .children(
        Arr.map(STARTER_CATALOGUE, (item) =>
          h.li.key(item.id).children(
            h.button
              .attrs({ type: "button", "aria-pressed": ariaFlag(item.id === chosen) })
              .on("click", BuilderMessage.ChoseWorkout({ workoutId: item.id }))
              .children(
                h.b(item.name),
                h.span.class("rr-muted").children(clockText(workoutSeconds(item))),
                h.small(structureLine(item)),
              ),
          ),
        ),
      ),
  );

/** The label of W' in the readout, by whether it comes from the runner's CP fit or the default. */
const W_PRIME_LABELS: Readonly<Record<"fitted" | "default", string>> = {
  fitted: "W' (fitted)",
  default: "W' (default)",
};

/** The W' readout: the verdict of `validateWorkout`, the lowest balance and the inputs used. */
const wPrimeReadout = <M>(
  h: Html.H<M>,
  built: Workout,
  physiology: Physiology,
  cpSource: CpSource | "default",
  wPrimeSource: "fitted" | "default",
) => {
  const verdict = workoutVerdict(built, physiology);
  const trace = wPrimeTrace(built, physiology);
  const lowest = Math.max(0, lowestBalance(trace));
  return h.div
    .class("rr-stack")
    .style({ gap: "8px" })
    .children(
      h.div
        .class("rr-card-head")
        .style({ margin: "0" })
        .children(
          h.span
            .class("rr-verdict")
            .attrs({ role: "status", "data-ok": String(verdict.ok) })
            .children(
              icon(h, verdict.ok ? "check" : "target", 15),
              verdict.ok
                ? "Feasible"
                : `Not feasible${verdict.stepName === null ? "" : ` at ${verdict.stepName}`}`,
            ),
          h.dl
            .class("rr-stat-line")
            .children(
              h.div(h.dt("Lowest W'"), h.dd(`${numberText(lowest / 1000, 1)} kJ`)),
              h.div(
                h.dt("Share"),
                h.dd(`${numberText((lowest / physiology.wPrimeJoules) * 100)}%`),
              ),
              h.div(h.dt(CP_LABELS[cpSource]), h.dd(`${numberText(physiology.cpWatts)} W`)),
              h.div(
                h.dt(W_PRIME_LABELS[wPrimeSource]),
                h.dd(
                  `${numberText(physiology.wPrimeJoules / 1000, wPrimeSource === "fitted" ? 1 : 0)} kJ`,
                ),
              ),
            ),
        ),
      verdict.ok
        ? null
        : h.p
            .attr("role", "alert")
            .class("rr-alert")
            .style({ margin: "0" })
            .children(verdict.reason),
      balanceChart(h, trace, physiology),
    );
};

/** The builder card: the strip, the structure line, the inputs and the W' readout. */
const builderCard = (
  h: Html.H<BuilderMessage>,
  model: BuilderModel,
  cp: EffectiveCp | null,
  fittedWPrimeJ: number | null,
) => {
  const base = workoutById(model.workoutId);
  const built = builtWorkout(model);
  const wPrimeSource: "fitted" | "default" = fittedWPrimeJ === null ? "default" : "fitted";
  const physiology: Physiology = {
    cpWatts: cp?.watts ?? DEFAULT_CP_WATTS,
    wPrimeJoules: fittedWPrimeJ ?? DEFAULT_W_PRIME_J,
  };
  return h.div.class("rr-card", "rr-card-pad", "rr-stack").children(
    h.div
      .class("rr-card-head")
      .style({ margin: "0" })
      .children(
        cardHeading(h, built.name),
        h.span.class("rr-muted").children(clockText(workoutSeconds(built))),
      ),
    h.div
      .class("rr-strip-wrap")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Workout structure" })
      .children(
        WorkoutStripView(h, {
          key: "strip",
          props: { steps: stripSteps(built), width: CHART.width, height: 42 },
        }),
      ),
    h.p.class("rr-muted").style({ margin: "0" }).children(structureLine(built)),
    h.div
      .class("rr-form")
      .children(
        hasRepeat(base) ? numberInput(h, "reps", "Repeats", model.reps) : null,
        numberInput(h, "workMinutes", "Work (min)", model.workMinutes),
        numberInput(h, "workPct", "Work (% CP)", model.workPct),
        h.div
          .class("rr-form-actions")
          .children(
            h.button
              .attr("type", "button")
              .class("rr-button", "rr-button-quiet", "rr-button-sm")
              .on("click", BuilderMessage.ResetWorkout())
              .children("Reset"),
          ),
      ),
    wPrimeReadout(h, built, physiology, cp?.source ?? "default", wPrimeSource),
  );
};

/**
 * The workout catalogue and the W' builder: the starter workouts, and the
 * chosen workout as a strip with its repeat count, work duration and work
 * intensity. The readout checks the workout with `validateWorkout` and
 * draws the W' balance for the critical power and fitted W' of the runner.
 */
export const WorkoutBuilder = Html.component({
  name: "WorkoutBuilder",
  props: Schema.Struct({ userId: Schema.String }),
  model: BuilderModel,
  message: BuilderMessage,
  queries: {
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => modelOf(FIRST_WORKOUT),
    update: {
      ChoseWorkout: ($, { workoutId }) => $.set(modelOf(workoutById(workoutId))),
      UpdatedField: ($, { field, text }) => {
        const value = fieldValue(field, text);
        return value === null ? $.evolve({}) : $.evolve({ [field]: value });
      },
      ResetWorkout: ($) => $.set(modelOf(workoutById($.model.workoutId))),
    },
    view: (h, model) => {
      const runs = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : null;
      const fittedCp = AsyncResult.isSuccess(h.queries.fitness)
        ? finite(h.queries.fitness.value.latestCpWatts)
        : null;
      const settings = AsyncResult.isSuccess(h.queries.settings)
        ? h.queries.settings.value.settings
        : null;
      const fit = runs === null || fittedCp === null ? null : criticalPowerFit(runs);
      const fittedWPrimeJ =
        fit !== null && Number.isFinite(fit.wPrimeKj) && fit.wPrimeKj > 0
          ? Math.round(fit.wPrimeKj * 1000)
          : null;
      return h.section
        .class("rr-grid2", "rr-builder")
        .attr("aria-label", "Workouts")
        .children(
          catalogueList(h, model.workoutId),
          builderCard(h, model, effectiveCp(settings, fittedCp), fittedWPrimeJ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer, GetSettings.layer)));

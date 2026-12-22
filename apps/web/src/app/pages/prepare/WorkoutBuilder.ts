import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { CpSource } from "../../criticalPower.ts";
import { clockText, numberText } from "../../format.ts";
import { GetFitness, GetSettings, ListRuns, userQueryArgs } from "../../leveret.ts";
import { ariaFlag, familyBadge, oldBanner } from "../../view.ts";
import {
  applyEdits,
  type BalancePoint,
  DEFAULT_CP_WATTS,
  DEFAULT_W_PRIME_J,
  editsOf,
  firstRecovery,
  hasRepeat,
  lowestBalance,
  type Physiology,
  type PlannedBlock,
  plannedBlocks,
  STARTER_CATALOGUE,
  STRESS_OVER_WATTS,
  stressCase,
  stressWatts,
  structureLine,
  workBandHalfWidth,
  workoutSeconds,
  workoutVerdict,
  wPrimeTrace,
} from "../../workoutCatalogue.ts";
import { runnerPhysiology } from "./physiology.ts";

/** The label of the CP in the readout, by the source of the CP. */
const CP_LABELS: Readonly<Record<CpSource | "default", string>> = {
  manual: "CP (manual)",
  fitted: "CP",
  default: "CP (default)",
};

/** The label of W' in the readout, by whether it comes from the runner's CP fit or the default. */
const W_PRIME_LABELS: Readonly<Record<"fitted" | "default", string>> = {
  fitted: "W' (fitted)",
  default: "W' (default)",
};

/** A lower and an upper limit of a typed value. */
interface Limit {
  readonly min: number;
  readonly max: number;
}

/**
 * The limits of the builder inputs: the repeat count, the work minutes, and
 * each edge of the work band in percent of CP.
 */
const LIMITS = {
  reps: { min: 1, max: 20 },
  workMinutes: { min: 0.5, max: 60 },
  workEdge: { min: 50, max: 150 },
} as const;

/**
 * The inputs of the builder. The work target has a low and a high input.
 * Both move the middle of the band and keep its width.
 */
const BuilderField = Schema.Literals(["reps", "workMinutes", "workLowPct", "workHighPct"]);

type BuilderField = typeof BuilderField.Type;

/** The text of a field while the runner types, before the change is committed. */
const Draft = Schema.Struct({ field: BuilderField, text: Schema.String });

const BuilderModel = Schema.Struct({
  workoutId: Schema.String,
  reps: Schema.Finite,
  workMinutes: Schema.Finite,
  workPct: Schema.Finite,
  draft: Schema.NullOr(Draft),
});

type BuilderModel = typeof BuilderModel.Type;

const BuilderMessage = UiSchema.TaggedEnum({
  ChoseWorkout: { workoutId: Schema.String },
  TypedField: { field: BuilderField, text: Schema.String },
  CommittedField: { field: BuilderField, text: Schema.String },
  CommittedDraft: { field: BuilderField },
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
    draft: null,
  };
};

/** The workout of a builder model: the catalogue workout with the edits applied. */
const builtWorkout = (model: BuilderModel): Workout =>
  applyEdits(workoutById(model.workoutId), {
    reps: model.reps,
    workSeconds: Math.round(model.workMinutes * 60),
    workPct: model.workPct,
  });

/**
 * The limits of an input field. Each edge of the work band stays inside
 * 50 to 150 % of CP, and the other edge follows at the width of the band.
 * So the low edge can go down to 50 % minus the band width, and the high
 * edge up to 150 % plus the band width.
 */
const limitOf = (field: BuilderField, half: number): Limit => {
  switch (field) {
    case "reps":
      return LIMITS.reps;
    case "workMinutes":
      return LIMITS.workMinutes;
    case "workLowPct":
      return { min: LIMITS.workEdge.min - 2 * half, max: LIMITS.workEdge.max };
    case "workHighPct":
      return { min: LIMITS.workEdge.min, max: LIMITS.workEdge.max + 2 * half };
  }
};

/** A typed number inside the limits of a field, or `null` for text that is not a number. */
const fieldValue = (field: BuilderField, text: string, half: number): number | null => {
  const value = Number(text);
  if (Str.trim(text) === "" || !Number.isFinite(value)) {
    return null;
  }
  const limit = limitOf(field, half);
  return Math.min(limit.max, Math.max(limit.min, field === "reps" ? Math.round(value) : value));
};

/** The model after a committed text: the value inside its limits, and no draft for that field. */
const committed = (model: BuilderModel, field: BuilderField, text: string): BuilderModel => {
  const half = workBandHalfWidth(workoutById(model.workoutId));
  const value = fieldValue(field, text, half);
  const draft = model.draft?.field === field ? null : model.draft;
  return value === null ? { ...model, draft } : { ...withField(model, field, value, half), draft };
};

/** The model after one typed value: a low or high target moves the middle of the band. */
const withField = (
  model: BuilderModel,
  field: BuilderField,
  value: number,
  half: number,
): BuilderModel => {
  switch (field) {
    case "reps":
      return { ...model, reps: value };
    case "workMinutes":
      return { ...model, workMinutes: value };
    case "workLowPct":
      return { ...model, workPct: value + half };
    case "workHighPct":
      return { ...model, workPct: value - half };
  }
};

/** The colour of a step block by its kind. Work above CP takes deep heather. */
const blockColor = (block: PlannedBlock): string => {
  switch (block.kind) {
    case "warm-up":
      return palette.wheat;
    case "recovery":
      return palette.tick;
    case "cool-down":
      return palette.heather;
    case "work":
      return (blockMiddle(block) ?? 0) > 100 ? palette.deepHeather : palette.deepOlive;
  }
};

/** The middle of the target band of a block, in percent of CP, or `null` without a band. */
const blockMiddle = (block: PlannedBlock): number | null =>
  block.lowPct === null || block.highPct === null ? null : (block.lowPct + block.highPct) / 2;

/** The share of the W' that a balance in joules keeps, from 0 to 1. */
const balanceShare = (joules: number, physiology: Physiology): number =>
  Math.min(1, Math.max(0, joules / physiology.wPrimeJoules));

/** The lowest share of W' below which the design calls a workout tight. */
const SAFETY_SHARE = 0.25;

/** The tone of the W' check of a workout. */
type WPrimeTone = "ok" | "tight" | "empty";

/** The W' check of a workout: the tone and the lowest share of W'. */
const wPrimeCheck = (
  base: Workout,
  physiology: Physiology,
): { readonly tone: WPrimeTone; readonly floor: number } => {
  const floor = balanceShare(lowestBalance(wPrimeTrace(base, physiology)), physiology);
  const tone: WPrimeTone = !workoutVerdict(base, physiology).ok
    ? "empty"
    : floor < SAFETY_SHARE
      ? "tight"
      : "ok";
  return { tone, floor };
};

/** A share as a whole percent. */
const pctText = (share: number): string => `${Math.round(share * 100)}%`;

/** The size of the strip of a catalogue card, in pixels. CSS scales it to the card. */
const MINI = { width: 428, height: 34, gap: 1.2, pxPerPct: 0.262 };

/** The strip of a catalogue card: a block per step, as high as its target, under a dashed CP line. */
const miniStrip = <M>(h: Html.H<M>, base: Workout) => {
  const blocks = plannedBlocks(base);
  const total = Arr.reduce(blocks, 0, (sum, block) => sum + block.seconds);
  const usable = MINI.width - MINI.gap * (blocks.length + 1);
  let x = MINI.gap / 2;
  const rects = Arr.map(blocks, (block, index) => {
    const width = total > 0 ? (block.seconds / total) * usable : 0;
    const height = Math.min(MINI.height - 2, (blockMiddle(block) ?? 50) * MINI.pxPerPct);
    const rect = h.rect.key(String(index)).attrs({
      x: x.toFixed(1),
      y: (MINI.height - height).toFixed(1),
      width: width.toFixed(1),
      height: height.toFixed(1),
      rx: "1.5",
      fill: blockColor(block),
    });
    x += width + MINI.gap;
    return rect;
  });
  const cpY = (MINI.height - 100 * MINI.pxPerPct).toFixed(1);
  return h.svg
    .class("rr-prep-mini")
    .attrs({
      viewBox: `0 0 ${MINI.width} ${MINI.height}`,
      width: String(MINI.width),
      height: String(MINI.height),
      "aria-hidden": "true",
    })
    .children(
      h.line.attrs({
        x1: "0",
        x2: String(MINI.width),
        y1: "33.5",
        y2: "33.5",
        stroke: palette.border,
      }),
      ...rects,
      h.line.attrs({
        x1: "0",
        x2: String(MINI.width),
        y1: cpY,
        y2: cpY,
        stroke: "#1F1D1A59",
        "stroke-dasharray": "2 3",
      }),
    );
};

/** The state of the W' check for a screen reader. The tone of the number shows it on screen. */
const wPrimeWords = (base: Workout, tone: WPrimeTone): string => {
  switch (tone) {
    case "ok":
      return "";
    case "tight":
      return ", tight";
    case "empty":
      return base.family === "test" ? ", empty by design" : ", empty";
  }
};

/**
 * One catalogue card: the name, the family, the time, the lowest share of W'
 * and the strip. The numbers sit in the columns of the catalogue head.
 */
const catalogueCard = (
  h: Html.H<BuilderMessage>,
  base: Workout,
  chosen: boolean,
  physiology: Physiology,
) => {
  const { tone, floor } = wPrimeCheck(base, physiology);
  return h.li.key(base.id).children(
    h.button
      .class("rr-prep-workout")
      .attrs({ type: "button", "aria-pressed": ariaFlag(chosen) })
      .on("click", BuilderMessage.ChoseWorkout({ workoutId: base.id }))
      .children(
        h.span
          .class("rr-prep-workout-head")
          .children(
            h.span
              .class("rr-prep-workout-name")
              .children(h.b(base.name), familyBadge(h, base.family)),
            h.b(
              h.span.class("rr-visually-hidden").children(", time "),
              numberText(workoutSeconds(base) / 60),
              h.span.class("rr-visually-hidden").children(" min"),
            ),
            h.b
              .attr("data-tone", tone)
              .children(
                h.span.class("rr-visually-hidden").children(", W\u2032 low "),
                numberText(floor * 100),
                h.span.class("rr-visually-hidden").children(`%${wPrimeWords(base, tone)}`),
              ),
          ),
        miniStrip(h, base),
      ),
  );
};

/** The catalogue column: the head and one card per starter workout. */
const catalogueColumn = (h: Html.H<BuilderMessage>, chosen: string, physiology: Physiology) =>
  h.div
    .class("rr-prep-catalogue")
    .children(
      h.h2.class("rr-prep-catalogue-head").children("Catalogue"),
      h.div
        .class("rr-prep-workout-head", "rr-prep-workout-cols")
        .attr("aria-hidden", "true")
        .children(h.span("Workout"), h.span("Time min"), h.span("W\u2032 low %")),
      h.ul.children(
        Arr.map(STARTER_CATALOGUE, (item) =>
          catalogueCard(h, item, item.id === chosen, physiology),
        ),
      ),
    );

/** The size of the step chart, in pixels. CSS scales it to the column. */
const STEPS = { width: 812, height: 160, base: 158, gap: 2, maxPct: 130 };

/** The x position of each block of the step chart and its width, in pixels. */
const blockSpans = (
  blocks: ReadonlyArray<PlannedBlock>,
): ReadonlyArray<{ readonly x: number; readonly width: number }> => {
  const total = Arr.reduce(blocks, 0, (sum, block) => sum + block.seconds);
  const usable = STEPS.width - STEPS.gap * Math.max(0, blocks.length - 1);
  let x = 0;
  return Arr.map(blocks, (block) => {
    const width = total > 0 ? (block.seconds / total) * usable : 0;
    const span = { x, width };
    x += width + STEPS.gap;
    return span;
  });
};

/** The height of a target in the step chart: one pixel per percent of CP, capped. */
const pctHeight = (pct: number | null): number => Math.min(STEPS.maxPct, Math.max(0, pct ?? 0));

/** A percent of the width of a chart, for an HTML label over the chart. */
const leftPct = (x: number, width: number): string => `${((x / width) * 100).toFixed(2)}%`;

/** The step between two time labels, in minutes, so a chart shows at most five labels. */
const timeStepMinutes = (totalMinutes: number): number =>
  Option.getOrElse(
    Arr.findFirst([5, 10, 12, 15, 20, 30, 60], (step) => totalMinutes / step <= 4),
    () => 120,
  );

/** The time labels under a chart: whole steps of minutes from the start to the end. */
const timeLabels = <M>(h: Html.H<M>, totalSeconds: number) => {
  const minutes = totalSeconds / 60;
  const step = timeStepMinutes(minutes);
  const marks = Arr.filter(
    Arr.map(Arr.range(0, Math.floor(minutes / step)), (index) => index * step),
    (mark) => mark <= minutes,
  );
  return h.div.class("rr-prep-time").children(
    Arr.map(marks, (mark, index) =>
      h.span
        .key(String(mark))
        .attr("data-edge", index === 0 ? "start" : mark === minutes ? "end" : undefined)
        .style({ left: leftPct(mark, minutes) })
        .children(`${mark}\u2032`),
    ),
  );
};

/** The bracket and the count over the blocks of each repeat of the step chart. */
const repeatBrackets = <M>(
  h: Html.H<M>,
  blocks: ReadonlyArray<PlannedBlock>,
  spans: ReadonlyArray<{ readonly x: number; readonly width: number }>,
) => {
  const repeats = Arr.dedupe(
    Arr.filter(
      Arr.map(blocks, (block) => block.repeat),
      (repeat) => repeat !== null,
    ),
  );
  return Arr.flatMap(repeats, (repeat) => {
    const inside = Arr.filter(
      Arr.map(blocks, (block, index) => ({ block, span: spans[index] })),
      ({ block }) => block.repeat === repeat,
    );
    const first = inside[0]?.span;
    const last = inside[inside.length - 1]?.span;
    const rounds = Arr.reduce(inside, 0, (high, { block }) => Math.max(high, block.round ?? 0));
    if (first === undefined || last === undefined) {
      return [];
    }
    const x1 = first.x + 1;
    const x2 = last.x + last.width - 1;
    return [
      {
        key: String(repeat),
        path: `M${x1.toFixed(1)} 22V9H${x2.toFixed(1)}V22`,
        middle: (x1 + x2) / 2,
        text: `${rounds}x`,
      },
    ];
  });
};

/** The outline around the first work step of the step chart: the step that the runner edits. */
const editedOutline = <M>(
  h: Html.H<M>,
  blocks: ReadonlyArray<PlannedBlock>,
  spans: ReadonlyArray<{ readonly x: number; readonly width: number }>,
) => {
  const index = Arr.findFirstIndex(blocks, (block) => block.kind === "work");
  const span = Option.getOrUndefined(Option.flatMap(index, (at) => Arr.get(spans, at)));
  const block = Option.getOrUndefined(Option.flatMap(index, (at) => Arr.get(blocks, at)));
  if (span === undefined || block === undefined) {
    return [];
  }
  const top = pctHeight(block.highPct ?? blockMiddle(block)) + 3;
  return [
    h.rect.key("edited").attrs({
      x: (span.x - 2).toFixed(1),
      y: (STEPS.base - top).toFixed(1),
      width: (span.width + 4).toFixed(1),
      height: top.toFixed(1),
      rx: "4",
      fill: "none",
      stroke: palette.ink,
      "stroke-width": "1.6",
    }),
  ];
};

/**
 * The step chart of the builder: a block per step on the time axis, as
 * high as its target in percent of CP with a pale cap for the band, the
 * dashed CP line, a bracket over each repeat, an outline around the edited
 * work step, and the names of the first and the last step.
 */
const stepChart = <M>(h: Html.H<M>, built: Workout, cpWatts: number) => {
  const blocks = plannedBlocks(built);
  const spans = blockSpans(blocks);
  const total = Arr.reduce(blocks, 0, (sum, block) => sum + block.seconds);
  const brackets = repeatBrackets(h, blocks, spans);
  const cpY = STEPS.base - 100;
  const named = Arr.filter(
    [0, blocks.length - 1],
    (index, position) => position === 0 || index > 0,
  );
  return h.div
    .class("rr-prep-steps")
    .attrs({ role: "img", "aria-label": structureLine(built) })
    .children(
      h.svg
        .attrs({
          viewBox: `0 0 ${STEPS.width} ${STEPS.height}`,
          width: String(STEPS.width),
          height: String(STEPS.height),
          "aria-hidden": "true",
        })
        .children(
          ...Arr.flatMap(blocks, (block, index) => {
            const span = spans[index];
            if (span === undefined) {
              return [];
            }
            const low = pctHeight(block.lowPct ?? blockMiddle(block));
            const high = pctHeight(block.highPct ?? blockMiddle(block));
            const color = blockColor(block);
            return [
              h.rect.key(`b${index}`).attrs({
                x: span.x.toFixed(1),
                y: (STEPS.base - low).toFixed(1),
                width: span.width.toFixed(1),
                height: low.toFixed(1),
                rx: "3",
                fill: color,
              }),
              high > low
                ? h.rect.key(`c${index}`).attrs({
                    x: span.x.toFixed(1),
                    y: (STEPS.base - high).toFixed(1),
                    width: span.width.toFixed(1),
                    height: (high - low).toFixed(1),
                    rx: "2",
                    fill: `${color}61`,
                  })
                : null,
            ];
          }),
          h.line.attrs({
            x1: "0",
            x2: String(STEPS.width),
            y1: String(cpY),
            y2: String(cpY),
            stroke: "#1F1D1A8C",
            "stroke-dasharray": "3 3",
          }),
          ...Arr.map(brackets, (bracket) =>
            h.path.key(`r${bracket.key}`).attrs({
              d: bracket.path,
              fill: "none",
              stroke: palette.deepOlive,
              "stroke-width": "1.5",
              "stroke-linejoin": "round",
            }),
          ),
          ...editedOutline(h, blocks, spans),
        ),
      ...Arr.map(brackets, (bracket) =>
        h.span
          .key(`rc${bracket.key}`)
          .class("rr-prep-steps-count")
          .style({ left: leftPct(bracket.middle, STEPS.width) })
          .children(bracket.text),
      ),
      h.span.class("rr-prep-steps-cp").children(`CP ${numberText(cpWatts)} W`),
      ...Arr.flatMap(named, (index) => {
        const block = blocks[index];
        const span = spans[index];
        return block === undefined || span === undefined || span.width < 100
          ? []
          : [
              h.span
                .key(`n${index}`)
                .class("rr-prep-steps-name")
                .style({ left: leftPct(span.x + 9, STEPS.width) })
                .children(`${block.name} ${clockText(block.seconds)}`),
            ];
      }),
      timeLabels(h, total),
    );
};

/** What the fields of the step table share: the draft of the runner and the half width of the work band. */
interface FieldContext {
  readonly draft: BuilderModel["draft"];
  readonly half: number;
}

/**
 * A number field of the step table: the input and its unit inside one
 * 28 px box. The field shows the draft while the runner types, and
 * commits it on blur or Enter.
 */
const numberField = (
  h: Html.H<BuilderMessage>,
  context: FieldContext,
  field: BuilderField,
  label: string,
  value: number,
  unit: string | null,
) => {
  const limit = limitOf(field, context.half);
  return h.span
    .class("rr-prep-field")
    .attr("data-field", field)
    .children(
      h.input
        .attrs({
          type: "number",
          inputmode: "decimal",
          name: field,
          "aria-label": label,
          min: String(limit.min),
          max: String(limit.max),
          step: field === "reps" ? "1" : field === "workMinutes" ? "0.5" : "0.1",
        })
        .value(
          context.draft?.field === field
            ? context.draft.text
            : numberText(value, Number.isInteger(value) ? 0 : 1),
        )
        .on("input", ({ value: text }) => BuilderMessage.TypedField({ field, text }))
        .on("change", ({ value: text }) => BuilderMessage.CommittedField({ field, text }))
        .on("keydown", ({ key }) =>
          key === "Enter" ? BuilderMessage.CommittedDraft({ field }) : undefined,
        ),
      unit === null ? null : h.span.attr("aria-hidden", "true").children(unit),
    );
};

/** The low and the high watts of a target band at the CP, or `-` without a band. */
const bandWatts = (item: WorkoutStep, cpWatts: number): readonly [string, string] =>
  item.target.type === "percentCp"
    ? [
        numberText((cpWatts * item.target.lowPct) / 100),
        numberText((cpWatts * item.target.highPct) / 100),
      ]
    : ["-", "-"];

/** The note of a work step: below or above CP, or `null`. */
const cpNote = (item: WorkoutStep): string | null => {
  if (item.kind !== "work" || item.target.type !== "percentCp") {
    return null;
  }
  return item.target.highPct < 100 ? "Below CP" : item.target.lowPct > 100 ? "Above CP" : null;
};

/** The colour swatch and the name of a step. */
const kindCell = <M>(h: Html.H<M>, item: WorkoutStep) =>
  h.span.class("rr-prep-kind").children(
    h.i.style({
      background: blockColor({
        kind: item.kind,
        name: item.name,
        startSeconds: 0,
        seconds: 0,
        lowPct: item.target.type === "percentCp" ? item.target.lowPct : null,
        highPct: item.target.type === "percentCp" ? item.target.highPct : null,
        repeat: null,
        round: null,
      }),
    }),
    item.name,
  );

/** The low and the high target of a step as plain text. */
const targetCell = <M>(h: Html.H<M>, item: WorkoutStep) =>
  item.target.type === "percentCp"
    ? h.span
        .class("rr-prep-target")
        .children(
          h.b(numberText(item.target.lowPct, Number.isInteger(item.target.lowPct) ? 0 : 1)),
          h.span.children("to"),
          h.b(numberText(item.target.highPct, Number.isInteger(item.target.highPct) ? 0 : 1)),
          h.small("%"),
        )
    : h.span.class("rr-prep-target").children("-");

/**
 * One row of the step table. The first work step is the edited step: its
 * duration and its target are inputs, and the row takes the olive tint.
 */
const stepRow = (
  h: Html.H<BuilderMessage>,
  context: FieldContext,
  key: string,
  item: WorkoutStep,
  edited: boolean,
  cpWatts: number,
) =>
  h.tr
    .key(key)
    .attr("data-edited", edited ? "true" : undefined)
    .children(
      h.td(kindCell(h, item)),
      h.td(
        edited
          ? numberField(
              h,
              context,
              "workMinutes",
              "Work (min)",
              item.end.type === "seconds" ? item.end.seconds / 60 : 0,
              "min",
            )
          : h.span
              .class("rr-prep-plain")
              .children(
                item.end.type === "seconds" ? clockText(item.end.seconds) : "-",
                h.small(" min"),
              ),
      ),
      h.td(
        edited && item.target.type === "percentCp"
          ? h.span
              .class("rr-prep-target")
              .children(
                numberField(h, context, "workLowPct", "Work (% CP)", item.target.lowPct, null),
                h.span.children("to"),
                numberField(
                  h,
                  context,
                  "workHighPct",
                  "Work up to (% CP)",
                  item.target.highPct,
                  "%",
                ),
              )
          : targetCell(h, item),
      ),
      Arr.map(bandWatts(item, cpWatts), (watts, index) =>
        h.td
          .key(index === 0 ? "from" : "to")
          .class("rr-prep-watts")
          .children(watts),
      ),
      h.td.class("rr-prep-note").children(cpNote(item)),
    );

/** The time of the steps of a repeat block, in seconds. */
const repeatSeconds = (steps: ReadonlyArray<WorkoutStep>, count: number): number =>
  count *
  Arr.reduce(steps, 0, (sum, item) => sum + (item.end.type === "seconds" ? item.end.seconds : 0));

/**
 * The step table of the builder: a row per step, and a group with the
 * repeat count and the time of the block for each repeat.
 */
const stepTable = (
  h: Html.H<BuilderMessage>,
  context: FieldContext,
  built: Workout,
  editsRepeat: boolean,
  cpWatts: number,
) => {
  let editedSeen = false;
  const isEdited = (item: WorkoutStep): boolean => {
    if (editedSeen || item.kind !== "work") {
      return false;
    }
    editedSeen = true;
    return true;
  };
  let repeatSeen = false;
  return h.table
    .class("rr-prep-step-table")
    .attr("aria-label", "Workout steps")
    .children(
      h.thead(
        h.tr(
          h.th.attr("scope", "col").children("Kind"),
          h.th.attr("scope", "col").children("Duration"),
          h.th.attr("scope", "col").children("Target % CP"),
          h.th.attr("scope", "col").children("From W"),
          h.th.attr("scope", "col").children("To W"),
          h.th.attr("scope", "col").children(h.span.class("rr-visually-hidden").children("Note")),
        ),
      ),
      ...Arr.map(built.elements, (element, index) => {
        if (element.type === "step") {
          return h.tbody
            .key(`e${index}`)
            .children(stepRow(h, context, `s${index}`, element, isEdited(element), cpWatts));
        }
        const editable = editsRepeat && !repeatSeen;
        repeatSeen = true;
        return h.tbody
          .key(`e${index}`)
          .class("rr-prep-repeat")
          .children(
            h.tr
              .class("rr-prep-repeat-head")
              .children(
                h.td
                  .attr("colspan", "6")
                  .children(
                    h.span
                      .class("rr-prep-repeat-chip")
                      .children(editable ? "Repeat" : `Repeat ${element.count}x`),
                    editable
                      ? numberField(h, context, "reps", "Repeats", element.count, "x")
                      : null,
                    h.span
                      .class("rr-muted")
                      .children(
                        `${clockText(repeatSeconds(element.steps, element.count))} in the block`,
                      ),
                  ),
              ),
            ...Arr.map(element.steps, (item, inner) =>
              stepRow(h, context, `s${index}-${inner}`, item, isEdited(item), cpWatts),
            ),
          );
      }),
    );
};

/** The size of the W' chart, in pixels. CSS scales it to the column. */
const BALANCE = { width: 770, height: 120 };

/** The y position of a share of W' in the W' chart. */
const shareY = (share: number): number => BALANCE.height * (1 - share);

/** The path of the W' balance over the workout, and the same path closed to the base. */
const balancePaths = (
  trace: ReadonlyArray<BalancePoint>,
  total: number,
  physiology: Physiology,
): { readonly line: string; readonly area: string } => {
  const x = (seconds: number): number => (total > 0 ? (seconds / total) * BALANCE.width : 0);
  const line = Arr.join(
    Arr.map(
      trace,
      (point, index) =>
        `${index === 0 ? "M" : "L"}${x(point.seconds).toFixed(1)} ${shareY(balanceShare(point.joules, physiology)).toFixed(1)}`,
    ),
    " ",
  );
  return { line, area: `${line} L${BALANCE.width} ${BALANCE.height} L0 ${BALANCE.height} Z` };
};

/** The lowest point of the W' balance, or `null` when the workout does not use W'. */
const floorPoint = (
  trace: ReadonlyArray<BalancePoint>,
  physiology: Physiology,
): BalancePoint | null => {
  if (!Arr.isReadonlyArrayNonEmpty(trace)) {
    return null;
  }
  const lowest = Arr.reduce(trace, Arr.headNonEmpty(trace), (low, point) =>
    point.joules < low.joules ? point : low,
  );
  return lowest.joules >= physiology.wPrimeJoules ? null : lowest;
};

/** The words for the moment of the floor: after a rep, or after a step. */
const floorMoment = (blocks: ReadonlyArray<PlannedBlock>, seconds: number): string => {
  const before = Arr.filter(blocks, (block) => block.startSeconds + block.seconds <= seconds + 1);
  const last = Arr.findLast(before, (block) => block.kind === "work");
  return Option.match(last, {
    onNone: () => "",
    onSome: (block) =>
      block.round === null ? ` after ${Str.toLowerCase(block.name)}` : ` after rep ${block.round}`,
  });
};

/**
 * The W' chart: the balance of the stress case in percent of W' over the
 * workout, the work steps shaded and named, the safety band under 25 %,
 * and the floor with its tag. The plot stretches to its box, so the line
 * meets the percent labels at every width. A balance under zero shows as
 * zero, as in the readouts.
 */
const balanceChart = <M>(
  h: Html.H<M>,
  built: Workout,
  trace: ReadonlyArray<BalancePoint>,
  physiology: Physiology,
) => {
  const blocks = plannedBlocks(built);
  const total = Arr.reduce(blocks, 0, (sum, block) => sum + block.seconds);
  const paths = balancePaths(trace, total, physiology);
  const floor = floorPoint(trace, physiology);
  const x = (seconds: number): number => (total > 0 ? (seconds / total) * BALANCE.width : 0);
  const work = Arr.filter(blocks, (block) => block.kind === "work");
  const safetyY = shareY(SAFETY_SHARE);
  const floorShare = floor === null ? 1 : balanceShare(floor.joules, physiology);
  return h.div.class("rr-prep-balance").children(
    h.div
      .class("rr-prep-balance-y")
      .attr("aria-hidden", "true")
      .children(
        Arr.map(["100%", "75%", "50%", "25%", "0%"], (label) => h.span.key(label).children(label)),
      ),
    h.div.class("rr-prep-balance-main").children(
      h.div.class("rr-prep-balance-plot").children(
        h.svg
          .attrs({
            viewBox: `0 0 ${BALANCE.width} ${BALANCE.height}`,
            width: String(BALANCE.width),
            height: String(BALANCE.height),
            preserveAspectRatio: "none",
            role: "img",
            "aria-label": "W' balance over the workout",
          })
          .children(
            ...Arr.map([0, 0.25, 0.5], (share) =>
              h.line.key(`g${share}`).attrs({
                x1: "0",
                x2: String(BALANCE.width),
                y1: String(share * BALANCE.height),
                y2: String(share * BALANCE.height),
                stroke: palette.border,
              }),
            ),
            ...Arr.map(work, (block, index) =>
              h.rect.key(`w${index}`).attrs({
                x: x(block.startSeconds).toFixed(1),
                y: "0",
                width: (x(block.startSeconds + block.seconds) - x(block.startSeconds)).toFixed(1),
                height: String(BALANCE.height),
                fill: "#56633F17",
              }),
            ),
            h.rect.attrs({
              x: "0",
              y: String(safetyY),
              width: String(BALANCE.width),
              height: String(BALANCE.height - safetyY),
              fill: "#C9A9C033",
            }),
            h.line.attrs({
              x1: "0",
              x2: String(BALANCE.width),
              y1: String(safetyY),
              y2: String(safetyY),
              stroke: palette.deepHeather,
              "stroke-dasharray": "4 3",
            }),
            h.path.attrs({ d: paths.area, fill: "#56633F1F" }),
            h.path.attrs({
              d: paths.line,
              fill: "none",
              stroke: palette.deepOlive,
              "stroke-width": "2",
              "stroke-linejoin": "round",
            }),
            ...(floor === null
              ? []
              : [
                  h.line.key("floor-line").attrs({
                    x1: x(floor.seconds).toFixed(1),
                    x2: x(floor.seconds).toFixed(1),
                    y1: "26",
                    y2: shareY(floorShare).toFixed(1),
                    stroke: palette.ink,
                    "stroke-dasharray": "2 2",
                  }),
                ]),
          ),
        floor === null
          ? null
          : h.span
              .class("rr-prep-balance-dot")
              .attr("aria-hidden", "true")
              .style({
                left: leftPct(x(floor.seconds), BALANCE.width),
                top: `${shareY(floorShare).toFixed(1)}px`,
              }),
        ...Arr.flatMap(work, (block, index) =>
          x(block.startSeconds + block.seconds) - x(block.startSeconds) < 30
            ? []
            : [
                h.span
                  .key(`rl${index}`)
                  .class("rr-prep-balance-rep")
                  .attr("aria-hidden", "true")
                  .style({
                    left: leftPct(x(block.startSeconds + block.seconds / 2), BALANCE.width),
                  })
                  .children(block.round === null ? block.name : `Rep ${block.round}`),
              ],
        ),
        floor === null
          ? null
          : h.span
              .class("rr-prep-balance-floor")
              .children(`Floor ${pctText(floorShare)}${floorMoment(blocks, floor.seconds)}`),
        h.span
          .class("rr-prep-balance-safety")
          .attr("aria-hidden", "true")
          .children("Safety line 25%"),
      ),
      timeLabels(h, total),
    ),
  );
};

/** One readout of the W' card: an uppercase micro label and the value. */
const readout = <M>(h: Html.H<M>, label: string, value: string) =>
  h.div.key(label).children(h.dt(label), h.dd(value));

/**
 * The line under the title of the W' card: how work drains W', and the
 * share of the gap that the first recovery step gives back.
 */
const balanceNote = (built: Workout, physiology: Physiology): string => {
  const recovery = firstRecovery(built, physiology);
  const minutes = recovery === null ? 0 : recovery.seconds / 60;
  return recovery === null
    ? "Work drains W\u2032 only above CP."
    : `Work drains W\u2032 only above CP. Each ${numberText(minutes, Number.isInteger(minutes) ? 0 : 1)} min recovery gives back ${pctText(recovery.share)} of the gap.`;
};

/**
 * The W' card. The verdict pill checks the planned targets with
 * `validateWorkout`. The stress case readout, the finish and the chart use
 * the stress case: each work step at the upper edge of its band plus
 * `STRESS_OVER_WATTS`.
 */
const balanceCard = <M>(
  h: Html.H<M>,
  built: Workout,
  physiology: Physiology,
  cpSource: CpSource | "default",
  wPrimeSource: "fitted" | "default",
) => {
  const verdict = workoutVerdict(built, physiology);
  const trace = wPrimeTrace(stressCase(built, physiology.cpWatts), physiology);
  const stress = stressWatts(built, physiology.cpWatts);
  const finish = Option.match(Arr.last(trace), {
    onNone: () => 1,
    onSome: (point) => balanceShare(point.joules, physiology),
  });
  return h.section
    .class("rr-card", "rr-prep-balance-card")
    .attr("aria-label", "W' balance")
    .children(
      h.div.class("rr-prep-balance-head").children(
        h.div(
          h.h3("Live W\u2032 balance stress test"),
          h.p.class("rr-prep-balance-note").children(balanceNote(built, physiology)),
        ),
        h.span
          .class("rr-prep-verdict")
          .attr("data-ok", String(verdict.ok))
          .children(
            icon(h, verdict.ok ? "check" : "target", 12),
            h.span(
              h.span
                .attr("role", "status")
                .children(
                  verdict.ok
                    ? "Feasible"
                    : `Not feasible${verdict.stepName === null ? "" : ` at ${verdict.stepName}`}`,
                ),
              " for plan targets",
            ),
          ),
      ),
      h.dl
        .class("rr-prep-readouts")
        .children(
          readout(h, CP_LABELS[cpSource], `${numberText(physiology.cpWatts)} W`),
          readout(
            h,
            W_PRIME_LABELS[wPrimeSource],
            `${numberText(physiology.wPrimeJoules / 1000, wPrimeSource === "fitted" ? 1 : 0)} kJ`,
          ),
          stress === null
            ? null
            : readout(
                h,
                "Stress case",
                `${numberText(stress)} W per rep, ${STRESS_OVER_WATTS} W over the band`,
              ),
          readout(h, "Finish", pctText(finish)),
        ),
      verdict.ok
        ? null
        : h.p
            .attr("role", "alert")
            .class("rr-alert")
            .style({ margin: "0" })
            .children(verdict.reason),
      h.div
        .class("rr-prep-chart-scroll")
        .attrs({ tabindex: "0", role: "region", "aria-label": "W' balance chart" })
        .children(balanceChart(h, built, trace, physiology)),
    );
};

/** The builder card: the head with the reset, the step chart and the step table. */
const builderCard = (h: Html.H<BuilderMessage>, model: BuilderModel, physiology: Physiology) => {
  const base = workoutById(model.workoutId);
  const built = builtWorkout(model);
  return h.section
    .class("rr-card", "rr-prep-builder")
    .attr("aria-label", built.name)
    .children(
      h.div.class("rr-prep-builder-head").children(
        h.h2(built.name),
        h.span.class("rr-muted").children(clockText(workoutSeconds(built))),
        h.span.class("rr-prep-grow"),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .on("click", BuilderMessage.ResetWorkout())
          .children(icon(h, "restore", 14), "Reset"),
      ),
      h.div
        .class("rr-prep-steps-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Workout structure" })
        .children(stepChart(h, built, physiology.cpWatts)),
      h.div
        .class("rr-prep-step-table-wrap")
        .children(
          stepTable(
            h,
            { draft: model.draft, half: workBandHalfWidth(base) },
            built,
            hasRepeat(base),
            physiology.cpWatts,
          ),
        ),
    );
};

/**
 * The workout catalogue and the W' builder: the starter workouts as cards
 * with their W' check, and the chosen workout as a step chart and a step
 * table, where the runner edits the repeat count and the duration and the
 * target of the work step. The W' card checks the planned targets with
 * `validateWorkout`, and draws the W' balance of the stress case for the
 * critical power and fitted W' of the runner.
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
      TypedField: ($, { field, text }) => $.evolve({ draft: () => ({ field, text }) }),
      CommittedField: ($, { field, text }) => $.set(committed($.model, field, text)),
      CommittedDraft: ($, { field }) =>
        $.model.draft?.field === field
          ? $.set(committed($.model, field, $.model.draft.text))
          : $.evolve({}),
      ResetWorkout: ($) => $.set(modelOf(workoutById($.model.workoutId))),
    },
    view: (h, model) => {
      const runner = runnerPhysiology(h.queries.runs, h.queries.fitness, h.queries.settings);
      const physiology: Physiology = {
        cpWatts: runner.cp?.watts ?? DEFAULT_CP_WATTS,
        wPrimeJoules: runner.fittedWPrimeJ ?? DEFAULT_W_PRIME_J,
      };
      const built = builtWorkout(model);
      return h.section
        .class("rr-prep-workouts")
        .attr("aria-label", "Workouts")
        .children(
          catalogueColumn(h, model.workoutId, physiology),
          h.div
            .class("rr-prep-builder-column")
            .children(
              oldBanner(h, [h.queries.runs, h.queries.fitness, h.queries.settings]),
              builderCard(h, model, physiology),
              balanceCard(
                h,
                built,
                physiology,
                runner.cp?.source ?? "default",
                runner.fittedWPrimeJ === null ? "default" : "fitted",
              ),
            ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer, GetSettings.layer)));

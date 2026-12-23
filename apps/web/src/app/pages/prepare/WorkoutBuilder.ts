import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { Workout, WorkoutStep } from "@leveret/contract/Workout";
import { MAX_WORKOUT_NAME_LENGTH, type WorkoutListDocument } from "@leveret/contract/Workouts";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { shownName } from "@leveret/workouts/Name";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "../../clock.ts";
import type { CpSource } from "../../criticalPower.ts";
import { clockText, numberText } from "../../format.ts";
import { leaveDialog, unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetPrediction,
  GetSettings,
  ListRoutes,
  ListRuns,
  ListScheduledRuns,
  ListWorkouts,
  shownValue,
  userQueryArgs,
  shownSettings,
} from "../../leveret.ts";
import {
  type PowerDisplay,
  powerDisplayOf,
  powerIn,
  powerNumber,
  unitOf,
  withPowerUnit,
} from "../../units.ts";
import { blockColor, blockMiddle } from "../../miniStrip.ts";
import {
  isStored,
  REFETCH_BUDGET,
  type ScheduleAnswer,
  ScheduleWrite,
  seenOn,
  sendSubmission,
  type Submission,
  todayOf,
  WriteSchedule,
} from "../../scheduled.ts";
import { afterAnswer, keptWrite, MakeId, NO_ANSWER, writerOf } from "../../write.ts";
import { oldBanner, rowHead } from "../../view.ts";
import {
  type BalancePoint,
  balanceShare,
  DEFAULT_CP_WATTS,
  DEFAULT_W_PRIME_J,
  endText,
  firstRecovery,
  hasBalance,
  hasRepeat,
  isTimed,
  type Physiology,
  type PlannedBlock,
  plannedBlocks,
  SAFETY_SHARE,
  STRESS_OVER_WATTS,
  stressCase,
  stressWatts,
  structureLine,
  workLengthUnit,
  workoutSeconds,
  workoutVerdict,
  timedWorkout,
  wPrimeTrace,
} from "../../workoutCatalogue.ts";
import { cancelButton, sheet } from "../plan/scheduleFields.ts";
import { type RunnerPhysiology, runnerPhysiology } from "./physiology.ts";
import { catalogueColumn, type SavedList } from "./SavedWorkouts.ts";
import {
  isSheetChanged,
  plannedDay,
  planSubmission,
  planWrite,
  scheduleSheet,
  ScheduleSheet,
} from "./scheduleSheet.ts";
import { BuilderMessage, CatalogueRow, WriteWorkout } from "./workoutCommands.ts";
import {
  type BuilderField,
  builtWorkout,
  committed,
  isCurrent,
  isEdited,
  limitOf,
  notStored,
  openFirst,
  openSaved,
  openTemplate,
  refreshed,
  reset,
  saveOf,
  sending,
  sourceOf,
  stored,
  waitsFor,
  withDraft,
  withName,
  withoutEmptyName,
  WorkoutEdit,
  hasAutoName,
  WorkoutSubmission,
  WorkoutWrite,
} from "./workoutEdit.ts";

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

/** A share as a whole percent. */
const pctText = (share: number): string => `${Math.round(share * 100)}%`;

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
const stepChart = <M>(h: Html.H<M>, built: Workout, cpWatts: number, display: PowerDisplay) => {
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
    .attrs({ role: "img", "aria-label": structureLine(built, display) })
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
                .children(`${block.name} ${block.end}`),
            ];
      }),
      isTimed(built) ? timeLabels(h, total) : null,
    );
};

/** What the fields of the step table share: the draft of the runner and the workout with its limits. */
interface FieldContext {
  readonly draft: WorkoutEdit["draft"];
  readonly base: Workout;
}

/** The step of the arrow keys in each field. */
const FIELD_STEPS: Readonly<Record<BuilderField, string>> = {
  reps: "1",
  workLength: "any",
  workLowPct: "0.1",
  workHighPct: "0.1",
};

/** A value as its field shows it, with two decimals at most. */
const fieldText = (value: number): string => String(Math.round(value * 100) / 100);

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
  const limit = limitOf(context.base, field);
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
          step: FIELD_STEPS[field],
        })
        .value(context.draft?.field === field ? context.draft.text : fieldText(value))
        .on("input", ({ value: text }) => BuilderMessage.TypedField({ field, text }))
        .on("change", ({ value: text }) => BuilderMessage.CommittedField({ field, text }))
        .on("keydown", ({ key }) =>
          key === "Enter" ? BuilderMessage.CommittedDraft({ field }) : undefined,
        ),
      unit === null ? null : h.span.attr("aria-hidden", "true").children(unit),
    );
};

/** The low and the high watts of a target band at the CP, or `-` without a power target. */
const bandWatts = (item: WorkoutStep, cpWatts: number): readonly [string, string] => {
  switch (item.target.type) {
    case "percentCp":
      return [
        numberText((cpWatts * item.target.lowPct) / 100),
        numberText((cpWatts * item.target.highPct) / 100),
      ];
    case "watts":
      return [numberText(item.target.minWatts), numberText(item.target.maxWatts)];
    case "paceSecPerKm":
    case "heartRateBpm":
    case "none":
      return ["-", "-"];
  }
};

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
        end: "",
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

/** The low and the high target of a step in percent of CP, or `null` when the step has none. */
const bandShares = (item: WorkoutStep, display: PowerDisplay): readonly [number, number] | null => {
  if (item.target.type === "percentCp") {
    return [item.target.lowPct, item.target.highPct];
  }
  if (item.target.type !== "watts" || display.unit === "W") {
    return null;
  }
  const low = powerIn(item.target.minWatts, display);
  const high = powerIn(item.target.maxWatts, display);
  return low === null || high === null ? null : [Math.round(low), Math.round(high)];
};

/** The low and the high target of a step as plain text. */
const targetCell = <M>(h: Html.H<M>, item: WorkoutStep, display: PowerDisplay) => {
  const shares = bandShares(item, display);
  return shares === null
    ? h.span.class("rr-prep-target").children("-")
    : h.span
        .class("rr-prep-target")
        .children(
          h.b(numberText(shares[0], Number.isInteger(shares[0]) ? 0 : 1)),
          h.span.children("to"),
          h.b(numberText(shares[1], Number.isInteger(shares[1]) ? 0 : 1)),
        );
};

/** The end of a step as plain text: the time, the distance, or `-` for the button. */
const endCell = <M>(h: Html.H<M>, item: WorkoutStep) =>
  item.end.type === "seconds"
    ? [clockText(item.end.seconds), h.small(" min")]
    : [item.end.type === "meters" ? endText(item) : "-"];

/** The size of the end of a step: seconds, metres, or 0 for the button. */
const endSize = ({ end }: WorkoutStep): number => {
  if (end.type === "seconds") {
    return end.seconds;
  }
  return end.type === "meters" ? end.meters : 0;
};

/**
 * One row of the step table. The first work step is the edited step: its
 * length and its target are inputs, and the row takes the olive tint.
 */
const stepRow = (
  h: Html.H<BuilderMessage>,
  context: FieldContext,
  key: string,
  item: WorkoutStep,
  edited: boolean,
  cpWatts: number,
  display: PowerDisplay,
) => {
  const unit = workLengthUnit(context.base);
  return h.tr
    .key(key)
    .attr("data-edited", edited ? "true" : undefined)
    .children(
      rowHead(h).children(kindCell(h, item)),
      h.td(
        edited && unit !== null
          ? numberField(
              h,
              context,
              "workLength",
              `Work (${unit.label})`,
              endSize(item) / unit.size,
              unit.label,
            )
          : h.span.class("rr-prep-plain").children(...endCell(h, item)),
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
                  null,
                ),
              )
          : targetCell(h, item, display),
      ),
      display.unit === "W"
        ? Arr.map(bandWatts(item, cpWatts), (watts, index) =>
            h.td
              .key(index === 0 ? "from" : "to")
              .class("rr-prep-watts")
              .children(watts),
          )
        : null,
      h.td.class("rr-prep-note").children(cpNote(item)),
    );
};

/** The time of a repeat block as text, or `null` when a step of the block has no time. */
const repeatText = (steps: ReadonlyArray<WorkoutStep>, count: number): string | null =>
  Arr.every(steps, (item) => item.end.type === "seconds")
    ? `${clockText(
        count *
          Arr.reduce(
            steps,
            0,
            (sum, item) => sum + (item.end.type === "seconds" ? item.end.seconds : 0),
          ),
      )} in the block`
    : null;

/**
 * The step table of the builder: a row per step, and a group with the
 * repeat count and the time of the block for each repeat. The targets are in
 * percent of CP. A runner who reads powers in watts also gets them in watts.
 */
const stepTable = (
  h: Html.H<BuilderMessage>,
  context: FieldContext,
  built: Workout,
  editsRepeat: boolean,
  cpWatts: number,
  display: PowerDisplay,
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
          display.unit === "W"
            ? Arr.map(["From W", "To W"], (label) =>
                h.th.key(label).attr("scope", "col").class("rr-prep-watts").children(label),
              )
            : null,
          h.th.attr("scope", "col").children(h.span.class("rr-visually-hidden").children("Note")),
        ),
      ),
      ...Arr.map(built.elements, (element, index) => {
        if (element.type === "step") {
          return h.tbody
            .key(`e${index}`)
            .children(
              stepRow(h, context, `s${index}`, element, isEdited(element), cpWatts, display),
            );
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
                  .attr("colspan", display.unit === "W" ? "6" : "4")
                  .children(
                    h.span
                      .class("rr-prep-repeat-chip")
                      .children(editable ? "Repeat" : `Repeat ${element.count}x`),
                    editable
                      ? numberField(h, context, "reps", "Repeats", element.count, "x")
                      : null,
                    h.span.class("rr-muted").children(repeatText(element.steps, element.count)),
                  ),
              ),
            ...Arr.map(element.steps, (item, inner) =>
              stepRow(h, context, `s${index}-${inner}`, item, isEdited(item), cpWatts, display),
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
  finish: number,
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
  const floorText =
    floor === null ? "100%" : `${pctText(floorShare)}${floorMoment(blocks, floor.seconds)}`;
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
            "aria-label": `W' balance over the workout: floor ${floorText}, finish ${pctText(finish)}`,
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
          : h.span.class("rr-prep-balance-floor").children(`Floor ${floorText}`),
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

/** The share of the W' gap that the first recovery step gives back, or `null` without such a step. */
const recoveryReadout = <M>(h: Html.H<M>, built: Workout, physiology: Physiology) => {
  const recovery = firstRecovery(built, physiology);
  if (recovery === null) {
    return null;
  }
  const minutes = recovery.seconds / 60;
  const time = numberText(minutes, Number.isInteger(minutes) ? 0 : 1);
  return readout(h, "Recovery gain", `${pctText(recovery.share)} in ${time} min`);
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
  display: PowerDisplay,
) => {
  const verdict = workoutVerdict(built, physiology);
  const timed = timedWorkout(built, physiology);
  const trace = wPrimeTrace(stressCase(timed, physiology.cpWatts), physiology);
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
        h.h3("Live W\u2032 balance stress test"),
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
                `${withPowerUnit(powerNumber(stress, display), display.unit)} per rep, ${withPowerUnit(powerNumber(STRESS_OVER_WATTS, display), display.unit)} over the band`,
              ),
          recoveryReadout(h, timed, physiology),
          readout(h, "Finish", pctText(finish)),
        ),
      isTimed(timed)
        ? h.div
            .class("rr-prep-chart-scroll")
            .attrs({ tabindex: "0", role: "region", "aria-label": "W' balance chart" })
            .children(balanceChart(h, timed, trace, finish, physiology))
        : null,
    );
};

/** The unit of the powers of the builder, with the CP of the runner. */
const builderDisplay = (
  { cp }: RunnerPhysiology,
  settings: Parameters<typeof shownSettings>[0],
): PowerDisplay => powerDisplayOf(shownSettings(settings), cp?.watts ?? null);

const BuilderModel = Schema.Struct({
  now: Schema.NullOr(Schema.Finite),
  edit: WorkoutEdit,
  /** The row that the runner chose while the workout has unsaved changes. */
  next: Schema.NullOr(CatalogueRow),
  deleting: Schema.Boolean,
  schedule: Schema.NullOr(ScheduleSheet),
  /** The write of the plan. It goes on when the runner closes the sheet. */
  plan: ScheduleWrite,
  /** The number of the last submission, of the workout or of the plan. */
  submissions: Schema.Int,
  /** The number of the last visit to the Schedule sheet. */
  visits: Schema.Int,
});

type BuilderModel = typeof BuilderModel.Type;

/** The status text of a stored workout, with the planned runs that got the change. */
const storedText = (updatedRuns: number): string =>
  updatedRuns === 0
    ? "Saved"
    : `Saved, ${updatedRuns} planned ${updatedRuns === 1 ? "run" : "runs"} updated`;

/** The status text of each state of a write. */
const STATUS_TEXTS = {
  Idle: null,
  Saving: "Saving",
  Planned: "Planned",
  Conflicted: "Changed elsewhere",
} as const;

/** The status text beside the name, or `null` while nothing happened. */
const statusText = (edit: WorkoutEdit): string | null => {
  const { write } = edit;
  if (write._tag === "Failed") {
    return write.submission._tag === "Save" ? "Not saved" : "Not deleted";
  }
  if (write._tag === "Saved") {
    return isEdited(edit) ? null : storedText(write.updatedRuns);
  }
  return STATUS_TEXTS[write._tag];
};

/** The state of the last write: the status, its reason after a failure, and the way out. */
const writeStatus = (h: Html.H<BuilderMessage>, edit: WorkoutEdit, blocked: boolean) => {
  const { write } = edit;
  const again = (text: string, message: BuilderMessage) =>
    h.button
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet")
      .disabled(blocked)
      .on("click", message)
      .children(text);
  return h.div
    .class("rr-prep-status")
    .attr("data-state", write._tag)
    .children(
      h.span.attr("role", "status").children(statusText(edit)),
      write._tag === "Failed" ? h.span.class("rr-muted").children(write.reason) : null,
      write._tag === "Conflicted" ? again("Reload", BuilderMessage.ClickedReload()) : null,
      write._tag === "Failed" ? again("Retry", BuilderMessage.RetriedWrite()) : null,
    );
};

/** Tells if a save sends something: a workout that is not stored yet, or a change. */
const canSave = (edit: WorkoutEdit): boolean =>
  edit.write._tag !== "Saving" &&
  edit.write._tag !== "Conflicted" &&
  (edit.revision === null || isEdited(edit));

/** The writes that are not possible now. */
interface BuilderBlocks {
  readonly blocked: boolean;
  readonly planBlocked: boolean;
}

/** The actions of the builder: save, plan, delete and reset. */
const builderActions = (
  h: Html.H<BuilderMessage>,
  edit: WorkoutEdit,
  { blocked, planBlocked }: BuilderBlocks,
) => {
  const quiet = (text: string, message: BuilderMessage, disabled: boolean) =>
    h.button
      .key(text)
      .attr("type", "button")
      .class("rr-button", "rr-button-quiet")
      .disabled(disabled)
      .on("click", message)
      .children(text === "Reset" ? icon(h, "restore", 14) : null, text);
  const busy = edit.write._tag === "Saving";
  return h.div.class("rr-prep-builder-actions").children(
    h.button
      .key("Save")
      .attr("type", "button")
      .class("rr-button")
      .disabled(blocked || !canSave(edit))
      .on("click", BuilderMessage.ClickedSave())
      .children("Save"),
    quiet("Schedule", BuilderMessage.ClickedSchedule(), planBlocked),
    edit.revision === null
      ? null
      : quiet("Delete", BuilderMessage.ClickedDelete(), blocked || busy),
    quiet("Reset", BuilderMessage.ResetWorkout(), busy || !isEdited(edit)),
  );
};

/** The name field of the workout: the typed name, or the name of the structure. */
const nameField = (h: Html.H<BuilderMessage>, edit: WorkoutEdit, name: string) =>
  h.input
    .class("rr-input", "rr-prep-builder-name")
    .attrs({
      type: "text",
      name: "workout-name",
      "aria-label": "Workout name",
      autocomplete: "off",
      maxlength: String(MAX_WORKOUT_NAME_LENGTH),
      placeholder: name,
    })
    .value(edit.name ?? name)
    .on("input", ({ value }) => BuilderMessage.TypedName({ text: value }))
    .on("blur", BuilderMessage.LeftName());

/** The builder card: the name and the actions, the step chart and the step table. */
const builderCard = (
  h: Html.H<BuilderMessage>,
  edit: WorkoutEdit,
  physiology: Physiology,
  blocks: BuilderBlocks,
  display: PowerDisplay,
  unit: DistanceUnit,
) => {
  const built = builtWorkout(edit);
  const name = shownName(built, unit, hasAutoName(edit));
  return h.section
    .class("rr-card", "rr-prep-builder")
    .attr("aria-label", name)
    .children(
      h.div.class("rr-prep-builder-head").children(
        nameField(h, edit, name),
        isTimed(built)
          ? h.span
              .key("time")
              .class("rr-muted")
              .children(clockText(workoutSeconds(built)))
          : null,
        writeStatus(h, edit, blocks.blocked),
        h.span.class("rr-prep-grow"),
        builderActions(h, edit, blocks),
      ),
      h.div
        .class("rr-prep-steps-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Workout structure" })
        .children(stepChart(h, built, physiology.cpWatts, display)),
      h.div
        .class("rr-prep-step-table-wrap")
        .children(
          stepTable(
            h,
            { draft: edit.draft, base: edit.base },
            built,
            hasRepeat(edit.base),
            physiology.cpWatts,
            display,
          ),
        ),
    );
};

/** The CP and the W' of the builder, with the source of each. */
interface BuilderRunner {
  readonly physiology: Physiology;
  readonly cpSource: CpSource | "default";
  readonly wPrimeSource: "fitted" | "default";
}

/** The runner of the builder: the measured values, or the defaults. */
const builderRunner = ({ cp, fittedWPrimeJ, speedPerWatt }: RunnerPhysiology): BuilderRunner => ({
  physiology: {
    cpWatts: cp?.watts ?? DEFAULT_CP_WATTS,
    wPrimeJoules: fittedWPrimeJ ?? DEFAULT_W_PRIME_J,
    ...(speedPerWatt === null ? {} : { speedPerWatt }),
  },
  cpSource: cp?.source ?? "default",
  wPrimeSource: fittedWPrimeJ === null ? "default" : "fitted",
});

/** The W' card, or `null` for a workout whose balance is not known. */
const builderBalance = <M>(
  h: Html.H<M>,
  built: Workout,
  runner: BuilderRunner,
  display: PowerDisplay,
) =>
  hasBalance(timedWorkout(built, runner.physiology))
    ? balanceCard(h, built, runner.physiology, runner.cpSource, runner.wPrimeSource, display)
    : null;

/** The question before a delete. */
const deleteSheet = (h: Html.H<BuilderMessage>, open: boolean, name: string) =>
  sheet(
    h,
    open
      ? {
          title: "Delete workout",
          isSending: false,
          body: [h.div.class("rr-dialog-subject").children(name)],
          failure: null,
          actions: [
            cancelButton(h, BuilderMessage.CancelledDelete()),
            h.button
              .attr("type", "button")
              .class("rr-button", "rr-button-danger")
              .on("click", BuilderMessage.ConfirmedDelete())
              .children("Delete"),
          ],
        }
      : null,
    BuilderMessage.CancelledDelete(),
  );

/** The state of the list of saved workouts for the catalogue column. */
const savedList = (result: AsyncResult.AsyncResult<WorkoutListDocument, unknown>): SavedList => {
  const list = shownValue(result);
  if (list !== null) {
    return { _tag: "Loaded", workouts: list.workouts, unreadableIds: list.unreadableIds };
  }
  return AsyncResult.isFailure(result) ? { _tag: "Failed" } : { _tag: "Loading" };
};

/** The row of the catalogue that the builder shows. */
const chosenRow = (edit: WorkoutEdit): CatalogueRow =>
  edit.workoutId !== null && edit.revision !== null
    ? { kind: "saved", id: edit.workoutId }
    : { kind: "template", id: edit.templateId ?? "" };

/** The model that shows one workout, with each sheet closed. A plan on its way goes on. */
const showing = (model: BuilderModel, edit: WorkoutEdit): BuilderModel => ({
  ...withoutSchedule(model),
  edit,
  next: null,
  deleting: false,
});

/** The model with a closed Schedule sheet. */
const withoutSchedule = (model: BuilderModel): BuilderModel => ({
  ...model,
  schedule: null,
  plan: model.plan._tag === "Sending" ? model.plan : ScheduleWrite.Idle(),
});

/** The edit of a row of the catalogue, or `null` for a row that does not exist any more. */
const editOfRow = (
  row: CatalogueRow,
  list: WorkoutListDocument | null,
  visit: number,
): WorkoutEdit | null => {
  if (row.kind === "template") {
    return openTemplate(row.id, visit);
  }
  const saved = Arr.findFirst(list?.workouts ?? [], (item) => item.id === row.id);
  return Option.isNone(saved) ? null : openSaved(saved.value, visit);
};

/** The model after the runner opens a row of the catalogue. */
const opened = (
  model: BuilderModel,
  row: CatalogueRow,
  list: WorkoutListDocument | null,
): BuilderModel => {
  const edit = editOfRow(row, list, model.edit.visit + 1);
  return edit === null ? { ...model, next: null } : showing(model, edit);
};

/** Tells if a write still has an answer to come, or an edit is not stored. */
const isUnsaved = (edit: WorkoutEdit): boolean => isEdited(edit) || edit.write._tag === "Saving";

/** Tells if the Schedule sheet holds something that is not stored. */
const isUnplanned = ({ schedule, plan }: BuilderModel): boolean =>
  plan._tag === "Sending" ||
  (schedule !== null && (plan._tag === "Failed" || isSheetChanged(schedule)));

type ListResult = AsyncResult.AsyncResult<WorkoutListDocument, unknown>;

/** The edit after the last read of the saved workouts, or the same edit when that read changes nothing. */
const editAfterRead = (edit: WorkoutEdit, list: ListResult): WorkoutEdit =>
  AsyncResult.isSuccess(list) && !list.waiting ? refreshed(edit, list.value.workouts) : edit;

/** The workout that the Schedule sheet plans, or `null` while the builder holds no current workout. */
const planSource = (edit: WorkoutEdit, list: ListResult) =>
  AsyncResult.isSuccess(list) && isCurrent(edit, list.value.workouts) ? sourceOf(edit) : null;

/** The model after the answer of a plan. The answer of a sheet that the runner closed changes no other sheet. */
const planAnswered = (
  model: BuilderModel,
  submissionId: number,
  answer: typeof ScheduleAnswer.Type,
): BuilderModel => {
  const plan = afterAnswer(model.plan, submissionId, answer);
  if (plan === model.plan || model.plan._tag !== "Sending") {
    return model;
  }
  if (model.schedule?.visit !== model.plan.submission.visit) {
    return { ...model, plan: ScheduleWrite.Idle() };
  }
  return plan._tag === "Idle"
    ? planned(model)
    : { ...model, plan, schedule: { ...model.schedule, seen: null } };
};

/** The model after the week has the workout. */
const planned = (model: BuilderModel): BuilderModel => ({
  ...model,
  schedule: null,
  plan: ScheduleWrite.Idle(),
  edit: { ...model.edit, write: WorkoutWrite.Planned() },
});

/** The model after a change of the Schedule sheet. A write on its way holds the sheet. */
const withSchedule = (model: BuilderModel, change: Partial<ScheduleSheet>): BuilderModel =>
  model.schedule === null || model.plan._tag === "Sending"
    ? model
    : { ...model, schedule: { ...model.schedule, ...change }, plan: ScheduleWrite.Idle() };

/** Tells if the day of the open sheet has loaded for the first time, or again after a conflict. */
const isDayNew = (
  { schedule, plan }: BuilderModel,
  day: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>,
): boolean =>
  schedule !== null &&
  schedule.seen === null &&
  plan._tag !== "Sending" &&
  AsyncResult.isSuccess(day) &&
  !day.waiting;

/** The model with the loaded day as the runner sees it in the sheet. */
const withSeenDay = (
  model: BuilderModel,
  {
    day,
    settings,
  }: {
    readonly day: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;
    readonly settings: Parameters<typeof todayOf>[1];
  },
): BuilderModel => {
  const { schedule } = model;
  const date = plannedDay(schedule, todayOf(model.now, settings));
  return schedule === null || date === null || !AsyncResult.isSuccess(day)
    ? model
    : { ...model, schedule: { ...schedule, seen: { replaces: seenOn(day.value.runs, date) } } };
};

/** Tells if a read of the day holds the plan whose answer was lost. */
const isPlanStored = (
  { plan }: BuilderModel,
  day: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>,
): boolean => AsyncResult.isSuccess(day) && isStored(plan, day.value.runs);

/** The writes that are not possible now. A plan on its way without its sheet blocks the next plan. */
const builderBlocks = (
  { schedule, plan }: BuilderModel,
  source: ReturnType<typeof planSource>,
  list: ListResult,
): BuilderBlocks => ({
  blocked: AsyncResult.isFailure(list) || shownValue(list) === null,
  planBlocked: source === null || (schedule === null && plan._tag === "Sending"),
});

/** Sends a write of the workout. */
const sendWorkout = (userId: string, submission: WorkoutSubmission) =>
  WriteWorkout.make({ writer: writerOf(userId), submission }).pipe(
    Command.afterRefetch(REFETCH_BUDGET),
  );

/** Sends a plan. */
const sendPlan = (userId: string, submission: typeof Submission.Type) =>
  sendSubmission(userId, submission, (submissionId, answer) =>
    BuilderMessage.AnsweredSchedule({ submissionId, answer }),
  );

/**
 * The workout catalogue and the builder: the saved workouts and the
 * templates as cards with their W' check, and the chosen workout as a step
 * chart and a step table. The runner edits the name, the repeat count, and
 * the length and the target of the work step, saves the workout, and plans it
 * on a day. The W' card checks the planned targets with `validateWorkout`,
 * and draws the W' balance of the stress case for the critical power and
 * fitted W' of the runner. A workout without a time or a power target for
 * each work step has no W' card.
 */
export const WorkoutBuilder = Html.component({
  name: "WorkoutBuilder",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: BuilderModel,
  message: BuilderMessage,
  restore: (model) => ({
    ...model,
    edit: notStored(model.edit, NO_ANSWER),
    plan: keptWrite(model.plan),
  }),
  queries: {
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    prediction: { query: GetPrediction, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    workouts: { query: ListWorkouts, args: userQueryArgs },
    routes: { query: ListRoutes, args: userQueryArgs },
    /** The runs of the day of the open Schedule sheet. */
    day: {
      query: ListScheduledRuns,
      args: ({ props, model, queries }) => {
        const date = plannedDay(model.schedule, todayOf(model.now, queries.settings));
        return date === null || !props.shown
          ? undefined
          : { userId: props.userId, from: date, to: date };
      },
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({
      now: null,
      edit: openFirst(0),
      next: null,
      deleting: false,
      schedule: null,
      plan: ScheduleWrite.Idle(),
      submissions: 0,
      visits: 0,
    }),
    update: {
      ChoseWorkout: ($, { row }) =>
        isUnsaved($.model.edit)
          ? $.evolve({ next: () => row })
          : $.set(opened($.model, row, shownValue($.queries.workouts))),
      StayedOnWorkout: ($) => $.evolve({ next: () => null }),
      LeftWorkout: ($) =>
        $.model.next === null
          ? $.evolve({})
          : $.set(opened($.model, $.model.next, shownValue($.queries.workouts))),
      TypedName: ($, { text }) => $.evolve({ edit: (edit) => withName(edit, text) }),
      LeftName: ($) => $.evolve({ edit: withoutEmptyName }),
      TypedField: ($, { field, text }) =>
        $.evolve({ edit: (edit) => withDraft(edit, field, text) }),
      CommittedField: ($, { field, text }) =>
        $.evolve({ edit: (edit) => committed(edit, field, text) }),
      CommittedDraft: ($, { field }) =>
        $.evolve({
          edit: (edit) =>
            edit.draft?.field === field ? committed(edit, field, edit.draft.text) : edit,
        }),
      ResetWorkout: ($) => $.evolve({ edit: reset }),
      ClickedSave: ($) =>
        $.evolve({}).run(
          MakeId.make().pipe(
            Command.map((id) => BuilderMessage.NamedWorkout({ visit: $.model.edit.visit, id })),
          ),
        ),
      NamedWorkout: ($, { visit, id }) => {
        const { edit } = $.model;
        if (edit.visit !== visit || !canSave(edit)) {
          return $.evolve({});
        }
        const submission = saveOf(edit, $.model.submissions + 1, edit.workoutId ?? id);
        return $.evolve({
          submissions: submission.id,
          edit: () => sending(edit, submission),
        }).run(sendWorkout($.props.userId, submission));
      },
      RetriedWrite: ($) => {
        const { write } = $.model.edit;
        return write._tag === "Failed"
          ? $.evolve({ edit: (edit) => sending(edit, write.submission) }).run(
              sendWorkout($.props.userId, write.submission),
            )
          : $.evolve({});
      },
      StoredWorkout: ($, { submissionId, saved, updatedRuns }) =>
        $.evolve({
          edit: (edit) => (waitsFor(edit, submissionId) ? stored(edit, saved, updatedRuns) : edit),
        }),
      ConflictedWorkout: ($, { submissionId }) =>
        $.evolve({
          edit: (edit) =>
            waitsFor(edit, submissionId) ? { ...edit, write: WorkoutWrite.Conflicted() } : edit,
        }),
      FailedWorkout: ($, { submissionId, reason }) =>
        $.evolve({
          edit: (edit) => (waitsFor(edit, submissionId) ? notStored(edit, reason) : edit),
        }),
      ClickedReload: ($) => {
        const { edit } = $.model;
        const row: CatalogueRow = { kind: "saved", id: edit.workoutId ?? "" };
        return $.set(
          showing(
            $.model,
            editOfRow(row, shownValue($.queries.workouts), edit.visit + 1) ??
              openFirst(edit.visit + 1),
          ),
        );
      },
      ReadList: ($) => {
        const edit = editAfterRead($.model.edit, $.queries.workouts);
        return $.evolve({ edit: () => edit, deleting: $.model.deleting && edit === $.model.edit });
      },
      ClickedDelete: ($) => $.evolve({ deleting: true }),
      CancelledDelete: ($) => $.evolve({ deleting: false }),
      ConfirmedDelete: ($) => {
        const { edit } = $.model;
        const { workoutId, revision, write } = edit;
        if (workoutId === null || revision === null || write._tag === "Saving") {
          return $.evolve({ deleting: false });
        }
        const submission = WorkoutSubmission.Delete({
          id: $.model.submissions + 1,
          workoutId,
          revision,
        });
        return $.evolve({
          deleting: false,
          submissions: submission.id,
          edit: () => sending(edit, submission),
        }).run(sendWorkout($.props.userId, submission));
      },
      DeletedWorkout: ($, { submissionId }) =>
        waitsFor($.model.edit, submissionId)
          ? $.set(showing($.model, openFirst($.model.edit.visit + 1)))
          : $.evolve({}),
      ReadClock: ($, { now }) => $.evolve({ now: () => now }),
      ClickedSchedule: ($) =>
        $.evolve({}).run(MakeId.make().pipe(Command.map((id) => BuilderMessage.NamedRun({ id })))),
      NamedRun: ($, { id }) => {
        const visit = $.model.visits + 1;
        return $.model.plan._tag === "Sending" ||
          planSource($.model.edit, $.queries.workouts) === null
          ? $.evolve({})
          : $.set({
              ...withoutSchedule($.model),
              visits: visit,
              schedule: { visit, id, date: null, routeId: "", seen: null },
            });
      },
      ChoseDate: ($, { date }) => $.set(withSchedule($.model, { date, seen: null })),
      SawDay: ($) => $.set(withSeenDay($.model, $.queries)),
      ChoseRoute: ($, { routeId }) => $.set(withSchedule($.model, { routeId })),
      ConfirmedSchedule: ($) => {
        const { edit, schedule, submissions, now } = $.model;
        const context = {
          today: todayOf(now, $.queries.settings),
          day: $.queries.day,
          source: planSource(edit, $.queries.workouts),
          write: $.model.plan,
        };
        const submission =
          schedule === null ? null : planSubmission(schedule, context, submissions + 1);
        if (schedule === null || submission === null) {
          return $.evolve({});
        }
        const plan = planWrite(schedule, submission, context);
        const next = $.evolve({
          submissions: Math.max(submissions, submission.id),
          plan: () => plan,
          schedule: () => ({ ...schedule, seen: plan._tag === "Sending" ? schedule.seen : null }),
        });
        return plan._tag === "Sending" ? next.run(sendPlan($.props.userId, submission)) : next;
      },
      AnsweredSchedule: ($, { submissionId, answer }) => {
        const next = $.set(planAnswered($.model, submissionId, answer));
        return answer._tag === "Conflicted"
          ? next.run(
              MakeId.make().pipe(
                Command.map((id) => BuilderMessage.NamedAgain({ submissionId, id })),
              ),
            )
          : next;
      },
      NamedAgain: ($, { submissionId, id }) => {
        const { schedule, plan } = $.model;
        return schedule !== null &&
          plan._tag === "Conflicted" &&
          plan.submission.id === submissionId
          ? $.evolve({ schedule: () => ({ ...schedule, id }) })
          : $.evolve({});
      },
      FoundPlan: ($) => $.set(isPlanStored($.model, $.queries.day) ? planned($.model) : $.model),
      ClosedSchedule: ($) => $.set(withoutSchedule($.model)),
    },
    subscriptions: ({ model, queries }) => [
      clockSubscription((now) => BuilderMessage.ReadClock({ now })),
      editAfterRead(model.edit, queries.workouts) !== model.edit &&
        Subscription.make(
          "read-list",
          Stream.sync(() => BuilderMessage.ReadList()),
        ),
      isDayNew(model, queries.day) &&
        Subscription.make(
          "saw-day",
          Stream.sync(() => BuilderMessage.SawDay()),
        ),
      isPlanStored(model, queries.day) &&
        Subscription.make(
          "found-plan",
          Stream.sync(() => BuilderMessage.FoundPlan()),
        ),
    ],
    view: (h, model) => {
      const { runs, fitness, prediction, settings, workouts, routes, day } = h.queries;
      const { edit } = model;
      const measured = runnerPhysiology(runs, fitness, prediction, settings);
      const runner = builderRunner(measured);
      const display = builderDisplay(measured, settings);
      const unit = unitOf(settings);
      const source = planSource(edit, workouts);
      return h.section
        .class("rr-prep-workouts")
        .attr("aria-label", "Workouts")
        .children(
          catalogueColumn(h, savedList(workouts), chosenRow(edit), runner.physiology, unit),
          h.div
            .class("rr-prep-builder-column")
            .children(
              oldBanner(h, [runs, fitness, prediction, settings, workouts]),
              builderCard(
                h,
                edit,
                runner.physiology,
                builderBlocks(model, source, workouts),
                display,
                unit,
              ),
              builderBalance(h, builtWorkout(edit), runner, display),
            ),
          scheduleSheet(
            h,
            h.props.shown ? model.schedule : null,
            { today: todayOf(model.now, settings), day, source, write: model.plan },
            shownValue(routes)?.routes ?? [],
            edit.write._tag === "Conflicted",
          ),
          deleteSheet(
            h,
            h.props.shown && model.deleting,
            shownName(builtWorkout(edit), unit, hasAutoName(edit)),
          ),
          leaveDialog(h, h.props.shown && model.next !== null, {
            stay: BuilderMessage.StayedOnWorkout(),
            leave: BuilderMessage.LeftWorkout(),
          }),
          unsavedChanges(h, h.props.shown && (isUnsaved(edit) || isUnplanned(model))),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListRuns.layer,
        GetFitness.layer,
        GetPrediction.layer,
        GetSettings.layer,
        ListWorkouts.layer,
        ListRoutes.layer,
        ListScheduledRuns.layer,
        WriteWorkout.layer,
        WriteSchedule.layer,
      ),
    ),
  );

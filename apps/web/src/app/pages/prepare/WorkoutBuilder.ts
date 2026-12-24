import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { Workout, WorkoutFamily } from "@leveret/contract/Workout";
import { MAX_WORKOUT_NAME_LENGTH, type WorkoutListDocument } from "@leveret/contract/Workouts";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { shownName } from "@leveret/workouts/Name";
import { plannedTotals } from "@leveret/workouts/Totals";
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
import { clockText, MISSING, numberText } from "../../format.ts";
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
import { speedOf } from "../../routeFit.ts";
import { FAMILY_NAMES } from "../../runStats.ts";
import {
  distanceNumber,
  type PowerDisplay,
  powerDisplayOf,
  powerNumber,
  unitOf,
  withPowerUnit,
} from "../../units.ts";
import { blockColor, OPEN_PCT } from "../../miniStrip.ts";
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
import { oldBanner, valueText } from "../../view.ts";
import {
  type BalancePoint,
  balanceShare,
  DEFAULT_CP_WATTS,
  DEFAULT_W_PRIME_J,
  firstRecovery,
  hasBalance,
  isTimed,
  type Physiology,
  type PlannedBlock,
  plannedBlocks,
  SAFETY_SHARE,
  STRESS_OVER_WATTS,
  stepPlace,
  stressCase,
  stressRange,
  structureLine,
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
import {
  addBar,
  focusAdd,
  focusAfterRemoval,
  focusMoved,
  focusProblem,
  focusRow,
  stepTable,
  type StepTableContext,
} from "./StepTable.ts";
import { BuilderMessage, CatalogueRow, WriteWorkout } from "./workoutCommands.ts";
import {
  builtWorkout,
  committed,
  draftOf,
  extentOf,
  isCurrent,
  isEdited,
  isNew,
  notStored,
  openFirst,
  openNew,
  openSaved,
  openTemplate,
  overtaken,
  refreshed,
  reset,
  saveOf,
  saveProblem,
  sending,
  settled,
  sourceOf,
  stored,
  waitsFor,
  withCopy,
  withDraft,
  withEnd,
  withFamily,
  withKind,
  withMove,
  withName,
  withoutEmptyName,
  withoutNode,
  withRepeat,
  withStep,
  withTarget,
  WorkoutEdit,
  hasAutoName,
  WorkoutSubmission,
  WorkoutWrite,
} from "./workoutEdit.ts";
import { neighbourOf, nodeNames, placeOf, placesOf } from "./workoutTree.ts";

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
const pctHeight = (pct: number): number => Math.min(STEPS.maxPct, Math.max(0, pct));

/** The heights of the low and the high edge of a block. A block without a power target has one height. */
const blockEdges = (block: PlannedBlock): { readonly low: number; readonly high: number } => ({
  low: pctHeight(block.lowPct ?? OPEN_PCT),
  high: pctHeight(block.highPct ?? OPEN_PCT),
});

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

/** The outline around the step that the runner edits, in its first round. */
const editedOutline = <M>(
  h: Html.H<M>,
  blocks: ReadonlyArray<PlannedBlock>,
  spans: ReadonlyArray<{ readonly x: number; readonly width: number }>,
  place: string | null,
) => {
  const index = Arr.findFirstIndex(blocks, (block) => block.place === place);
  const span = Option.getOrUndefined(Option.flatMap(index, (at) => Arr.get(spans, at)));
  const block = Option.getOrUndefined(Option.flatMap(index, (at) => Arr.get(blocks, at)));
  if (span === undefined || block === undefined) {
    return [];
  }
  const top = blockEdges(block).high + 3;
  const left = Math.max(1, span.x - 2);
  const right = Math.min(STEPS.width - 1, span.x + span.width + 2);
  return [
    h.rect.key("edited").attrs({
      x: left.toFixed(1),
      y: (STEPS.base - top).toFixed(1),
      width: (right - left).toFixed(1),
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
 * step, and the names of the first and the last step.
 */
const stepChart = <M>(
  h: Html.H<M>,
  built: Workout,
  { cpWatts, display, unit }: Pick<StepTableContext, "cpWatts" | "display" | "unit">,
  place: string | null,
) => {
  const blocks = plannedBlocks(built, { cpWatts, unit });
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
    .attrs({ role: "img", "aria-label": structureLine(built, display, unit) })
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
            const { low, high } = blockEdges(block);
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
          ...editedOutline(h, blocks, spans, place),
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
 * The power of the work steps in the stress case and the power over their
 * bands, or `null` without a power band. Different bands give a range.
 */
const stressText = (built: Workout, cpWatts: number, display: PowerDisplay): string | null => {
  const range = stressRange(built, cpWatts);
  if (range === null) {
    return null;
  }
  const texts = Arr.dedupe(
    Arr.map([range.low, range.high], (watts) => powerNumber(watts, display)),
  );
  const over = withPowerUnit(powerNumber(STRESS_OVER_WATTS, display), display.unit);
  return `${withPowerUnit(Arr.join(texts, "-"), display.unit)} per rep, ${over} over the band`;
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
  const stress = stressText(built, physiology.cpWatts, display);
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
          stress === null ? null : readout(h, "Stress case", stress),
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
  /** The row that had the focus last, or `null` until the runner goes to one. */
  activeId: Schema.NullOr(Schema.Int),
  /** What the last move, copy or removal did, for a screen reader. */
  said: Schema.String,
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

/** The families in the order of the catalogue. */
const FAMILIES: ReadonlyArray<WorkoutFamily> = ["easy", "reps", "long", "steady_hard", "test"];

/** The family of the workout. A new workout takes it from its steps until the runner chooses. */
const familyField = (h: Html.H<BuilderMessage>, family: WorkoutFamily) =>
  h.select
    .class("rr-select", "rr-prep-family")
    .attr("aria-label", "Family")
    .value(family)
    .on("change", ({ value }) =>
      Option.match(
        Arr.findFirst(FAMILIES, (each) => each === value),
        {
          onNone: () => undefined,
          onSome: (chosen) => BuilderMessage.ChoseFamily({ family: chosen }),
        },
      ),
    )
    .children(
      Arr.map(FAMILIES, (each) =>
        h.option
          .key(each)
          .attr("value", each)
          .selected(each === family)
          .children(FAMILY_NAMES[each]),
      ),
    );

/**
 * The totals of the workout: the time, the distance and the load. A value
 * that needs the average speed of the runner or the default CP is an estimate.
 */
const totalsRow = <M>(
  h: Html.H<M>,
  built: Workout,
  { physiology, cpSource }: BuilderRunner,
  speedMps: number | null,
  unit: DistanceUnit,
) => {
  const totals = plannedTotals(built, physiology.cpWatts, speedMps);
  const exact = plannedTotals(built, physiology.cpWatts, null);
  const total = (label: string, text: string, estimated: boolean) =>
    h.div
      .key(label)
      .children(
        h.dt(label),
        h.dd(valueText(h, { text, estimated: estimated && text !== MISSING })),
      );
  return h.dl
    .class("rr-prep-readouts", "rr-prep-totals")
    .children(
      total("Time", clockText(totals.seconds), exact.seconds === undefined),
      total(
        `Distance ${unit}`,
        distanceNumber(totals.distanceM, unit),
        exact.distanceM === undefined,
      ),
      total("Load", numberText(totals.load), exact.load === undefined || cpSource === "default"),
    );
};

/** The name on the builder: `New workout` until a workout from scratch has a step or a name. */
const builderName = (edit: WorkoutEdit, built: Workout, unit: DistanceUnit): string =>
  isNew(edit) && built.elements.length === 0 && hasAutoName(edit)
    ? "New workout"
    : shownName(built, unit, hasAutoName(edit));

/** The step that the table and the chart mark: the row with the last focus, or first the work step. */
const activeStep = (
  { tree }: WorkoutEdit,
  activeId: number | null,
): { readonly id: number; readonly place: string } | null => {
  const found = Arr.findFirst(placesOf(tree), ({ node }) =>
    activeId === null ? node.type === "step" && node.step.kind === "work" : node.id === activeId,
  );
  if (Option.isNone(found) || found.value.node.type === "repeat") {
    return null;
  }
  const { node, repeat, index } = found.value;
  const outer = repeat === null ? null : placeOf(tree, repeat.id);
  return {
    id: node.id,
    place: outer === null ? stepPlace(index, null) : stepPlace(outer.index, index),
  };
};

/** The builder card: the name and the actions, the totals, the step chart and the step table. */
const builderCard = (
  h: Html.H<BuilderMessage>,
  { edit, activeId, said }: BuilderModel,
  runner: BuilderRunner,
  blocks: BuilderBlocks,
  { display, unit, speedMps }: BuilderUnits,
) => {
  const built = builtWorkout(edit);
  const name = builderName(edit, built, unit);
  const active = activeStep(edit, activeId);
  const extent = extentOf(edit);
  const context: StepTableContext = {
    edit,
    unit,
    display,
    cpWatts: runner.physiology.cpWatts,
    activeId: active?.id ?? null,
  };
  return h.section
    .class("rr-card", "rr-prep-builder")
    .attr("aria-label", name)
    .children(
      h.div
        .class("rr-prep-builder-head")
        .children(
          nameField(h, edit, name),
          familyField(h, built.family),
          writeStatus(h, edit, blocks.blocked),
          h.span.class("rr-prep-grow"),
          builderActions(h, edit, blocks),
        ),
      extent === null
        ? null
        : h.p.key("extent").class("rr-prep-problem").attr("role", "alert").children(extent),
      ...(built.elements.length === 0
        ? []
        : [
            totalsRow(h, built, runner, speedMps, unit).key("totals"),
            // A workout outside the limits can have too many blocks to draw.
            extent === null
              ? h.div
                  .key("chart")
                  .class("rr-prep-steps-wrap")
                  .attrs({ tabindex: "0", role: "region", "aria-label": "Workout structure" })
                  .children(stepChart(h, built, context, active?.place ?? null))
              : null,
            h.div.key("steps").class("rr-prep-step-table-wrap").children(stepTable(h, context)),
          ]),
      addBar(h, edit),
      h.p
        .key("said")
        .class("rr-visually-hidden", "rr-prep-said")
        .attr("role", "status")
        .children(said),
    );
};

/** How the builder shows its values, and the average speed of the runner. */
interface BuilderUnits {
  readonly display: PowerDisplay;
  readonly unit: DistanceUnit;
  readonly speedMps: number | null;
}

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

/** The W' card, or `null` for a workout without a step, outside the limits, or whose balance is not known. */
const builderBalance = <M>(
  h: Html.H<M>,
  edit: WorkoutEdit,
  runner: BuilderRunner,
  display: PowerDisplay,
) => {
  const built = builtWorkout(edit);
  return built.elements.length > 0 &&
    extentOf(edit) === null &&
    hasBalance(timedWorkout(built, runner.physiology))
    ? balanceCard(h, built, runner.physiology, runner.cpSource, runner.wPrimeSource, display)
    : null;
};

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
  isNew(edit)
    ? { kind: "new", id: "" }
    : edit.workoutId !== null && edit.revision !== null
      ? { kind: "saved", id: edit.workoutId }
      : { kind: "template", id: edit.templateId ?? "" };

/** The model that shows one workout, with each sheet closed. A plan on its way goes on. */
const showing = (model: BuilderModel, edit: WorkoutEdit): BuilderModel => ({
  ...withoutSchedule(model),
  edit,
  next: null,
  deleting: false,
  activeId: null,
  said: "",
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
  if (row.kind === "new") {
    return openNew(visit);
  }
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

type BuilderStep<L> = Component.Step<BuilderModel, BuilderMessage, never, never, L>;

/** The step that opens a row of the catalogue. A new workout takes the focus to its first button. */
const openRow = <L extends { readonly queries: { readonly workouts: ListResult } }>(
  $: BuilderStep<L> & L,
  row: CatalogueRow,
) => {
  const next = $.set(opened($.model, row, shownValue($.queries.workouts)));
  return row.kind === "new" ? next.run(focusAdd(null)) : next;
};

/** The number of rows, with each repeat as one. A screen reader reads a status only when its text changes. */
const rowsText = ({ tree }: WorkoutEdit): string => {
  const rows = placesOf(tree).length;
  return `${rows} ${rows === 1 ? "row" : "rows"}`;
};

/** The step after a new row: the first number of the tree that was free is the new row. */
const addedRow = <L>($: BuilderStep<L>, edit: WorkoutEdit, verb: "added" | "copied") => {
  const id = $.model.edit.tree.nextId;
  return $.evolve({
    edit: () => edit,
    activeId: () => id,
    said: () => `${nodeNames(edit.tree).get(id) ?? ""} ${verb}, ${rowsText(edit)}`,
  }).run(focusRow(edit.tree, id));
};

/** Tells if a write still has an answer to come, or an edit is not stored. */
const isUnsaved = (edit: WorkoutEdit): boolean => isEdited(edit) || edit.write._tag === "Saving";

/** Tells if the Schedule sheet holds something that is not stored. */
const isUnplanned = ({ schedule, plan }: BuilderModel): boolean =>
  plan._tag === "Sending" ||
  (schedule !== null && (plan._tag === "Failed" || isSheetChanged(schedule)));

type ListResult = AsyncResult.AsyncResult<WorkoutListDocument, unknown>;

/** The saved workouts of the last read, or `null` while a read runs or after a failed one. */
const readWorkouts = (list: ListResult) =>
  AsyncResult.isSuccess(list) && !list.waiting ? list.value.workouts : null;

/** The edit after the last read of the saved workouts, or the same edit when that read changes nothing. */
const editAfterRead = (edit: WorkoutEdit, list: ListResult): WorkoutEdit => {
  const workouts = readWorkouts(list);
  return workouts === null ? edit : refreshed(edit, workouts);
};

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
 * chart and a step table. The runner starts from nothing or from one of them,
 * adds, copies, moves, removes and edits the steps, saves the workout, and
 * plans it on a day. The W' card checks the planned targets with `validateWorkout`,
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
      activeId: null,
      said: "",
    }),
    update: {
      ChoseWorkout: ($, { row }) =>
        isUnsaved($.model.edit) ? $.evolve({ next: () => row }) : openRow($, row),
      StayedOnWorkout: ($) => $.evolve({ next: () => null }),
      LeftWorkout: ($) => ($.model.next === null ? $.evolve({}) : openRow($, $.model.next)),
      TypedName: ($, { text }) => $.evolve({ edit: (edit) => withName(edit, text) }),
      LeftName: ($) => $.evolve({ edit: withoutEmptyName }),
      ChoseFamily: ($, { family }) => $.evolve({ edit: (edit) => withFamily(edit, family) }),
      TypedField: ($, { place, text }) =>
        $.evolve({ edit: (edit) => withDraft(edit, place, text) }),
      CommittedField: ($, { place, text }) =>
        $.evolve({ edit: (edit) => committed(edit, place, text, unitOf($.queries.settings)) }),
      CommittedDraft: ($, { place }) => {
        const draft = draftOf($.model.edit, place);
        return draft === null
          ? $.evolve({})
          : $.evolve({
              edit: (edit) => committed(edit, place, draft.text, unitOf($.queries.settings)),
            });
      },
      AddedStep: ($, { kind, repeatId }) =>
        addedRow($, withStep($.model.edit, kind, repeatId), "added"),
      AddedRepeat: ($) => addedRow($, withRepeat($.model.edit), "added"),
      CopiedNode: ($, { id }) => addedRow($, withCopy($.model.edit, id), "copied"),
      MovedNode: ($, { id, by }) => {
        const edit = withMove($.model.edit, id, by);
        const place = placeOf(edit.tree, id);
        const name = nodeNames(edit.tree).get(id) ?? "";
        return place === null
          ? $.evolve({})
          : $.evolve({
              edit: () => edit,
              said: () => `${name} moved to ${place.index + 1} of ${place.count}`,
            }).run(focusMoved(edit.tree, id, by));
      },
      RemovedNode: ($, { id }) => {
        const { tree } = $.model.edit;
        const name = nodeNames(tree).get(id) ?? "";
        const next = withoutNode($.model.edit, id);
        return $.evolve({
          edit: () => next,
          activeId: () => neighbourOf(tree, id),
          said: () => `${name} removed, ${rowsText(next)} left`,
        }).run(focusAfterRemoval(tree, id));
      },
      ChoseKind: ($, { id, kind }) => $.evolve({ edit: (edit) => withKind(edit, id, kind) }),
      ChoseEnd: ($, { id, end }) =>
        $.evolve({ edit: (edit) => withEnd(edit, id, end, unitOf($.queries.settings)) }),
      ChoseTarget: ($, { id, target }) => {
        const { runs, fitness, prediction, settings } = $.queries;
        const { physiology } = builderRunner(runnerPhysiology(runs, fitness, prediction, settings));
        return $.evolve({
          edit: (edit) => withTarget(edit, id, target, physiology, unitOf(settings)),
        });
      },
      FocusedRow: ($, { id }) => $.evolve({ activeId: () => id }),
      ResetWorkout: ($) =>
        $.evolve({
          edit: reset,
          activeId: (id) => ($.model.edit.write._tag === "Saving" ? id : null),
        }),
      ClickedSave: ($) => {
        const edit = settled($.model.edit, unitOf($.queries.settings));
        const problem = saveProblem(edit);
        if (problem === null) {
          return $.evolve({ edit: () => edit }).run(
            MakeId.make().pipe(
              Command.map((id) => BuilderMessage.NamedWorkout({ visit: edit.visit, id })),
            ),
          );
        }
        const next = $.evolve({ edit: () => ({ ...edit, checked: true }) });
        const focus = focusProblem(problem);
        return focus === null ? next : next.run(focus);
      },
      NamedWorkout: ($, { visit, id }) => {
        const { edit } = $.model;
        const workoutId = edit.workoutId ?? id;
        if (edit.visit !== visit || !canSave(edit) || saveProblem(edit, workoutId) !== null) {
          return $.evolve({});
        }
        const submission = saveOf(edit, $.model.submissions + 1, workoutId);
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
            waitsFor(edit, submissionId) ? overtaken(edit, readWorkouts($.queries.workouts)) : edit,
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
          h.div.class("rr-prep-builder-column").children(
            oldBanner(h, [runs, fitness, prediction, settings, workouts]),
            builderCard(h, model, runner, builderBlocks(model, source, workouts), {
              display,
              unit,
              speedMps: speedOf(routes),
            }),
            builderBalance(h, edit, runner, display),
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
            builderName(edit, builtWorkout(edit), unit),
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

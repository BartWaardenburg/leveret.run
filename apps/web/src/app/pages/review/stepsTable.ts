/**
 * The structure of a run as a table: the laps of a run without a plan, or the
 * steps of the plan with what the runner did of each one.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import { colorValue, palette, stepKindColors } from "@leveret/tokens/tokens";
import { coordinate } from "@leveret/ui/geometry/number";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import {
  averagePace,
  clockText,
  finite,
  isRep,
  numberText,
  signedWhole,
  stepPace,
} from "../../format.ts";
import {
  distanceNumber,
  distanceText,
  paceNumber,
  UNIT_HEADS,
  withPowerUnit,
} from "../../units.ts";
import { ariaFlag, numberCell } from "../../view.ts";
import {
  hasResult,
  type PlannedStep,
  repCount,
  repCountText,
  STATE_NAMES,
  stepGroups,
  type StepState,
} from "./planSteps.ts";
import { ReviewMessage } from "./RangeInspector.ts";
import {
  NO_SHARES,
  type PowerRange,
  sharedRange,
  stepRange,
  type StepShares,
  stepShares,
  weightedMean,
} from "./steps.ts";

/** The size of the range bar in the steps table, in pixels (Paper: 220 by 12). */
const RANGE_BAR = { width: 220, height: 12, tick: 2.5 } as const;

/** The plain name of each step kind. */
export const KIND_NAMES: Readonly<Record<RunStepResult["kind"], string>> = {
  warmUp: "Warm-up",
  work: "Work",
  recovery: "Recovery",
  coolDown: "Cool-down",
};

/** A power range as `285–300`. */
const rangeText = (range: PowerRange): string =>
  `${numberText(range.min)}\u2013${numberText(range.max)}`;

/** The units of a review: the unit of its distances and paces, and of its powers. */
export interface ReviewUnits {
  readonly distance: DistanceUnit;
  readonly power: PowerUnit;
}

/** The name of a target with its range, such as `Target 285–300 W`. */
export const targetName = (target: PowerRange | null, unit: PowerUnit): string =>
  target === null ? "Target" : `Target ${withPowerUnit(rangeText(target), unit)}`;

/** The planned extent of a step: a duration, a distance, or `Open`. */
const plannedText = (step: RunStepResult, unit: DistanceUnit): string => {
  if (step.plannedDurationSec !== null) {
    return clockText(step.plannedDurationSec);
  }
  if (step.plannedDistanceM !== null) {
    return distanceText(step.plannedDistanceM, unit);
  }
  return "Open";
};

/** Where the average power of a step is against its target. */
type TargetSide = "in" | "over" | "under" | "none";

export const targetSide = (step: RunStepResult): TargetSide => {
  const range = stepRange(step);
  return range === null ? "none" : sideOf(finite(step.averagePowerW), range);
};

/** The smallest room beside the target on a range bar. */
const BAR_PAD: Readonly<Record<PowerUnit, number>> = { W: 10, "% CP": 4 };

/**
 * The powers that the range bar of a target spans: the target in the middle
 * third, so a power just off the target still shows on the bar.
 */
const barDomain = (range: PowerRange, unit: PowerUnit): PowerRange => {
  const pad = Math.max(BAR_PAD[unit], range.max - range.min);
  return { min: range.min - pad, max: range.max + pad };
};

/** Where a power is against a target. */
const sideOf = (power: number | null, range: PowerRange): TargetSide => {
  if (power === null) {
    return "none";
  }
  if (power > range.max) {
    return "over";
  }
  return power < range.min ? "under" : "in";
};

/** The band of the target in a range bar (Paper: olive at 20 %). */
const RANGE_BAND = "rgb(86 99 63 / 20%)";

/**
 * The colour of the power tick of a range bar: olive in the target, and the
 * colours of the over and under lines of the chart outside it.
 */
const TICK_COLORS: Readonly<Record<TargetSide, string>> = {
  in: palette.olive,
  over: palette.deepHeather,
  under: palette.ochre,
  none: palette.olive,
};

/** The target band and the average power of a row: the band in the middle of the bar. */
const rangeBar = <M>(h: Html.H<M>, range: PowerRange, done: number | null, unit: PowerUnit) => {
  const domain = barDomain(range, unit);
  const x = (power: number): number =>
    coordinate(
      Math.min(
        RANGE_BAR.width,
        Math.max(0, ((power - domain.min) / (domain.max - domain.min)) * RANGE_BAR.width),
      ),
    );
  const side = sideOf(done, range);
  return h.svg
    .attrs({
      viewBox: `0 0 ${RANGE_BAR.width} ${RANGE_BAR.height}`,
      width: String(RANGE_BAR.width),
      height: String(RANGE_BAR.height),
      "aria-hidden": "true",
      "data-side": side,
    })
    .children(
      h.rect.attrs({
        x: "0",
        y: "5",
        width: String(RANGE_BAR.width),
        height: "2",
        rx: "1",
        fill: palette.well,
      }),
      h.rect.attrs({
        x: String(x(range.min)),
        y: "2",
        width: String(Math.max(2, x(range.max) - x(range.min))),
        height: "8",
        rx: "2",
        fill: RANGE_BAND,
      }),
      done === null
        ? null
        : h.rect.attrs({
            x: String(
              coordinate(
                Math.min(
                  RANGE_BAR.width - RANGE_BAR.tick,
                  Math.max(0, x(done) - RANGE_BAR.tick / 2),
                ),
              ),
            ),
            y: "0",
            width: String(RANGE_BAR.tick),
            height: String(RANGE_BAR.height),
            rx: String(RANGE_BAR.tick / 2),
            fill: TICK_COLORS[side],
          }),
    );
};

/**
 * `true` when a step has a target: a planned power range, or a share in
 * target that the recorder stored for a heart rate or pace target.
 */
const hasTarget = (step: RunStepResult): boolean =>
  stepRange(step) !== null || finite(step.inTargetPct) !== null;

/**
 * The plan of a step below its name, such as `4:00 @ 285–300 W`. A warm-up,
 * recovery or cool-down without any target reads as easy (`12:00 easy`).
 */
const stepPlanText = (step: RunStepResult, units: ReviewUnits): string => {
  const planned = plannedText(step, units.distance);
  const range = stepRange(step);
  if (range !== null) {
    return `${planned} @ ${withPowerUnit(rangeText(range), units.power)}`;
  }
  return planned === "Open" || step.kind === "work" || hasTarget(step)
    ? planned
    : `${planned} easy`;
};

/** A share as a number, or an empty text without it. The head of its column has the unit. */
const shareText = (value: number | null): string => (value === null ? "" : numberText(value));

/** The In, Over and Under cells of a row. */
const shareCells = <M>(h: Html.H<M>, shares: StepShares) => [
  h.td.class("rr-num", "rr-rv-in").children(shareText(shares.in)),
  h.td.class("rr-num", "rr-rv-off").children(shareText(shares.over)),
  h.td.class("rr-num", "rr-rv-off").children(shareText(shares.under)),
];

/** The alignment of a column of the steps table. */
type ColumnAlign = "start" | "end" | "center";

/** The column heads of the steps table. The unit of a number is in its head. */
const stepColumns = (
  target: PowerRange | null,
  { distance: unit, power }: ReviewUnits,
): ReadonlyArray<readonly [string, ColumnAlign]> => [
  ["Step", "start"],
  ["Time", "end"],
  [UNIT_HEADS[unit], "end"],
  [`Pace /${unit}`, "end"],
  [`Power ${power}`, "end"],
  [target === null ? `Target ${power}` : targetName(target, power), "center"],
  [`Off target ${power}`, "end"],
  ["In %", "end"],
  ["Over %", "end"],
  ["Under %", "end"],
  ["HR bpm", "end"],
];

/**
 * How far a power is outside its target, from the whole numbers that the page
 * shows: above the top, below the bottom, or 0 inside the target. An empty
 * text without a power or a target.
 */
export const offTargetText = (power: number | null, range: PowerRange | null): string => {
  if (power === null || range === null) {
    return "";
  }
  const shown = Math.round(power);
  const nearest = Math.min(Math.round(range.max), Math.max(Math.round(range.min), shown));
  return signedWhole(shown - nearest);
};

/** The kind swatch, the name and the plan of a row. */
const stepName = <M>(h: Html.H<M>, kind: RunStepResult["kind"], name: string, plan: string) => [
  h.span
    .class("rr-rv-step-swatch")
    .attrs({ title: KIND_NAMES[kind], "aria-hidden": "true" })
    .style({ background: colorValue(stepKindColors[kind]) }),
  h.span.class("rr-rv-step-name").children(name),
  h.small(plan),
];

/** What a row measures: one step, or more steps together. */
interface RowValues {
  readonly seconds: number;
  readonly metres: number;
  readonly pace: number | null;
  readonly power: number | null;
  readonly target: PowerRange | null;
  readonly shares: StepShares;
  readonly heartRateBpm: number | null;
}

/** The distance of a step in metres, or 0 without one. */
const stepMetres = (step: RunStepResult): number => finite(step.actualDistanceM) ?? 0;

/** The values of one step, with the share in target that the API stored for it. */
const stepValues = (detail: RunDetailDocument, step: RunStepResult): RowValues => ({
  seconds: step.actualDurationSec,
  metres: step.actualDistanceM,
  pace: stepPace(step),
  power: finite(step.averagePowerW),
  target: stepRange(step),
  shares: hasTarget(step) ? stepShares(detail, [step]) : NO_SHARES,
  heartRateBpm: finite(step.averageHeartRateBpm),
});

/** The values of work steps together. */
const workValues = (detail: RunDetailDocument, work: ReadonlyArray<RunStepResult>): RowValues => {
  const seconds = Arr.reduce(work, 0, (total, step) => total + step.actualDurationSec);
  const metres = Arr.reduce(work, 0, (total, step) => total + stepMetres(step));
  return {
    seconds,
    metres,
    pace: averagePace(metres, seconds, null),
    power: weightedMean(work, (step) => step.averagePowerW),
    target: sharedRange(work),
    shares: stepShares(detail, work),
    heartRateBpm: weightedMean(work, (step) => step.averageHeartRateBpm),
  };
};

/** The value cells of a row. `noTarget` is the text of a step without any target. */
const valueCells = <M>(
  h: Html.H<M>,
  values: RowValues,
  { distance: unit, power: powerUnit }: ReviewUnits,
  noTarget: string | null,
) => [
  numberCell(h, clockText(values.seconds)),
  numberCell(h, distanceNumber(values.metres, unit)),
  numberCell(h, paceNumber(values.pace, unit)),
  numberCell(h, numberText(values.power), true),
  h.td
    .class("rr-rv-target")
    .children(
      values.target !== null
        ? rangeBar(h, values.target, values.power, powerUnit)
        : noTarget === null
          ? null
          : h.span.class("rr-rv-micro").children(noTarget),
    ),
  numberCell(h, offTargetText(values.power, values.target)),
  ...shareCells(h, values.shares),
  numberCell(h, numberText(values.heartRateBpm)),
];

/** The value cells of a step that the runner did not do. */
const emptyCells = <M>(h: Html.H<M>) => [
  ...Arr.makeBy(4, () => numberCell(h, "-")),
  h.td(),
  ...Arr.makeBy(4, () => h.td()),
  numberCell(h, "-"),
];

/** The mark of a step that is not done, cut short or trimmed. */
const stateMark = <M>(h: Html.H<M>, state: StepState) =>
  state === "done"
    ? null
    : h.span.class("rr-rv-state").attr("data-state", state).children(STATE_NAMES[state]);

/** One step of the steps table. A step without a target has no range bar and no shares. */
const stepRow = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  item: PlannedStep,
  units: ReviewUnits,
  place: "single" | "in-set",
) => {
  const { planned, state, step } = item;
  const plan = stepPlanText(
    {
      ...step,
      plannedDurationSec: planned.durationSec,
      plannedDistanceM: planned.distanceM,
    },
    units,
  );
  return h.tr
    .key(String(step.stepIndex))
    .attrs({
      "data-kind": step.kind,
      "data-state": state,
      "data-place": place === "in-set" ? place : undefined,
    })
    .children(
      h.th
        .attr("scope", "row")
        .children(
          h.span
            .class("rr-rv-step")
            .children(stepName(h, step.kind, step.name, plan), stateMark(h, state)),
        ),
      ...(hasResult(item)
        ? valueCells(h, stepValues(detail, step), units, hasTarget(step) ? null : "No target")
        : emptyCells(h)),
    );
};

const isDone = ({ state }: PlannedStep): boolean => state === "done";

/** The results of the steps that the runner started. */
const resultsOf = (items: ReadonlyArray<PlannedStep>): ReadonlyArray<RunStepResult> =>
  Arr.map(Arr.filter(items, hasResult), ({ step }) => step);

/** The plan of a set below its count, such as `1:00 @ 300–320 W`. */
const setPlanText = (
  reps: Arr.NonEmptyReadonlyArray<PlannedStep>,
  { distance, power }: ReviewUnits,
): string => {
  const { planned, step } = reps[0];
  const extent = plannedText(
    { ...step, plannedDurationSec: planned.durationSec, plannedDistanceM: planned.distanceM },
    distance,
  );
  const target = sharedRange(resultsOf(reps));
  return target === null ? extent : `${extent} @ ${withPowerUnit(rangeText(target), power)}`;
};

/**
 * The rows of a set: the values of its reps together, and below them each rep
 * when the set is open.
 */
const setRows = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  reps: Arr.NonEmptyReadonlyArray<PlannedStep>,
  units: ReviewUnits,
  isOpen: boolean,
) => {
  const work = resultsOf(reps);
  const first = reps[0].step.stepIndex;
  return [
    h.tr
      .key(`set-${first}`)
      .attrs({ "data-kind": "work", "data-set": isOpen ? "open" : "closed" })
      .children(
        h.th.attr("scope", "row").children(
          h.button
            .class("rr-rv-set", "rr-rv-step")
            .attrs({ type: "button", "aria-expanded": ariaFlag(isOpen) })
            .on("click", ReviewMessage.ToggledSet({ stepIndex: first }))
            .children(
              stepName(h, "work", `${reps.length} reps`, setPlanText(reps, units)),
              h.span
                .class("rr-rv-state")
                .children(`${Arr.filter(reps, isDone).length} of ${reps.length}`),
            ),
        ),
        ...(work.length === 0
          ? emptyCells(h)
          : valueCells(h, workValues(detail, work), units, null)),
      ),
    ...(isOpen ? Arr.map(reps, (item) => stepRow(h, detail, item, units, "in-set")) : []),
  ];
};

/** The reps of the total row, such as `5 x 4:00`, or `5 reps` when their plans differ. */
const repsText = (
  plan: ReadonlyArray<PlannedStep>,
  work: ReadonlyArray<RunStepResult>,
  unit: DistanceUnit,
): string => {
  const { done, planned: count } = repCount(plan);
  if (done < count) {
    return repCountText(plan);
  }
  const extents = Arr.dedupe(
    Arr.map(
      Arr.filter(plan, ({ step }) => isRep(step)),
      ({ planned, step }) =>
        planned.durationSec === null && planned.distanceM === null
          ? clockText(step.actualDurationSec)
          : plannedText(
              {
                ...step,
                plannedDurationSec: planned.durationSec,
                plannedDistanceM: planned.distanceM,
              },
              unit,
            ),
    ),
  );
  return extents.length === 1 && extents[0] !== undefined
    ? `${work.length} x ${extents[0]}`
    : `${work.length} ${work.length === 1 ? "rep" : "reps"}`;
};

/** The total row of the work steps: their time, distance, pace, power, shares and heart rate. */
const workTotalRow = <M>(
  h: Html.H<M>,
  detail: RunDetailDocument,
  plan: ReadonlyArray<PlannedStep>,
  units: ReviewUnits,
) => {
  const work = Arr.filter(resultsOf(plan), isRep);
  return work.length === 0
    ? null
    : h.tfoot(
        h.tr
          .attr("data-total", "work")
          .children(
            h.th
              .attr("scope", "row")
              .children(
                h.span
                  .class("rr-rv-step")
                  .children(
                    stepName(h, "work", "Work total", repsText(plan, work, units.distance)),
                  ),
              ),
            ...valueCells(h, workValues(detail, work), units, null),
          ),
      );
};

/**
 * Tells if a set shows its reps. A set with a rep that is not done is open, and
 * the others are closed. The button of a set turns this around.
 */
const isOpenSet = (
  reps: Arr.NonEmptyReadonlyArray<PlannedStep>,
  toggled: ReadonlyArray<number>,
): boolean => !Arr.every(reps, isDone) !== Arr.contains(toggled, reps[0].step.stepIndex);

/**
 * The planned and actual numbers of the warm-up, the reps and the
 * cool-down, as the Paper review draws them: each step with its plan, the
 * target band and the power on one shared range, the time in, over and
 * under the target, and a total row of the reps. A step of the plan that the
 * runner did not do has a row without values. The recoveries are not in
 * the table: the strip and the chart show them.
 */
const stepsTable = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  plan: ReadonlyArray<PlannedStep>,
  units: ReviewUnits,
  toggled: ReadonlyArray<number>,
) => {
  const target = sharedRange(Arr.filter(resultsOf(plan), isRep));
  return h.div.class("rr-card", "rr-rv-steps").children(
    h.div
      .class("rr-table-wrap")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Planned and actual steps" })
      .children(
        h.table
          .class("rr-table", "rr-rv-table")
          .attr("aria-label", "Steps")
          .children(
            h.thead(
              h.tr(
                Arr.map(stepColumns(target, units), ([label, align]) =>
                  h.th
                    .key(label)
                    .attrs({ scope: "col", "data-align": align })
                    .class(align === "end" && "rr-num")
                    .children(label),
                ),
              ),
            ),
            h.tbody(
              Arr.flatMap(stepGroups(plan), (group) =>
                group._tag === "step"
                  ? [stepRow(h, detail, group.item, units, "single")]
                  : setRows(h, detail, group.reps, units, isOpenSet(group.reps, toggled)),
              ),
            ),
            workTotalRow(h, detail, plan, units),
          ),
      ),
  );
};

/** The column heads of the laps table. */
const lapColumns = ({ distance: unit, power }: ReviewUnits): ReadonlyArray<string> => [
  "Lap",
  "Time",
  UNIT_HEADS[unit],
  `Pace /${unit}`,
  `Power ${power}`,
  "HR bpm",
];

/** The laps of a run without a plan. A lap has no target, so the table has no columns for one. */
const lapsTable = <M>(
  h: Html.H<M>,
  laps: ReadonlyArray<RunStepResult>,
  units: ReviewUnits,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> => {
  const unit = units.distance;
  return h.div.class("rr-card", "rr-rv-steps").children(
    h.div
      .class("rr-table-wrap")
      .attrs({ tabindex: "0", role: "region", "aria-label": "Laps of the run" })
      .children(
        h.table
          .class("rr-table", "rr-rv-table")
          .attr("aria-label", "Laps")
          .children(
            h.thead(
              h.tr(
                Arr.map(lapColumns(units), (label, index) =>
                  h.th
                    .key(label)
                    .attrs({ scope: "col", "data-align": index === 0 ? "start" : "end" })
                    .class(index > 0 && "rr-num")
                    .children(label),
                ),
              ),
            ),
            h.tbody(
              Arr.map(laps, (lap) =>
                h.tr
                  .key(String(lap.stepIndex))
                  .children(
                    h.th
                      .attr("scope", "row")
                      .children(h.span.class("rr-rv-step-name").children(lap.name)),
                    numberCell(h, clockText(lap.actualDurationSec)),
                    numberCell(h, distanceNumber(lap.actualDistanceM, unit)),
                    numberCell(h, paceNumber(stepPace(lap), unit)),
                    numberCell(h, numberText(lap.averagePowerW), true),
                    numberCell(h, numberText(lap.averageHeartRateBpm)),
                  ),
              ),
            ),
          ),
      ),
  );
};

/** The laps of a run without a plan, or the planned and actual steps of a workout. */
export const structureTable = (
  h: Html.H<ReviewMessage>,
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
  plan: ReadonlyArray<PlannedStep>,
  units: ReviewUnits,
  toggled: ReadonlyArray<number>,
): Html.Element<ReviewMessage, never, Html.Events, HTMLDivElement, "div"> =>
  Arr.every(steps, (step) => step.isLap === true)
    ? lapsTable(h, steps, units)
    : stepsTable(h, detail, plan, units, toggled);

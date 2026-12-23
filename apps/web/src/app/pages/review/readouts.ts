/**
 * The readouts row of a run review, as the Paper review draws it: the gauge
 * of the work power against the target, the grid of six readouts, and the
 * reps of this run against the newest earlier run of the same family and
 * the same plan. The numbers come from the run detail. The comparison reads
 * the detail of the earlier run with its own query.
 */
import type { RunDetailDocument, RunStepResult, RunSummary } from "@leveret/contract/Runs";
import { icon, type IconName } from "@leveret/ui/components/icons";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Str from "effect/String";
import {
  clockText,
  finite,
  numberText,
  paceSecPerKm,
  rowDayText,
  signedWhole,
  timeText,
} from "../../format.ts";
import { compareTable } from "../../compareTable.ts";
import { runClock } from "../../days.ts";
import { GetRun, GetSettings, shownValue } from "../../leveret.ts";
import { AppRoute } from "../../routes.ts";
import {
  distanceNumber,
  paceNumber,
  type PowerDisplay,
  PowerDisplayProps,
  powerIn,
  unitOf,
  withPowerUnit,
} from "../../units.ts";
import { oldBanner } from "../../view.ts";
import { reviewSteps, sharedRange, stepAt, stepRange, stepShares, weightedMean } from "./steps.ts";

/** A planned power range, in watts or as the display counts it. */
const Range = Schema.Struct({ min: Schema.Finite, max: Schema.Finite });

type Range = typeof Range.Type;

/**
 * The share of the work time under, in and over the target, in percent. The
 * under and over shares are `null` when the power samples do not split the
 * time off target.
 */
const Shares = Schema.Struct({
  under: Schema.NullOr(Schema.Finite),
  in: Schema.Finite,
  over: Schema.NullOr(Schema.Finite),
});

type Shares = typeof Shares.Type;

/** One work step: its name, its mean power, its planned duration or distance, and its planned range. */
const Rep = Schema.Struct({
  name: Schema.String,
  powerW: Schema.NullOr(Schema.Finite),
  plannedDurationSec: Schema.NullOr(Schema.Finite),
  plannedDistanceM: Schema.NullOr(Schema.Finite),
  target: Schema.NullOr(Range),
});

/** The numbers of the readouts row of one run. */
const Readouts = Schema.Struct({
  /** The start on the wall clock of the run. */
  startedAt: Schema.Finite,
  distanceM: Schema.NullOr(Schema.Finite),
  paceSecPerKm: Schema.NullOr(Schema.Finite),
  durationSec: Schema.Finite,
  averagePowerW: Schema.NullOr(Schema.Finite),
  averageHeartRateBpm: Schema.NullOr(Schema.Finite),
  workPowerW: Schema.NullOr(Schema.Finite),
  workHeartRateBpm: Schema.NullOr(Schema.Finite),
  inTargetPct: Schema.NullOr(Schema.Finite),
  normalisedPowerW: Schema.NullOr(Schema.Finite),
  peakHeartRateBpm: Schema.NullOr(Schema.Finite),
  peakStep: Schema.NullOr(Schema.String),
  target: Schema.NullOr(Range),
  shares: Schema.NullOr(Shares),
  reps: Schema.Array(Rep),
});

/** The numbers of the readouts row of one run. */
type Readouts = typeof Readouts.Type;

/** The seconds of the rolling mean of normalised power. */
const NP_WINDOW = 30;

/**
 * The power of a run as runs of consecutive elapsed seconds, each second
 * with its watts. A gap in the recording or a second without power starts
 * a new run.
 */
const secondRuns = (
  elapsedSec: ReadonlyArray<number>,
  powerW: ReadonlyArray<number | null>,
): ReadonlyArray<ReadonlyArray<number>> => {
  const bySecond = new Map<number, number>();
  for (const [index, second] of elapsedSec.entries()) {
    const watts = finite(powerW[index] ?? null);
    if (Number.isFinite(second) && watts !== null) {
      bySecond.set(Math.round(second), watts);
    }
  }
  const seconds = Arr.sort([...bySecond.keys()], (a: number, b: number) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const runs: Array<Array<number>> = [];
  let previous: number | null = null;
  for (const second of seconds) {
    const watts = bySecond.get(second) ?? 0;
    const last = runs[runs.length - 1];
    if (last !== undefined && previous === second - 1) {
      last.push(watts);
    } else {
      runs.push([watts]);
    }
    previous = second;
  }
  return runs;
};

/** The fourth power of each 30 second rolling mean of one run of consecutive seconds. */
const windowPowers = (watts: ReadonlyArray<number>): ReadonlyArray<number> => {
  const out: Array<number> = [];
  let sum = 0;
  for (const [index, value] of watts.entries()) {
    sum += value - (index >= NP_WINDOW ? (watts[index - NP_WINDOW] ?? 0) : 0);
    if (index >= NP_WINDOW - 1) {
      out.push((sum / NP_WINDOW) ** 4);
    }
  }
  return out;
};

/**
 * The normalised power of a run: the fourth root of the mean fourth power of
 * the 30 second rolling mean of power. The windows run on the elapsed
 * seconds, so a window counts only when each of its 30 seconds has a power
 * sample. A gap in the recording or a second without power ends the window.
 * `null` without one full window.
 */
export const normalisedPower = (
  elapsedSec: ReadonlyArray<number>,
  powerW: ReadonlyArray<number | null>,
): number | null => {
  const powers = Arr.flatMap(secondRuns(elapsedSec, powerW), windowPowers);
  return powers.length === 0
    ? null
    : (Arr.reduce(powers, 0, (total, value) => total + value) / powers.length) ** 0.25;
};

/** The highest heart rate sample and the step that holds it, or `null` without heart rate. */
const peakHeartRate = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): { readonly bpm: number; readonly step: string | null } | null => {
  let best: { bpm: number; second: number } | null = null;
  for (const [index, value] of detail.columns.heartRateBpm.entries()) {
    const bpm = finite(value);
    const second = detail.columns.elapsedSec[index];
    if (bpm !== null && second !== undefined && (best === null || bpm > best.bpm)) {
      best = { bpm, second };
    }
  }
  return best === null ? null : { bpm: best.bpm, step: stepAt(steps, best.second)?.name ?? null };
};

/**
 * The numbers of the readouts row of a run, on the steps of its shown
 * timeline. The time in target is the stored share of each work step,
 * weighted by its time, as the iPhone app reads it.
 */
export const reviewReadouts = (
  detail: RunDetailDocument,
  steps: ReadonlyArray<RunStepResult>,
): Readouts => {
  const run = detail.run;
  const work = Arr.filter(steps, (step) => step.kind === "work");
  const target = sharedRange(work);
  const peak = peakHeartRate(detail, steps);
  const split = stepShares(detail, work);
  const shares = split.in === null ? null : { ...split, in: split.in };
  return {
    startedAt: runClock(run),
    distanceM: finite(run.distanceM),
    paceSecPerKm: paceSecPerKm(run.averageSpeedMps),
    durationSec: run.durationSec,
    averagePowerW: finite(run.averagePowerW),
    averageHeartRateBpm: finite(run.averageHeartRateBpm),
    workPowerW: weightedMean(work, (step) => step.averagePowerW),
    workHeartRateBpm: weightedMean(work, (step) => step.averageHeartRateBpm),
    inTargetPct: split.in,
    normalisedPowerW: normalisedPower(detail.columns.elapsedSec, detail.columns.powerW),
    peakHeartRateBpm: peak?.bpm ?? finite(run.maxHeartRateBpm),
    peakStep: peak?.step ?? null,
    target,
    shares,
    reps: Arr.map(work, (step) => ({
      name: step.name,
      powerW: finite(step.averagePowerW),
      plannedDurationSec: finite(step.plannedDurationSec),
      plannedDistanceM: finite(step.plannedDistanceM),
      target: stepRange(step),
    })),
  };
};

/** The readouts of a run on the steps of its trim, as the review shows the run. */
export const runReadouts = (detail: RunDetailDocument): Readouts =>
  reviewReadouts(detail, reviewSteps(detail));

/**
 * The readouts of an earlier run from its row in the run list: the start,
 * the distance, the pace, the time and the averages. The list has no steps
 * and no samples, so the other readouts are `null`.
 */
export const summaryReadouts = (run: RunSummary): Readouts => ({
  startedAt: runClock(run),
  distanceM: finite(run.distanceM),
  paceSecPerKm: paceSecPerKm(run.averageSpeedMps),
  durationSec: run.durationSec,
  averagePowerW: finite(run.averagePowerW),
  averageHeartRateBpm: finite(run.averageHeartRateBpm),
  workPowerW: null,
  workHeartRateBpm: null,
  inTargetPct: null,
  normalisedPowerW: null,
  peakHeartRateBpm: finite(run.maxHeartRateBpm),
  peakStep: null,
  target: null,
  shares: null,
  reps: [],
});

/** The readouts with their powers and targets as the display counts them. */
const inDisplay = (readouts: Readouts, display: PowerDisplay): Readouts => {
  if (display.unit === "W") {
    return readouts;
  }
  const rangeIn = (range: Range | null): Range | null => {
    const min = powerIn(range?.min, display);
    const max = powerIn(range?.max, display);
    return min === null || max === null ? null : { min, max };
  };
  return {
    ...readouts,
    averagePowerW: powerIn(readouts.averagePowerW, display),
    workPowerW: powerIn(readouts.workPowerW, display),
    normalisedPowerW: powerIn(readouts.normalisedPowerW, display),
    target: rangeIn(readouts.target),
    reps: Arr.map(readouts.reps, (rep) => ({
      ...rep,
      powerW: powerIn(rep.powerW, display),
      target: rangeIn(rep.target),
    })),
  };
};

/** `true` when two ranges are both absent or have the same ends. */
const sameRange = (a: Range | null, b: Range | null): boolean =>
  a === null || b === null ? a === b : a.min === b.min && a.max === b.max;

/**
 * `true` when two runs follow the same plan: the same number of work steps,
 * each with the same planned duration, planned distance and planned range.
 */
export const samePlan = (a: Readouts, b: Readouts): boolean =>
  a.reps.length > 0 &&
  a.reps.length === b.reps.length &&
  Arr.every(a.reps, (rep, index) => {
    const other = b.reps[index];
    return (
      other !== undefined &&
      rep.plannedDurationSec === other.plannedDurationSec &&
      rep.plannedDistanceM === other.plannedDistanceM &&
      sameRange(rep.target, other.target)
    );
  });

/** `15 Dec` in UTC, for the legend and the change line of the comparison. */
export const dayMonthText = (epochMs: number): string => {
  const day = rowDayText(epochMs);
  return day === "-" ? day : Str.slice(4)(day);
};

/** The change between two values as the page shows them: the difference of the whole numbers. */
const shownChange = (now: number | null, before: number | null): number | null =>
  now === null || before === null ? null : Math.round(now) - Math.round(before);

/** A whole change as text with a sign, such as `+4 W` or `±0 bpm`. */
const changeText = (change: number, unit: string): string => {
  const sign = change > 0 ? "+" : change < 0 ? "\u2212" : "\u00B1";
  return `${sign}${Math.abs(change)} ${unit}`;
};

/** The tone of a change: olive in the good direction, deep heather otherwise. */
type ChangeTone = "good" | "bad";

/** The tone of a shown change, or `undefined` for equal or missing values. */
const changeTone = (change: number | null, higherIsBetter: boolean): ChangeTone | undefined =>
  change === null || change === 0 ? undefined : change > 0 === higherIsBetter ? "good" : "bad";

/** The detail line of a readout: a change against the earlier run, or a quiet note. */
type Detail =
  | { readonly _tag: "change"; readonly text: string; readonly tone: ChangeTone | undefined }
  | { readonly _tag: "note"; readonly text: string }
  | null;

/** The change of a value against the earlier run, or `null` when either value is missing. */
const change = (
  now: number | null,
  before: number | null,
  unit: string,
  higherIsBetter: boolean,
  day: string,
): Detail => {
  const shown = shownChange(now, before);
  return shown === null
    ? null
    : {
        _tag: "change",
        text: `${changeText(shown, unit)} vs ${day}`,
        tone: changeTone(shown, higherIsBetter),
      };
};

/** One cell of the readout grid. */
interface Cell {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  readonly value: string;
  readonly unit: string;
  readonly detail: Detail;
}

/** A value as text, or `-` without it. */
const valueText = (value: number | null, decimals = 0): string => numberText(value, decimals);

/** The six cells of the grid of a workout with work steps. */
const workoutCells = (
  now: Readouts,
  before: Readouts | null,
  unit: DistanceUnit,
  powerUnit: PowerUnit,
): ReadonlyArray<Cell> => {
  const day = before === null ? "" : dayMonthText(before.startedAt);
  const vs = (
    pick: (readouts: Readouts) => number | null,
    unit: string,
    higherIsBetter: boolean,
  ): Detail =>
    before === null ? null : change(pick(now), pick(before), unit, higherIsBetter, day);
  return [
    {
      key: "inTarget",
      icon: "target",
      label: "In target",
      value: valueText(now.inTargetPct),
      unit: "%",
      detail: vs((r) => r.inTargetPct, "pts", true),
    },
    {
      key: "workPower",
      icon: "power",
      label: "Work power",
      value: valueText(now.workPowerW),
      unit: powerUnit,
      detail: vs((r) => r.workPowerW, powerUnit === "W" ? "W" : "pts", true),
    },
    {
      key: "workHeartRate",
      icon: "heartRate",
      label: "Work heart rate",
      value: valueText(now.workHeartRateBpm),
      unit: "bpm",
      detail: vs((r) => r.workHeartRateBpm, "bpm", false),
    },
    ...sharedCells(now, unit, powerUnit),
  ];
};

/** The cells that every run shows: distance with pace, normalised power, and peak heart rate. */
const sharedCells = (
  now: Readouts,
  unit: DistanceUnit,
  powerUnit: PowerUnit,
): ReadonlyArray<Cell> => [
  {
    key: "distance",
    icon: "distance",
    label: "Distance",
    value: distanceNumber(now.distanceM, unit),
    unit,
    detail:
      now.paceSecPerKm === null
        ? null
        : { _tag: "note", text: `${paceNumber(now.paceSecPerKm, unit)} /${unit} avg` },
  },
  {
    key: "normalisedPower",
    icon: "power",
    label: "Normalised power",
    value: valueText(now.normalisedPowerW),
    unit: powerUnit,
    detail:
      now.averagePowerW === null
        ? null
        : { _tag: "note", text: `Avg ${withPowerUnit(valueText(now.averagePowerW), powerUnit)}` },
  },
  {
    key: "peakHeartRate",
    icon: "heartRate",
    label: "Peak heart rate",
    value: valueText(now.peakHeartRateBpm),
    unit: "bpm",
    detail: now.peakStep === null ? null : { _tag: "note", text: now.peakStep },
  },
];

/** The six cells of the grid of a run without work steps. */
const runCells = (now: Readouts, unit: DistanceUnit, powerUnit: PowerUnit): ReadonlyArray<Cell> => [
  {
    key: "elapsed",
    icon: "time",
    label: "Elapsed",
    value: clockText(now.durationSec),
    unit: "",
    detail: null,
  },
  {
    key: "avgPower",
    icon: "power",
    label: "Avg power",
    value: valueText(now.averagePowerW),
    unit: powerUnit,
    detail: null,
  },
  {
    key: "heartRate",
    icon: "heartRate",
    label: "Heart rate",
    value: valueText(now.averageHeartRateBpm),
    unit: "bpm",
    detail: null,
  },
  ...sharedCells(now, unit, powerUnit),
];

/** One cell of the grid: the icon and the micro label, the value and its unit, and the detail. */
const cellView = <M>(h: Html.H<M>, cell: Cell) =>
  h.div
    .key(cell.key)
    .class("rr-rv-cell")
    .attrs({ role: "group", "aria-label": cell.label, "data-cell": cell.key })
    .children(
      h.span.class("rr-rv-cell-label").children(icon(h, cell.icon, 12), cell.label),
      h.span
        .class("rr-rv-cell-value")
        .children(
          h.b(cell.value),
          cell.unit === "" || cell.value === "-" ? null : " ",
          cell.unit === "" || cell.value === "-" ? null : h.small(cell.unit),
        ),
      cell.detail === null
        ? h.span.class("rr-rv-cell-detail").attr("aria-hidden", "true")
        : h.span
            .class("rr-rv-cell-detail")
            .attr("data-tone", cell.detail._tag === "change" ? cell.detail.tone : undefined)
            .children(cell.detail.text),
    );

/** The size and the arc of the gauge, in pixels. */
const GAUGE = { width: 248, height: 118, cx: 124, cy: 114, r: 89 } as const;

/** The span of the gauge, and the distances between its ticks and its labels, in each unit. */
const GAUGE_SCALES: Readonly<
  Record<
    PowerUnit,
    {
      readonly span: number;
      readonly tick: number;
      readonly middle: number;
      readonly major: number;
    }
  >
> = {
  W: { span: 100, tick: 2, middle: 10, major: 20 },
  "% CP": { span: 40, tick: 1, middle: 5, major: 10 },
};

/** The point of the gauge at a power, at radius `r`. */
const gaugePoint = (
  domain: Range,
  watts: number,
  r: number,
): { readonly x: number; readonly y: number } => {
  const share = Math.min(1, Math.max(0, (watts - domain.min) / (domain.max - domain.min)));
  const angle = Math.PI * (1 - share);
  return {
    x: Math.round((GAUGE.cx + r * Math.cos(angle)) * 100) / 100,
    y: Math.round((GAUGE.cy - r * Math.sin(angle)) * 100) / 100,
  };
};

/** The arc of the gauge between two powers. */
const gaugeArc = (domain: Range, from: number, to: number): string => {
  const a = gaugePoint(domain, from, GAUGE.r);
  const b = gaugePoint(domain, to, GAUGE.r);
  return `M${a.x},${a.y}A${GAUGE.r},${GAUGE.r} 0 0 1 ${b.x},${b.y}`;
};

/** The powers that the gauge spans, around the middle of the target on a grid of 10. */
const gaugeDomain = (target: Range, span: number): Range => {
  const middle = Math.round((target.min + target.max) / 20) * 10;
  return { min: middle - span / 2, max: middle + span / 2 };
};

/**
 * The gauge of the work power: the target on the arc, the ticks and labels
 * of `GAUGE_SCALES`, a dot for each rep, the needle at the mean work power,
 * and the share of the work under, in and over the target below it.
 */
const gauge = <M>(
  h: Html.H<M>,
  readouts: Readouts,
  target: Range,
  power: number,
  powerUnit: PowerUnit,
) => {
  const scale = GAUGE_SCALES[powerUnit];
  const domain = gaugeDomain(target, scale.span);
  const ticks = Arr.makeBy(scale.span / scale.tick + 1, (index) => domain.min + index * scale.tick);
  const needleFrom = gaugePoint(domain, power, 66);
  const needleTo = gaugePoint(domain, power, 87);
  const shares = readouts.shares;
  return h.section
    .class("rr-card", "rr-rv-gauge")
    .attr("aria-label", "Work power against the target")
    .children(
      h.svg
        .attrs({
          viewBox: `0 0 ${GAUGE.width} ${GAUGE.height}`,
          width: String(GAUGE.width),
          height: String(GAUGE.height),
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: gaugeArc(domain, domain.min, domain.max),
            fill: "none",
            stroke: "var(--color-rail-active)",
            "stroke-width": "7",
          }),
          h.path.attrs({
            d: gaugeArc(domain, target.min, target.max),
            fill: "none",
            stroke: "var(--color-olive)",
            "stroke-width": "7",
            "data-target": `${target.min}-${target.max}`,
          }),
          Arr.map(ticks, (watts) => {
            const major = (watts - domain.min) % scale.major === 0;
            const middle = !major && (watts - domain.min) % scale.middle === 0;
            const outer = gaugePoint(domain, watts, 100);
            const inner = gaugePoint(domain, watts, major ? 93 : middle ? 95 : 97);
            const text = gaugePoint(domain, watts, 110);
            /* A share of the em, so larger text keeps clear of the arc at the sides. */
            const side = (text.x - GAUGE.cx) / 110;
            return h.g.key(String(watts)).children(
              h.line.attrs({
                x1: String(outer.x),
                y1: String(outer.y),
                x2: String(inner.x),
                y2: String(inner.y),
                stroke: major ? "var(--color-ink)" : "var(--color-tick)",
                "stroke-width": major ? "1" : "0.7",
              }),
              major
                ? h.svgText
                    .attrs({
                      x: String(Math.round((text.x - side * 7.2) * 10) / 10),
                      dx: `${Math.round(side * 90) / 100}em`,
                      y: String(Math.round((text.y + 3) * 10) / 10),
                      "text-anchor": "middle",
                      "font-size": "11",
                      "letter-spacing": "0.04em",
                      fill: "var(--color-label)",
                    })
                    .children(String(watts))
                : null,
            );
          }),
          Arr.flatMap(readouts.reps, (rep, index) => {
            if (rep.powerW === null) {
              return [];
            }
            const dot = gaugePoint(domain, rep.powerW, 101.5);
            return [
              h.circle.key(`rep-${index}`).attrs({
                cx: String(dot.x),
                cy: String(dot.y),
                r: "2.4",
                fill: "var(--color-olive)",
                stroke: "var(--color-surface)",
              }),
            ];
          }),
          h.line.attrs({
            x1: String(needleFrom.x),
            y1: String(needleFrom.y),
            x2: String(needleTo.x),
            y2: String(needleTo.y),
            stroke: "var(--color-ink)",
            "stroke-width": "2",
            "stroke-linecap": "round",
          }),
        ),
      h.div
        .class("rr-rv-gauge-value")
        .children(h.b(valueText(power)), h.span(`${powerUnit} work avg`)),
      shares === null
        ? null
        : h.div.class("rr-rv-shares").children(
            h.div
              .class("rr-rv-shares-bar")
              .attr("aria-hidden", "true")
              .children(
                h.span.attr("data-side", "under").style({ width: `${shares.under ?? 0}%` }),
                h.span.attr("data-side", "in").style({ width: `${shares.in}%` }),
                h.span.attr("data-side", "over").style({ width: `${shares.over ?? 0}%` }),
              ),
            h.dl.children(
              Arr.map(
                [
                  ["under", "Under", shares.under],
                  ["in", "In", shares.in],
                  ["over", "Over", shares.over],
                ] as const,
                ([key, name, value]) =>
                  h.div
                    .key(key)
                    .children(h.dt(name), h.dd(value === null ? "-" : `${Math.round(value)}%`)),
              ),
            ),
          ),
    );
};

/** The size of the bar of one rep in the comparison, in pixels. */
const REP_BAR = { width: 120, height: 14 } as const;

/** The powers that the rep bars span: the target with room for every rep. */
const repDomain = (now: Readouts, before: Readouts, powerUnit: PowerUnit): Range | null => {
  const values = Arr.flatMap([...now.reps, ...before.reps], (rep) => [
    ...(rep.powerW === null ? [] : [rep.powerW]),
    ...(rep.target === null ? [] : [rep.target.min, rep.target.max]),
  ]);
  if (values.length === 0) {
    return null;
  }
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = Math.max(powerUnit === "W" ? 8 : 3, (high - low) * 0.25);
  return { min: low - pad, max: high + pad };
};

/** One rep of the comparison: the target band, the earlier power and this power. */
const repBar = <M>(
  h: Html.H<M>,
  domain: Range,
  target: Range | null,
  now: number | null,
  before: number | null,
) => {
  const x = (watts: number): number =>
    Math.round(((watts - domain.min) / (domain.max - domain.min)) * REP_BAR.width * 10) / 10;
  const middle = String(REP_BAR.height / 2);
  return h.svg
    .attrs({
      viewBox: `0 0 ${REP_BAR.width} ${REP_BAR.height}`,
      width: String(REP_BAR.width),
      height: String(REP_BAR.height),
      "aria-hidden": "true",
    })
    .children(
      h.line.attrs({
        x1: "0",
        x2: String(REP_BAR.width),
        y1: middle,
        y2: middle,
        stroke: "var(--color-border)",
      }),
      target === null
        ? null
        : h.rect.attrs({
            x: String(x(target.min)),
            y: "2",
            width: String(Math.max(2, x(target.max) - x(target.min))),
            height: "10",
            rx: "2",
            fill: "rgb(86 99 63 / 14%)",
          }),
      now === null || before === null
        ? null
        : h.line.attrs({
            x1: String(x(before)),
            x2: String(x(now)),
            y1: middle,
            y2: middle,
            stroke: "rgb(31 29 26 / 35%)",
            "stroke-width": "1.5",
          }),
      before === null
        ? null
        : h.circle.attrs({
            cx: String(x(before)),
            cy: middle,
            r: "3.2",
            fill: "var(--color-surface)",
            stroke: "rgb(31 29 26 / 35%)",
            "stroke-width": "1.3",
          }),
      now === null
        ? null
        : h.circle.attrs({ cx: String(x(now)), cy: middle, r: "3.6", fill: "var(--color-olive)" }),
    );
};

/** The earlier run of the comparison: its id, its readouts, and the CP of its day. */
interface EarlierRun {
  readonly runId: string;
  readonly readouts: Readouts;
  readonly cpWatts: number | null;
}

/** The day of each run, with the start time when both runs have the same day. */
const runNames = (now: number, before: number): readonly [string, string] =>
  dayMonthText(now) === dayMonthText(before)
    ? [`${dayMonthText(now)} ${timeText(now)}`, `${dayMonthText(before)} ${timeText(before)}`]
    : [dayMonthText(now), dayMonthText(before)];

/** The head of a comparison card: its name with a link to the earlier run. */
const comparisonTitle = <M>(
  h: Html.H<M>,
  name: string,
  earlier: EarlierRun,
  before: string,
  suffix: string,
) =>
  h.h2
    .class("rr-card-title")
    .children(
      `${name} vs `,
      h.a
        .attr("href", AppRoute.RunReview.href({ params: { runId: earlier.runId } }))
        .children(before),
      suffix,
    );

/**
 * The reps of this run against the earlier run of the same plan: a row per
 * rep with its power in both runs, the change and the bar.
 */
const comparison = <M>(h: Html.H<M>, now: Readouts, earlier: EarlierRun, powerUnit: PowerUnit) => {
  const domain = repDomain(now, earlier.readouts, powerUnit);
  const [today, before] = runNames(now.startedAt, earlier.readouts.startedAt);
  return h.section
    .class("rr-card", "rr-rv-compare")
    .attr("aria-label", `Reps against ${before}`)
    .children(
      h.div
        .class("rr-rv-compare-head")
        .children(
          comparisonTitle(h, "Reps", earlier, before, ", same plan"),
          h.span.class("rr-rv-compare-unit").children(`Power ${powerUnit}`),
        ),
      h.table
        .class("rr-rv-compare-rows")
        .attr("aria-label", `Rep power in ${powerUnit}`)
        .children(
          h.thead(
            h.tr(
              h.th
                .attr("scope", "col")
                .children(h.span.class("rr-visually-hidden").children("Rep")),
              h.th.attrs({ scope: "col", "data-run": "now" }).children(today),
              h.th.attrs({ scope: "col", "data-run": "before" }).children(before),
              h.th.attr("scope", "col").children("Change"),
              h.td.attr("aria-hidden", "true"),
            ),
          ),
          h.tbody(
            Arr.map(now.reps, (rep, index) => {
              const old = earlier.readouts.reps[index]?.powerW ?? null;
              const delta = shownChange(rep.powerW, old);
              return h.tr
                .key(String(index))
                .children(
                  h.th.attr("scope", "row").children(rep.name),
                  h.td.children(numberText(rep.powerW)),
                  h.td.children(numberText(old)),
                  h.td
                    .attr("data-tone", changeTone(delta, true))
                    .children(delta === null ? "-" : signedWhole(delta)),
                  h.td.children(
                    domain === null ? null : repBar(h, domain, rep.target, rep.powerW, old),
                  ),
                );
            }),
          ),
        ),
    );
};

/**
 * The averages of a run without work steps against the earlier run of the
 * same family: a row per metric with its value in both runs and the change.
 * `null` when no metric has a value in both runs.
 */
const averages = <M>(h: Html.H<M>, now: Readouts, earlier: EarlierRun, powerUnit: PowerUnit) => {
  const old = earlier.readouts;
  const [today, before] = runNames(now.startedAt, old.startedAt);
  const metrics = Arr.filter(
    [
      {
        key: "power",
        name: `Power ${powerUnit}`,
        now: now.averagePowerW,
        before: old.averagePowerW,
        higherIsBetter: true,
      },
      {
        key: "heartRate",
        name: "Heart rate bpm",
        now: now.averageHeartRateBpm,
        before: old.averageHeartRateBpm,
        higherIsBetter: false,
      },
    ],
    (metric) => metric.now !== null && metric.before !== null,
  );
  return metrics.length === 0
    ? null
    : h.section
        .class("rr-card", "rr-rv-compare")
        .attr("aria-label", `Averages against ${before}`)
        .children(
          comparisonTitle(h, "Averages", earlier, before, ""),
          compareTable(h, {
            label: "Averages",
            columns: ["Metric", today, before, "Change"],
            rows: Arr.map(metrics, (metric) => {
              const delta = shownChange(metric.now, metric.before);
              return {
                key: metric.key,
                name: metric.name,
                cells: [
                  valueText(metric.now),
                  valueText(metric.before),
                  delta === null ? "-" : signedWhole(delta),
                ],
                tone: changeTone(delta, metric.higherIsBetter),
              };
            }),
            strong: [0],
          }),
        );
};

/** What the row compares: nothing, the averages of two runs, or the reps of two runs. */
const comparisonOf = (
  now: Readouts,
  earlier: EarlierRun | null,
): typeof averages | typeof comparison | null =>
  earlier === null
    ? null
    : now.reps.length === 0
      ? averages
      : samePlan(now, earlier.readouts)
        ? comparison
        : null;

/**
 * The readouts row: the gauge for a workout with one shared target, the
 * grid of six readouts, and the comparison with the earlier run: the reps
 * of the same plan, or the averages of a run without work steps. The
 * readouts hold watts, and each run shows them with the CP of its day.
 */
export const readoutsRow = <M>(
  h: Html.H<M>,
  stored: Readouts,
  storedEarlier: EarlierRun | null,
  unit: DistanceUnit,
  display: PowerDisplay,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> => {
  const powerUnit = display.unit;
  const now = inDisplay(stored, display);
  const earlier =
    storedEarlier === null
      ? null
      : {
          ...storedEarlier,
          readouts: inDisplay(storedEarlier.readouts, {
            unit: powerUnit,
            cpWatts: storedEarlier.cpWatts,
          }),
        };
  const cells =
    now.reps.length > 0
      ? workoutCells(now, earlier?.readouts ?? null, unit, powerUnit)
      : runCells(now, unit, powerUnit);
  // Two runs have the same plan when their targets agree in watts.
  const compareOf = comparisonOf(stored, storedEarlier);
  const compare =
    compareOf === null || earlier === null ? null : compareOf(h, now, earlier, powerUnit);
  return h.div
    .class("rr-rv-readouts")
    .attr(
      "data-layout",
      `${now.target !== null && now.workPowerW !== null ? "gauge" : "plain"}-${compare === null ? "single" : "compare"}`,
    )
    .children(
      now.target === null || now.workPowerW === null
        ? null
        : gauge(h, now, now.target, now.workPowerW, powerUnit),
      h.div.class("rr-card", "rr-rv-grid").children(Arr.map(cells, (cell) => cellView(h, cell))),
      compare,
    );
};

/**
 * The readouts row with the earlier run of the same family: the component
 * reads the detail of that run, and shows the row without the changes and
 * the comparison until the detail is there or when the read fails.
 */
export const ReviewReadouts = Html.component({
  name: "ReviewReadouts",
  model: Schema.Null,
  message: Schema.Never,
  props: Schema.Struct({
    userId: Schema.String,
    earlierRunId: Schema.String,
    readouts: Readouts,
    display: PowerDisplayProps,
  }),
  queries: {
    earlier: {
      query: GetRun,
      args: ({ props }) => ({ userId: props.userId, runId: props.earlierRunId }),
    },
    settings: { query: GetSettings, args: ({ props }) => ({ userId: props.userId }) },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const earlier = shownValue(h.queries.earlier);
      const banner = oldBanner(h, [h.queries.earlier]);
      const row = readoutsRow(
        h,
        h.props.readouts,
        earlier === null
          ? null
          : {
              runId: h.props.earlierRunId,
              readouts: runReadouts(earlier),
              cpWatts: earlier.run.cpWatts ?? null,
            },
        unitOf(h.queries.settings),
        h.props.display,
      );
      return banner === null ? row : h.div.class("rr-stack").children(banner, row);
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetRun.layer, GetSettings.layer)));

/**
 * The readouts row of a run review, as the Paper review draws it: the gauge
 * of the work power against the target, the grid of six readouts, and a place
 * for the comparison with earlier runs. The numbers come from the run detail.
 */
import type { RunDetailDocument, RunStepResult } from "@leveret/contract/Runs";
import { icon, type IconName } from "@leveret/ui/components/icons";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, finite, isRep, numberText, runPace } from "../../format.ts";
import {
  distanceNumber,
  paceNumber,
  type PowerDisplay,
  powerIn,
  withPowerUnit,
} from "../../units.ts";
import { type ChangeTone, changeTone, dayMonthText, shownChange } from "./change.ts";
import type { Session } from "./sessions.ts";
import {
  countedSteps,
  type PowerRange,
  sharedRange,
  stepAt,
  stepShares,
  weightedMean,
} from "./steps.ts";

/**
 * The share of the work time under, in and over the target, in percent. The
 * under and over shares are `null` when the power samples do not split the
 * time off target.
 */
interface Shares {
  readonly under: number | null;
  readonly in: number;
  readonly over: number | null;
}

/** One work step: its name and its mean power. */
interface Rep {
  readonly name: string;
  readonly powerW: number | null;
}

/** The numbers of the readouts row of one run. */
interface Readouts {
  readonly distanceM: number | null;
  readonly paceSecPerKm: number | null;
  readonly durationSec: number;
  readonly averagePowerW: number | null;
  readonly averageHeartRateBpm: number | null;
  readonly workPowerW: number | null;
  readonly workHeartRateBpm: number | null;
  readonly inTargetPct: number | null;
  readonly normalisedPowerW: number | null;
  readonly peakHeartRateBpm: number | null;
  readonly peakStep: string | null;
  readonly target: PowerRange | null;
  readonly shares: Shares | null;
  readonly reps: ReadonlyArray<Rep>;
}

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
  const work = Arr.filter(steps, isRep);
  const target = sharedRange(work);
  const peak = peakHeartRate(detail, steps);
  const split = stepShares(detail, countedSteps(steps));
  const shares = split.in === null ? null : { ...split, in: split.in };
  return {
    distanceM: finite(run.distanceM),
    paceSecPerKm: runPace(run),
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
    })),
  };
};

/** The readouts with their powers and targets as the display counts them. */
const inDisplay = (readouts: Readouts, display: PowerDisplay): Readouts => {
  if (display.unit === "W") {
    return readouts;
  }
  const rangeIn = (range: PowerRange | null): PowerRange | null => {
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
    })),
  };
};

/** A whole change as text with a sign, such as `+4 W` or `±0 bpm`. */
const changeText = (change: number, unit: string): string => {
  const sign = change > 0 ? "+" : change < 0 ? "\u2212" : "\u00B1";
  return `${sign}${Math.abs(change)} ${unit}`;
};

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
  before: Session | null,
  unit: DistanceUnit,
  powerUnit: PowerUnit,
): ReadonlyArray<Cell> => {
  const day = before === null ? "" : dayMonthText(before.startedAt);
  const vs = (
    value: number | null,
    pick: (session: Session) => number | null,
    unit: string,
    higherIsBetter: boolean,
  ): Detail => (before === null ? null : change(value, pick(before), unit, higherIsBetter, day));
  return [
    {
      key: "inTarget",
      icon: "target",
      label: "In target",
      value: valueText(now.inTargetPct),
      unit: "%",
      detail: vs(now.inTargetPct, (r) => r.inTargetPct, "pts", true),
    },
    {
      key: "workPower",
      icon: "power",
      label: "Work power",
      value: valueText(now.workPowerW),
      unit: powerUnit,
      detail: vs(now.workPowerW, (r) => r.power, powerUnit === "W" ? "W" : "pts", true),
    },
    {
      key: "workHeartRate",
      icon: "heartRate",
      label: "Work heart rate",
      value: valueText(now.workHeartRateBpm),
      unit: "bpm",
      detail: vs(now.workHeartRateBpm, (r) => r.heartRateBpm, "bpm", false),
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
  domain: PowerRange,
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
const gaugeArc = (domain: PowerRange, from: number, to: number): string => {
  const a = gaugePoint(domain, from, GAUGE.r);
  const b = gaugePoint(domain, to, GAUGE.r);
  return `M${a.x},${a.y}A${GAUGE.r},${GAUGE.r} 0 0 1 ${b.x},${b.y}`;
};

/** The powers that the gauge spans, around the middle of the target on a grid of 10. */
const gaugeDomain = (target: PowerRange, span: number): PowerRange => {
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
  target: PowerRange,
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

/**
 * The readouts row: the gauge for a workout with one shared target, the grid
 * of six readouts, and the comparison with earlier runs. The readouts hold
 * watts. `before` is the newest equal session, for the changes in the grid.
 */
export const readoutsRow = <M>(
  h: Html.H<M>,
  stored: Readouts,
  before: Session | null,
  unit: DistanceUnit,
  display: PowerDisplay,
  compare: View.Content<M> | null,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> => {
  const powerUnit = display.unit;
  const now = inDisplay(stored, display);
  const cells =
    now.reps.length > 0
      ? workoutCells(now, before, unit, powerUnit)
      : runCells(now, unit, powerUnit);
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

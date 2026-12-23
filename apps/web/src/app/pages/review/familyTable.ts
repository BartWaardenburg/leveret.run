/**
 * The comparison of a run with the last run of its family and with the usual
 * values. Each family shows the values that count for it. The rules are in
 * docs/architecture/decisions/0010-models.md.
 */
import type {
  ComparableRun,
  RunComparisonDocument,
  RunDetailDocument,
  RunHalves,
  RunStepResult,
  RunSummary,
  RunWork,
} from "@leveret/contract/Runs";
import type { WorkoutFamily } from "@leveret/contract/Workout";
import { usualValue } from "@leveret/models/Comparison";
import { computeRunHalves } from "@leveret/models/efficiency";
import { computeEfficiency } from "@leveret/models/Load";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { runClock } from "../../days.ts";
import {
  averagePace,
  clockText,
  finite,
  isRep,
  numberText,
  runPace,
  signedClock,
} from "../../format.ts";
import { AppRoute } from "../../routes.ts";
import { FAMILY_NAMES } from "../../runStats.ts";
import { distanceNumber, paceIn, powerIn } from "../../units.ts";
import { type ChangeTone, changeTone, runNames } from "./change.ts";
import { weightedMean } from "./steps.ts";
import {
  humidityPct,
  TEMP_UNITS,
  type TempUnit,
  tempIn,
  weatherCredit,
  WIND_UNITS,
  windIn,
} from "./weather.ts";

/** What a comparison is about: a family, or a race of each family. */
type ComparisonKind = WorkoutFamily | "race";

/** The kind of a run, or `null` for a run without a family. */
export const comparisonKind = (run: RunSummary): ComparisonKind | null =>
  run.isRace === true ? "race" : (run.family ?? null);

/** The kinds that compare the work steps. A warm-up and a cool-down do not count for them. */
const WORK_KINDS: ReadonlyArray<ComparisonKind> = ["reps", "steady_hard", "test"];

/** The kinds in which more power, a faster pace and a lower heart rate are better. */
const HARD_KINDS: ReadonlyArray<ComparisonKind> = ["reps", "steady_hard", "test", "race"];

/** The values of one run that a comparison can show, or `null` for each missing one. */
interface FamilyValues {
  readonly powerW: number | null;
  readonly cpShare: number | null;
  readonly heartRateBpm: number | null;
  readonly efficiency: number | null;
  readonly decouplingPct: number | null;
  readonly firstHalf: number | null;
  readonly secondHalf: number | null;
  readonly paceSecPerKm: number | null;
  readonly durationSec: number | null;
  readonly distanceM: number | null;
  readonly best3MinW: number | null;
  readonly best12MinW: number | null;
  readonly cpWatts: number | null;
  readonly tempC: number | null;
  readonly humidityPct: number | null;
  readonly windKph: number | null;
}

const bestPower = (run: RunSummary, seconds: number): number | null =>
  Option.match(
    Arr.findFirst(run.bestPowers, ({ durationSec }) => durationSec === seconds),
    { onNone: () => null, onSome: ({ watts }) => finite(watts) },
  );

/** The power, the heart rate, the pace and the efficiency of the work steps or of the whole run. */
const effortOf = (run: RunSummary, basis: "work" | "run", work: RunWork | undefined) => {
  if (basis === "run") {
    return {
      powerW: finite(run.averagePowerW),
      heartRateBpm: finite(run.averageHeartRateBpm),
      paceSecPerKm: runPace(run),
      efficiency: finite(run.efficiencyWPerBpm),
    };
  }
  const powerW = work?.averagePowerW ?? null;
  const heartRateBpm = work?.averageHeartRateBpm ?? null;
  return {
    powerW,
    heartRateBpm,
    paceSecPerKm: work === undefined ? null : averagePace(work.distanceM, work.durationSec, null),
    efficiency:
      powerW === null || heartRateBpm === null ? null : computeEfficiency(powerW, heartRateBpm),
  };
};

/** The weather of a run as numbers. */
const weatherValues = ({
  weather,
}: RunSummary): Pick<FamilyValues, "tempC" | "humidityPct" | "windKph"> => ({
  tempC: finite(weather?.tempC),
  humidityPct: humidityPct(weather?.humidity),
  windKph: finite(weather?.windKph),
});

const familyValues = (
  run: RunSummary,
  basis: "work" | "run",
  work: RunWork | undefined,
  halves: RunHalves | null,
): FamilyValues => {
  const effort = effortOf(run, basis, work);
  const cpWatts = finite(run.cpWatts);
  return {
    ...effort,
    cpShare: powerIn(effort.powerW, { unit: "% CP", cpWatts }),
    // The stored decoupling is that of the whole run.
    decouplingPct: halves?.decouplingPct ?? (basis === "run" ? finite(run.decouplingPct) : null),
    firstHalf: halves?.firstHalfWPerBpm ?? null,
    secondHalf: halves?.secondHalfWPerBpm ?? null,
    durationSec: finite(run.durationSec),
    distanceM: finite(run.distanceM),
    best3MinW: bestPower(run, 180),
    best12MinW: bestPower(run, 720),
    cpWatts,
    ...weatherValues(run),
  };
};

/** The work steps of the run on the page together. */
const workOf = (work: ReadonlyArray<RunStepResult>): RunWork => {
  const measured = Arr.filter(work, (step) => step.actualDistanceM > 0);
  const sum = (pick: (step: RunStepResult) => number): number =>
    Arr.reduce(measured, 0, (total, step) => total + pick(step));
  return {
    durationSec: sum((step) => step.actualDurationSec),
    distanceM: sum((step) => step.actualDistanceM),
    averagePowerW: weightedMean(work, (step) => step.averagePowerW),
    averageHeartRateBpm: weightedMean(work, (step) => step.averageHeartRateBpm),
  };
};

/** The halves of the run on the page, for a kind that compares them. */
const shownHalves = (
  detail: RunDetailDocument,
  kind: ComparisonKind,
  work: ReadonlyArray<RunStepResult>,
): RunHalves | null =>
  kind === "long"
    ? computeRunHalves(detail.columns, null)
    : kind === "steady_hard"
      ? computeRunHalves(
          detail.columns,
          work.length === 0
            ? null
            : Arr.map(work, ({ endedAtSec, startedAtSec }) => ({
                startSec: startedAtSec,
                endSec: endedAtSec,
              })),
        )
      : null;

/** How the values of a row print, and which direction is better. */
interface RowSpec {
  readonly key: string;
  readonly name: string;
  readonly pick: (values: FamilyValues) => number | null;
  /** The decimals of a number, or a clock text. */
  readonly print: 0 | 1 | 2 | "clock" | "distance";
  readonly better: "higher" | "lower" | null;
}

/** The units of the rows. */
interface FamilyUnits {
  readonly distance: DistanceUnit;
  readonly temp: TempUnit;
}

type RowKey = keyof typeof ROWS;

const ROWS = {
  time: () => ({ name: "Time", pick: (v) => v.durationSec, print: "clock", better: null }),
  raceTime: () => ({ name: "Time", pick: (v) => v.durationSec, print: "clock", better: "lower" }),
  distance: ({ distance }) => ({
    name: `Distance ${distance}`,
    pick: (v) => v.distanceM,
    print: "distance",
    better: null,
  }),
  best3: () => ({ name: "3 min W", pick: (v) => v.best3MinW, print: 0, better: "higher" }),
  best12: () => ({ name: "12 min W", pick: (v) => v.best12MinW, print: 0, better: "higher" }),
  cp: () => ({ name: "CP W", pick: (v) => v.cpWatts, print: 0, better: "higher" }),
  power: () => ({ name: "Power W", pick: (v) => v.powerW, print: 0, better: "higher" }),
  cpShare: () => ({ name: "Power % CP", pick: (v) => v.cpShare, print: 0, better: "higher" }),
  heartRate: () => ({
    name: "Heart rate bpm",
    pick: (v) => v.heartRateBpm,
    print: 0,
    better: "lower",
  }),
  efficiency: () => ({
    name: "Efficiency W/bpm",
    pick: (v) => v.efficiency,
    print: 2,
    better: "higher",
  }),
  firstHalf: () => ({
    name: "1st half W/bpm",
    pick: (v) => v.firstHalf,
    print: 2,
    better: "higher",
  }),
  secondHalf: () => ({
    name: "2nd half W/bpm",
    pick: (v) => v.secondHalf,
    print: 2,
    better: "higher",
  }),
  decoupling: () => ({
    name: "Decoupling %",
    pick: (v) => v.decouplingPct,
    print: 1,
    better: "lower",
  }),
  pace: ({ distance }) => ({
    name: `Pace /${distance}`,
    pick: (v) => paceIn(v.paceSecPerKm, distance),
    print: "clock",
    better: "lower",
  }),
  temperature: ({ temp }) => ({
    name: `Temperature ${TEMP_UNITS[temp]}`,
    pick: (v) => tempIn(v.tempC, temp),
    print: 0,
    better: null,
  }),
  humidity: () => ({ name: "Humidity %", pick: (v) => v.humidityPct, print: 0, better: null }),
  wind: ({ distance }) => ({
    name: `Wind ${WIND_UNITS[distance]}`,
    pick: (v) => windIn(v.windKph, distance),
    print: 0,
    better: null,
  }),
} as const satisfies Record<string, (units: FamilyUnits) => Omit<RowSpec, "key">>;

/** The rows whose better direction counts only in a hard kind. */
const EFFORT_ROWS: ReadonlyArray<RowKey> = ["power", "cpShare", "heartRate", "pace"];

const WEATHER_ROWS: ReadonlyArray<RowKey> = ["temperature", "humidity", "wind"];

/** The values that count for each kind, in the order of the table. */
const KIND_ROWS: Readonly<Record<ComparisonKind, ReadonlyArray<RowKey>>> = {
  easy: ["power", "cpShare", "heartRate", "efficiency", "decoupling", "pace", "time"],
  long: [
    "power",
    "cpShare",
    "heartRate",
    "firstHalf",
    "secondHalf",
    "decoupling",
    "pace",
    "distance",
    "time",
  ],
  steady_hard: ["power", "cpShare", "heartRate", "efficiency", "decoupling", "pace"],
  reps: ["power", "cpShare", "heartRate", "efficiency", "pace"],
  test: ["best3", "best12", "cp", "heartRate"],
  race: ["raceTime", "pace", "power", "cpShare", "heartRate", "efficiency", "decoupling"],
};

const printed = (value: number | null, spec: RowSpec, { distance }: FamilyUnits): string => {
  switch (spec.print) {
    case "clock":
      return clockText(value === null ? null : Math.round(value));
    case "distance":
      return distanceNumber(value, distance);
    default:
      return numberText(value, spec.print);
  }
};

/** One row of the comparison: the texts of the run, the last run and the usual value, and the change. */
interface FamilyRow {
  readonly key: string;
  readonly name: string;
  readonly now: string;
  readonly last: string;
  readonly usual: string;
  /** The number of runs behind the usual value. */
  readonly usualCount: number;
  readonly change: string;
  readonly tone: ChangeTone | undefined;
}

/** A change of the shown values, so the numbers of a row add up. */
const changeOf = (
  now: number | null,
  last: number | null,
  spec: RowSpec,
  units: FamilyUnits,
): { readonly text: string; readonly value: number | null } => {
  if (now === null || last === null) {
    return { text: "-", value: null };
  }
  if (spec.print === "clock") {
    const value = Math.round(now) - Math.round(last);
    return { text: signedClock(value), value };
  }
  const decimals = spec.print === "distance" ? 2 : spec.print;
  const value = Number(
    (Number(printed(now, spec, units)) - Number(printed(last, spec, units))).toFixed(decimals),
  );
  const size = Math.abs(value).toFixed(decimals);
  return { text: value === 0 ? size : `${value > 0 ? "+" : "\u2212"}${size}`, value };
};

/** The comparison of a run with the runs of its kind. */
export interface FamilyComparison {
  readonly kind: ComparisonKind;
  readonly last: RunSummary | null;
  readonly usualRuns: number;
  readonly rows: ReadonlyArray<FamilyRow>;
  readonly hasWeather: boolean;
}

/** What the comparison of a run reads. */
interface FamilyInput {
  readonly detail: RunDetailDocument;
  /** The steps of the run on the shown timeline, in watts. */
  readonly steps: ReadonlyArray<RunStepResult>;
  readonly runs: ReadonlyArray<RunSummary>;
  readonly comparison: RunComparisonDocument;
  readonly units: FamilyUnits;
}

/** The values of a run for its kind, or `null` for a run without a family. */
export const familyComparison = ({
  comparison,
  detail,
  runs,
  steps,
  units,
}: FamilyInput): FamilyComparison | null => {
  const kind = comparisonKind(detail.run);
  if (kind === null) {
    return null;
  }
  const work = Arr.filter(steps, isRep);
  const hasWork = work.length > 0 || comparison.last?.work !== undefined;
  const basis = Arr.contains(WORK_KINDS, kind) && hasWork ? "work" : "run";
  const readRun = (other: ComparableRun) =>
    Arr.map(
      Arr.filter(runs, ({ id }) => id === other.runId),
      (run) => ({
        run,
        values: familyValues(
          run,
          basis,
          other.work,
          basis === "work" && other.work === undefined ? null : (other.halves ?? null),
        ),
      }),
    );
  const now = familyValues(
    detail.run,
    basis,
    work.length > 0 ? workOf(work) : undefined,
    basis === "work" && work.length === 0 ? null : shownHalves(detail, kind, work),
  );
  const last = comparison.last === undefined ? undefined : readRun(comparison.last)[0];
  const usual = Arr.map(Arr.flatMap(comparison.usual, readRun), ({ values }) => values);
  const hasWeather = now.tempC !== null || (last?.values.tempC ?? null) !== null;
  const isHard = Arr.contains(HARD_KINDS, kind);

  const rowOf = (key: RowKey): ReadonlyArray<FamilyRow> => {
    const spec: RowSpec = { key, ...ROWS[key](units) };
    const nowValue = spec.pick(now);
    const lastValue = last === undefined ? null : spec.pick(last.values);
    const usualOf = usualValue(Arr.map(usual, spec.pick));
    if (nowValue === null && lastValue === null) {
      return [];
    }
    const change = changeOf(nowValue, lastValue, spec, units);
    const hasDirection = spec.better !== null && (isHard || !Arr.contains(EFFORT_ROWS, key));
    return [
      {
        key,
        name: spec.name,
        now: printed(nowValue, spec, units),
        last: printed(lastValue, spec, units),
        usual: printed(usualOf.value, spec, units),
        usualCount: usualOf.count,
        change: change.text,
        tone: hasDirection ? changeTone(change.value, spec.better === "higher") : undefined,
      },
    ];
  };
  return {
    kind,
    last: last?.run ?? null,
    usualRuns: usual.length,
    rows: Arr.flatMap([...KIND_ROWS[kind], ...(hasWeather ? WEATHER_ROWS : [])], rowOf),
    hasWeather,
  };
};

const kindName = (kind: ComparisonKind): string => (kind === "race" ? "Race" : FAMILY_NAMES[kind]);

/** The card of a comparison. Without a comparable run it shows the values of the run alone. */
export const familyCard = <M>(
  h: Html.H<M>,
  run: RunSummary,
  { hasWeather, kind, last, rows, usualRuns }: FamilyComparison,
): View.Content<M> => {
  const name = kindName(kind);
  const [today, before] = runNames(runClock(run), last === null ? Number.NaN : runClock(last));
  return h.section
    .class("rr-card", "rr-rv-compare", "rr-rv-family")
    .attr("aria-label", last === null ? name : `${name} against ${before}`)
    .children(
      h.h2
        .class("rr-card-title")
        .children(
          name,
          last === null
            ? null
            : [
                " vs ",
                h.a
                  .attr("href", AppRoute.RunReview.href({ params: { runId: last.id } }))
                  .children(before),
              ],
        ),
      compareTable(h, {
        label: `${name} comparison`,
        columns:
          last === null
            ? ["Measure", today]
            : ["Measure", today, before, `Usual of ${usualRuns}`, "Change"],
        strong: [0],
        rows: Arr.map(rows, (row) => ({
          key: row.key,
          name: row.name,
          note:
            last === null || row.usualCount === usualRuns || row.usual === "-"
              ? undefined
              : `usual of ${row.usualCount}`,
          cells: last === null ? [row.now] : [row.now, row.last, row.usual, row.change],
          tone: row.tone,
        })),
      }),
      hasWeather ? h.p.class("rr-rv-foot").children(weatherCredit(h)) : null,
    );
};

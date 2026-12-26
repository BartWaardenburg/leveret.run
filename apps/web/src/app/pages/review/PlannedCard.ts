/** The plan of a recorded run in its review: the line under the title and the table of the plan and the run. */
import type { RunStepResult, RunSummary } from "@leveret/contract/Runs";
import type { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import type { SavedWorkout } from "@leveret/contract/Workouts";
import { colorValue, stepKindColors, stepKindTextColors } from "@leveret/tokens/tokens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { clockText, finite, isRep, numberText, MISSING } from "../../format.ts";
import { isEstimatedLoad } from "../../runStats.ts";
import { distanceIn } from "../../units.ts";
import { cardHeading, familyBadge, type ValueText } from "../../view.ts";
import { plannedName } from "../../plannedName.ts";
import { hasResult, leftPlan, type PlannedStep, repCount } from "./planSteps.ts";

/** The planned workout and the planned route, for the head of the review. */
export const plannedLine = <M>(
  h: Html.H<M>,
  { workout, route }: PlannedForRun,
  saved: ReadonlyArray<SavedWorkout>,
  unit: DistanceUnit,
): View.Content<M> =>
  h.p
    .class("rr-rv-planned")
    .children(
      h.span.class("rr-rv-micro").children("Planned"),
      familyBadge(h, workout.family),
      h.b(plannedName(workout, saved, unit)),
      route === undefined ? null : h.span(route.name),
    );

/** One measure of the plan and of the run in the shown unit, and how it prints. */
interface Measure {
  readonly name: string;
  readonly planned: number | null;
  readonly done: number | null;
  readonly text: (value: number) => string;
  /** The decimals that the text shows. The change is the difference of the shown values. */
  readonly decimals: number;
  /** `true` when the value of the run is an estimate. */
  readonly estimated?: boolean;
}

/** The cells of a measure: the plan, the run and the change. A missing value shows as a dash. */
const measureCells = ({
  planned,
  done,
  text,
  decimals,
  estimated = false,
}: Measure): ReadonlyArray<string | ValueText> => {
  const before = planned === null ? MISSING : text(planned);
  if (done === null) {
    return [before, MISSING, MISSING];
  }
  const after = { text: text(done), estimated };
  if (planned === null) {
    return [before, after, MISSING];
  }
  const difference = Number(done.toFixed(decimals)) - Number(planned.toFixed(decimals));
  const size = text(Math.abs(difference));
  const isSame = size === text(0);
  const change = isSame ? size : `${difference < 0 ? "\u2212" : "+"}${size}`;
  return [before, after, { text: change, estimated }];
};

/** One block of a strip: a step kind, its time, and the number of a rep. */
interface Block {
  readonly key: string;
  readonly kind: RunStepResult["kind"];
  readonly seconds: number;
  readonly rep: number | null;
}

/** The seconds per metre of the done distance reps, or `null` without one. */
const repPace = (plan: ReadonlyArray<PlannedStep>): number | null => {
  const reps = Arr.filter(
    plan,
    ({ state, step }) => state === "done" && isRep(step) && step.actualDistanceM > 0,
  );
  const metres = Arr.reduce(reps, 0, (sum, { step }) => sum + step.actualDistanceM);
  return metres === 0
    ? null
    : Arr.reduce(reps, 0, (sum, { step }) => sum + step.actualDurationSec) / metres;
};

/**
 * The time that a planned step gets in the strip. A step without a planned
 * time has the time that the runner took for it. A distance that is not done
 * has the pace of the done reps.
 */
const plannedSeconds = (item: PlannedStep, pace: number | null): number => {
  const { drawnSeconds, planned, state, step } = item;
  if (planned.durationSec !== null) {
    return planned.durationSec;
  }
  if (state === "done") {
    return step.actualDurationSec;
  }
  return planned.distanceM !== null && pace !== null ? planned.distanceM * pace : drawnSeconds;
};

/** The planned blocks and the done blocks of a run. A rep has its number of the plan in both. */
const stripBlocks = (
  plan: ReadonlyArray<PlannedStep>,
): { readonly planned: ReadonlyArray<Block>; readonly done: ReadonlyArray<Block> } => {
  const pace = repPace(plan);
  const numbered = Arr.map(plan, (item, index) => ({
    item,
    block: {
      key: String(item.step.stepIndex),
      kind: item.step.kind,
      rep: isRep(item.step)
        ? Arr.filter(Arr.take(plan, index + 1), ({ step }) => isRep(step)).length
        : null,
    },
  }));
  return {
    planned: Arr.map(numbered, ({ block, item }) => ({
      ...block,
      seconds: plannedSeconds(item, pace),
    })),
    done: Arr.map(
      Arr.filter(numbered, ({ item }) => hasResult(item)),
      ({ block, item }) => ({ ...block, seconds: item.step.endedAtSec - item.step.startedAtSec }),
    ),
  };
};

const totalSeconds = (blocks: ReadonlyArray<Block>): number =>
  Arr.reduce(blocks, 0, (sum, { seconds }) => sum + seconds);

/** One strip: its name, its blocks on the shared time scale, and its time. */
const strip = <M>(h: Html.H<M>, name: string, blocks: ReadonlyArray<Block>, scale: number) =>
  h.div
    .class("rr-rv-strip")
    .attr("data-strip", name)
    .children(
      h.span.class("rr-rv-micro").children(name),
      h.div
        .class("rr-rv-strip-blocks")
        .attr("aria-hidden", "true")
        .children(
          Arr.map(blocks, ({ key, kind, rep, seconds }) =>
            h.span
              .key(key)
              .attr("data-kind", kind)
              .style({
                width: `${(seconds / scale) * 100}%`,
                background: colorValue(stepKindColors[kind]),
                color: colorValue(stepKindTextColors[kind]),
              })
              .children(rep === null ? null : h.b(String(rep))),
          ),
        ),
      h.span.class("rr-rv-strip-time").children(clockText(totalSeconds(blocks))),
    );

/**
 * The plan above the run on one time scale, for a run that left its plan. The
 * steps table has the same facts as text.
 */
const strips = <M>(h: Html.H<M>, plan: ReadonlyArray<PlannedStep>): View.Content<M> | null => {
  const { done, planned } = stripBlocks(plan);
  const scale = Math.max(totalSeconds(planned), totalSeconds(done));
  return scale > 0
    ? h.div
        .class("rr-rv-strips")
        .children(strip(h, "Planned", planned, scale), strip(h, "Done", done, scale))
    : null;
};

/**
 * The table of the plan and the run: the distance, the time, the load, and the
 * reps of a run that left its plan, below the strips of the plan and the run.
 */
export const plannedCard = <M>(
  h: Html.H<M>,
  { totals }: PlannedForRun,
  plan: ReadonlyArray<PlannedStep>,
  run: RunSummary,
  unit: DistanceUnit,
): View.Content<M> => {
  const hasLeft = leftPlan(plan);
  const reps = repCount(plan);
  const measures: ReadonlyArray<Measure> = [
    ...(hasLeft && reps.planned > 0
      ? [{ name: "Reps", planned: reps.planned, done: reps.done, text: String, decimals: 0 }]
      : []),
    {
      name: `Distance ${unit}`,
      planned: finite(distanceIn(totals.distanceM, unit)),
      done: finite(distanceIn(run.distanceM, unit)),
      text: (distance) => numberText(distance, 2),
      decimals: 2,
    },
    {
      name: "Time",
      planned: finite(totals.seconds),
      done: finite(run.durationSec),
      text: clockText,
      decimals: 0,
    },
    {
      name: "Load",
      planned: finite(totals.load),
      done: finite(run.load),
      text: (load) => numberText(load),
      decimals: 0,
      estimated: isEstimatedLoad(run),
    },
  ];
  return h.section
    .class("rr-card", "rr-rv-plan")
    .attr("aria-label", "Planned and done")
    .children(
      h.div.class("rr-rv-card-head").children(cardHeading(h, "Planned and done")),
      hasLeft ? strips(h, plan) : null,
      compareTable(h, {
        label: "Planned and done table",
        columns: ["Measure", "Planned", "Done", "Change"],
        strong: [1],
        rows: Arr.map(measures, (measure) => ({
          key: measure.name,
          name: measure.name,
          cells: measureCells(measure),
        })),
      }),
    );
};

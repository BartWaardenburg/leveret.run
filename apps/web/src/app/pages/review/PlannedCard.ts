/** The plan of a recorded run in its review: the line under the title and the table of the plan and the run. */
import type { RunSummary } from "@leveret/contract/Runs";
import type { PlannedForRun } from "@leveret/contract/ScheduledRuns";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { clockText, finite, numberText } from "../../format.ts";
import { isEstimatedLoad } from "../../runStats.ts";
import { distanceNumber } from "../../units.ts";
import { cardHeading, familyBadge, type ValueText } from "../../view.ts";

/** The planned workout and the planned route, for the head of the review. */
export const plannedLine = <M>(h: Html.H<M>, { workout, route }: PlannedForRun): View.Content<M> =>
  h.p
    .class("rr-rv-planned")
    .children(
      h.span.class("rr-rv-micro").children("Planned"),
      familyBadge(h, workout.family),
      h.b(workout.name),
      route === undefined ? null : h.span(route.name),
    );

/** One measure of the plan and of the run, and how it prints. */
interface Measure {
  readonly name: string;
  readonly planned: number | null;
  readonly done: number | null;
  readonly text: (value: number) => string;
  /** `true` when the value of the run is an estimate. */
  readonly estimated?: boolean;
}

/** The cells of a measure: the plan, the run and the change. A missing value gives an empty cell. */
const measureCells = ({
  planned,
  done,
  text,
  estimated = false,
}: Measure): ReadonlyArray<string | ValueText> => {
  const before = planned === null ? "" : text(planned);
  if (done === null) {
    return [before, "", ""];
  }
  const after = { text: text(done), estimated };
  if (planned === null) {
    return [before, after, ""];
  }
  const size = text(Math.abs(done - planned));
  const isSame = size === text(0);
  const change = isSame ? size : `${done < planned ? "\u2212" : "+"}${size}`;
  return [before, after, { text: change, estimated }];
};

/** The table of the plan and the run: the distance, the time and the load. */
export const plannedCard = <M>(
  h: Html.H<M>,
  { totals }: PlannedForRun,
  run: RunSummary,
  unit: DistanceUnit,
): View.Content<M> => {
  const measures: ReadonlyArray<Measure> = [
    {
      name: `Distance ${unit}`,
      planned: finite(totals.distanceM),
      done: finite(run.distanceM),
      text: (metres) => distanceNumber(metres, unit),
    },
    {
      name: "Time",
      planned: finite(totals.seconds),
      done: finite(run.durationSec),
      text: clockText,
    },
    {
      name: "Load",
      planned: finite(totals.load),
      done: finite(run.load),
      text: (load) => numberText(load),
      estimated: isEstimatedLoad(run),
    },
  ];
  return h.section
    .class("rr-card", "rr-rv-plan")
    .attr("aria-label", "Planned and done")
    .children(
      h.div.class("rr-rv-card-head").children(cardHeading(h, "Planned and done")),
      compareTable(h, {
        label: "Planned and done",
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

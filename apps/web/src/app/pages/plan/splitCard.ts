/** The split targets of the goal race: the power, the pace, the time and the gels of each split. */
import type { GoalRace } from "@leveret/contract/Plan";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, numberText, paceSecPerKm } from "../../format.ts";
import {
  goalSeconds,
  RACE_METRES,
  type RaceDistance,
  raceDistanceOf,
  raceSplits,
} from "../../plan.ts";
import { paceNumber, type PowerDisplay, shortDistance } from "../../units.ts";

/** A plan distance in the unit without a trailing `.0`. A plan stores its distances in km. */
const planDistance = (km: number, unit: DistanceUnit): string => shortDistance(km * 1000, unit);

/** Computes the split duration, speed, and target watts for one race split. */
const splitMetrics = (
  metres: number,
  share: number,
  targetSec: number | null,
  weightedMetres: number,
  economy: number | null,
): {
  readonly seconds: number | null;
  readonly speed: number | null;
  readonly watts: number | null;
} => {
  if (targetSec === null || weightedMetres <= 0) {
    return { seconds: null, speed: null, watts: null };
  }
  const seconds = (metres / share / weightedMetres) * targetSec;
  const speed = seconds > 0 ? metres / seconds : null;
  const watts = speed !== null && economy !== null && economy > 0 ? speed / economy : null;
  return { seconds, speed, watts };
};

/** The share of the CP of a power, in percent, or `null`. */
const cpShare = (watts: number | null, cpWatts: number | null): number | null =>
  watts === null || cpWatts === null || cpWatts <= 0 ? null : (watts / cpWatts) * 100;

/**
 * The column heads of the split targets, with the numeric columns aligned to
 * the right. A runner who reads powers in percent of CP has no column in watts.
 */
const splitColumns = (
  unit: DistanceUnit,
  { unit: powerUnit }: PowerDisplay,
): ReadonlyArray<readonly [string, boolean]> => [
  ["Segment", false],
  ["Fuel", false],
  ...(powerUnit === "W" ? [["Target W", true] as const] : []),
  ["% CP", true],
  [`Est. pace /${unit}`, true],
  ["Split", true],
  ["Cumulative", true],
];

/** A share of the CP as `94%`, or `-`. */
const shareText = (share: number | null): string =>
  share === null ? "-" : `${numberText(share)}%`;

/** One row of the split targets, with the texts that the table shows. */
interface SplitRow {
  readonly label: string;
  readonly gels: ReadonlyArray<string>;
  readonly watts: number | null;
  readonly share: number | null;
  readonly speed: number | null;
  readonly seconds: number | null;
  readonly cumulative: number | null;
}

/** The split rows of a race at a goal time, with the gels numbered along the race. */
const splitRows = (
  distance: RaceDistance,
  targetSec: number | null,
  economy: number | null,
  cpWatts: number | null,
  unit: DistanceUnit,
): ReadonlyArray<SplitRow> => {
  const splits = raceSplits(distance);
  const weightedMetres = Arr.reduce(
    splits,
    0,
    (sum, split) => sum + ((split.toKm - split.fromKm) * 1000) / split.share,
  );
  const gels = Arr.flatMap(splits, (split) => split.fuelKm);
  let running: number | null = 0;
  return Arr.map(splits, (split, index) => {
    const metrics = splitMetrics(
      (split.toKm - split.fromKm) * 1000,
      split.share,
      targetSec,
      weightedMetres,
      economy,
    );
    running = running === null || metrics.seconds === null ? null : running + metrics.seconds;
    return {
      label:
        index > 0 && index === splits.length - 1
          ? `${planDistance(split.fromKm, unit)} ${unit} to Finish`
          : `${planDistance(split.fromKm, unit)} to ${planDistance(split.toKm, unit)} ${unit}`,
      gels: Arr.map(
        split.fuelKm,
        (km) => `Gel ${gels.indexOf(km) + 1} at ${planDistance(km, unit)} ${unit}`,
      ),
      watts: metrics.watts,
      share: cpShare(metrics.watts, cpWatts),
      speed: metrics.speed,
      seconds: metrics.seconds,
      cumulative: running,
    };
  });
};

/** One row of the split targets. A split above the CP shows in deep heather. */
const splitRow = <M>(
  h: Html.H<M>,
  row: SplitRow,
  index: number,
  unit: DistanceUnit,
  display: PowerDisplay,
) =>
  h.tr
    .key(String(index))
    .attr("data-over", row.share !== null && row.share > 100 ? "true" : undefined)
    .children(
      h.th.attr("scope", "row").children(row.label),
      h.td.children(Arr.map(row.gels, (gel) => h.span.key(gel).class("rr-plan-gel").children(gel))),
      display.unit === "W"
        ? h.td.class("rr-num", "rr-plan-power").children(numberText(row.watts))
        : null,
      h.td.class("rr-num", "rr-plan-share").children(shareText(row.share)),
      h.td.class("rr-num").children(paceNumber(paceSecPerKm(row.speed), unit)),
      h.td.class("rr-num").children(clockText(row.seconds)),
      h.td.class("rr-num", "rr-plan-power").children(clockText(row.cumulative)),
    );

/** The total row of the split targets: the distance, the gels, the mean power, the pace and the time. */
const splitTotal = <M>(
  h: Html.H<M>,
  distance: RaceDistance,
  rows: ReadonlyArray<SplitRow>,
  targetSec: number | null,
  unit: DistanceUnit,
  display: PowerDisplay,
) => {
  const gels = Arr.reduce(rows, 0, (sum, row) => sum + row.gels.length);
  const work = Arr.reduce(rows, 0, (sum, row) => sum + (row.watts ?? 0) * (row.seconds ?? 0));
  const known = Arr.every(rows, (row) => row.watts !== null && row.seconds !== null);
  const averageWatts = known && targetSec !== null && targetSec > 0 ? work / targetSec : null;
  const km = RACE_METRES[distance] / 1000;
  const gelText = gels === 0 ? "" : `, ${gels} ${gels === 1 ? "gel" : "gels"}`;
  return h.tr(
    h.th.attr("scope", "row").children("Total and average"),
    h.td(`${planDistance(km, unit)} ${unit}${gelText}`),
    display.unit === "W"
      ? h.td.class("rr-num", "rr-plan-power").children(numberText(averageWatts))
      : null,
    h.td
      .class("rr-num", "rr-plan-share")
      .children(shareText(cpShare(averageWatts, display.cpWatts))),
    h.td.class("rr-num").children(paceNumber(targetSec === null ? null : targetSec / km, unit)),
    h.td,
    h.td.class("rr-num", "rr-plan-total").children(clockText(targetSec)),
  );
};

/**
 * The split targets of the race: a row per split with its target power,
 * its share of the CP, the pace, the split time, the time so far and the
 * gels, and a total row. `economy` is the speed of the runner per watt. A
 * race over another length than a race distance has no splits.
 */
export const splitCard = <M>(
  h: Html.H<M>,
  race: GoalRace,
  economy: number | null,
  unit: DistanceUnit,
  display: PowerDisplay,
): View.Content<M> | null => {
  const distance = raceDistanceOf(race.distanceKm * 1000);
  if (distance === null) {
    return null;
  }
  const targetSec = goalSeconds(race);
  const rows = splitRows(distance, targetSec, economy, display.cpWatts, unit);
  return h.section
    .class("rr-card", "rr-plan-splits")
    .attr("aria-label", "Race power plan")
    .children(
      h.div.class("rr-plan-splits-head").children(h.h2("Split targets")),
      h.div
        .class("rr-table-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "Race power plan table" })
        .children(
          h.table
            .class("rr-plan-split-table")
            .attr("aria-label", "Race power plan")
            .children(
              h.thead(
                h.tr(
                  Arr.map(splitColumns(unit, display), ([label, numeric]) =>
                    h.th
                      .key(label)
                      .attr("scope", "col")
                      .class(numeric && "rr-num")
                      .children(label),
                  ),
                ),
              ),
              h.tbody(Arr.map(rows, (row, index) => splitRow(h, row, index, unit, display))),
              h.tfoot(splitTotal(h, distance, rows, targetSec, unit, display)),
            ),
        ),
    );
};

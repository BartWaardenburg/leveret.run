/**
 * The W' along the race: a line for the time of the split targets, and a line
 * for the goal when the runner cannot hold it. The measured elevation of the
 * course and the gels are below and through the lines. The split table and the
 * name of the image have the same facts.
 */
import type { SavedRoute } from "@leveret/contract/Routes";
import { palette } from "@leveret/tokens/tokens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, numberText } from "../../format.ts";
import {
  type PacedRace,
  raceBalanceLine,
  type RaceBalancePoint,
  type RaceModel,
  type RacePlan,
} from "../../racePlan.ts";
import { distanceNumber, UNIT_HEADS } from "../../units.ts";
import { kilojoules, planDistance } from "./splitTable.ts";

/** The drawing box. CSS stretches it to its place, and the lines keep their width. */
const BOX = { width: 1000, height: 200, balanceTop: 8, balanceBottom: 130, floor: 200 };

/** The part of the plot width below which two marks of the distance axis touch. */
const MARK_GAP = 0.09;

/** What the chart draws. */
interface ChartView {
  readonly plan: RacePlan;
  readonly model: RaceModel;
  readonly route: SavedRoute | null;
  readonly unit: DistanceUnit;
}

const pointsOf = (points: ReadonlyArray<readonly [number, number]>): string =>
  Arr.join(
    Arr.map(points, ([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`),
    " ",
  );

/** The length of the race, as the splits have it. */
const lengthOf = ({ splits }: PacedRace): number =>
  Arr.reduce(splits, 0, (sum, { metres }) => sum + metres);

/** The area of the measured elevation under the W' lines, or `null` without one. */
const elevationArea = (route: SavedRoute | null): string | null => {
  const profile = route?.elevation ?? null;
  if (profile === null || profile.source === "synthetic") {
    return null;
  }
  const { distanceM, elevationM } = profile;
  const length = distanceM[distanceM.length - 1] ?? 0;
  const low = Arr.reduce(elevationM, Infinity, (least, value) => Math.min(least, value));
  const high = Arr.reduce(elevationM, -Infinity, (most, value) => Math.max(most, value));
  if (length <= 0 || !Number.isFinite(low)) {
    return null;
  }
  // A flat course has a flat area: 20 m of height is the smallest scale.
  const span = Math.max(20, high - low);
  const top = BOX.balanceBottom + 12;
  const line = Arr.map(
    elevationM,
    (value, index) =>
      [
        ((distanceM[index] ?? 0) / length) * BOX.width,
        BOX.floor - 6 - ((value - low) / span) * (BOX.floor - 6 - top),
      ] as const,
  );
  return pointsOf([[0, BOX.floor], ...line, [BOX.width, BOX.floor]]);
};

/** The W' of one race in words, for the name of the image. */
const raceWords = ({ seconds, emptyAtM, leftJoules }: PacedRace, unit: DistanceUnit): string =>
  emptyAtM === null
    ? `W' at ${clockText(seconds)}: ${kilojoules(leftJoules)} kJ at the finish`
    : `W' at ${clockText(seconds)}: empty at ${distanceNumber(emptyAtM, unit, 1)} ${unit}`;

/** The marks of the distance axis: the end of each split. The finish has priority over a near split end. */
const axisMarks = (race: PacedRace): ReadonlyArray<number> => {
  const ends = Arr.map(race.splits, ({ toKm }) => toKm);
  const finish = ends[ends.length - 1] ?? 0;
  return [0, ...Arr.filter(ends, (km) => km === finish || (finish - km) / finish > MARK_GAP)];
};

/** The chart, or nothing without a W'. */
export const raceChart = <M>(
  h: Html.H<M>,
  { plan, model, route, unit }: ChartView,
): View.Content<M> | null => {
  const { goal, target, verdict } = plan;
  const full = model.wPrimeJoules ?? 0;
  const length = lengthOf(target);
  const targetLine = raceBalanceLine(target, model);
  if (targetLine.length === 0 || full <= 0 || length <= 0) {
    return null;
  }
  const isHeld = verdict === "held";
  const xOf = (metres: number): number => (metres / length) * BOX.width;
  const yOf = (joules: number): number =>
    BOX.balanceBottom - (joules / full) * (BOX.balanceBottom - BOX.balanceTop);
  const lineOf = (line: ReadonlyArray<RaceBalancePoint>): string =>
    pointsOf(Arr.map(line, ({ atM, joules }) => [xOf(atM), yOf(joules)] as const));
  const levels = [full, full / 2, 0];
  const gels = Arr.flatMap(target.splits, ({ fuelKm }) => fuelKm);
  const area = elevationArea(route);
  const elevations = route?.elevation?.elevationM ?? [];
  const races = isHeld ? [target] : [goal, target];
  const key = (mark: View.Content<M>, text: string) => h.span.key(text).children(mark, text);
  return h.figure.class("rr-race-chart").children(
    h.figcaption
      .class("rr-legend")
      .children(
        isHeld
          ? null
          : key(
              h.i
                .class("rr-swatch-line")
                .attr("data-dashed", "true")
                .style({ color: palette.deepHeather }),
              `W' at goal ${clockText(goal.seconds)}`,
            ),
        key(
          h.i.class("rr-swatch-line").style({ color: palette.deepOlive }),
          `W' at ${clockText(target.seconds)}`,
        ),
        area === null
          ? null
          : key(
              h.i.class("rr-swatch").style({ background: palette.line }),
              `Elevation ${numberText(Math.min(...elevations))} to ${numberText(Math.max(...elevations))} m`,
            ),
        gels.length === 0
          ? null
          : key(h.i.class("rr-race-gel").style({ background: palette.ochre }), "Gel"),
      ),
    h.div
      .class("rr-race-plot")
      .attrs({
        role: "img",
        "aria-label": Arr.join(
          Arr.map(races, (race) => raceWords(race, unit)),
          ". ",
        ),
      })
      .children(
        h.span.class("rr-race-unit").children("W' kJ"),
        Arr.map(levels, (joules) =>
          h.span
            .key(`level-${joules}`)
            .class("rr-race-level")
            .style({ top: `${(yOf(joules) / BOX.height) * 100}%` })
            .children(numberText(joules / 1000)),
        ),
        h.svg
          .attrs({
            viewBox: `0 0 ${BOX.width} ${BOX.height}`,
            preserveAspectRatio: "none",
            "aria-hidden": "true",
          })
          .children(
            area === null
              ? null
              : h.polygon.key("elevation").attrs({ points: area, fill: palette.line }),
            ...Arr.map(levels, (joules) =>
              h.line.key(`grid-${joules}`).attrs({
                x1: "0",
                x2: String(BOX.width),
                y1: yOf(joules).toFixed(1),
                y2: yOf(joules).toFixed(1),
                stroke: palette.border,
              }),
            ),
            ...Arr.map(gels, (km) =>
              h.line.key(`gel-${km}`).attrs({
                x1: xOf(km * 1000).toFixed(1),
                x2: xOf(km * 1000).toFixed(1),
                y1: "0",
                y2: String(BOX.floor),
                stroke: palette.ochre,
                "stroke-width": "1.25",
                "stroke-dasharray": "3 3",
              }),
            ),
            h.polyline.key("target").attrs({
              points: lineOf(targetLine),
              fill: "none",
              stroke: palette.deepOlive,
              "stroke-width": "2",
            }),
            isHeld
              ? null
              : h.polyline.key("goal").attrs({
                  points: lineOf(raceBalanceLine(goal, model)),
                  fill: "none",
                  stroke: palette.deepHeather,
                  "stroke-width": "2",
                  "stroke-dasharray": "6 4",
                }),
          ),
        Arr.map(axisMarks(target), (km) =>
          h.span
            .key(`mark-${km}`)
            .class("rr-race-mark")
            .style({ left: `${(xOf(km * 1000) / BOX.width) * 100}%` })
            .children(planDistance(km, unit)),
        ),
        h.span.class("rr-race-axis").children(UNIT_HEADS[unit]),
      ),
  );
};

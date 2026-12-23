/** The split targets of the goal race: the power, the pace, the time, the gels and the W' of each split. */
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText, numberText, paceSecPerKm } from "../../format.ts";
import type { PacedRace, RaceSplitTarget } from "../../racePlan.ts";
import { paceNumber, type PowerDisplay, shortDistance } from "../../units.ts";

/** A plan distance in the unit without a trailing `.0`. A plan stores its distances in km. */
export const planDistance = (km: number, unit: DistanceUnit): string =>
  shortDistance(km * 1000, unit);

/** The share of the CP of a power, in percent, or `null`. */
export const cpShare = (watts: number | null, cpWatts: number | null): number | null =>
  watts === null || cpWatts === null || cpWatts <= 0 ? null : (watts / cpWatts) * 100;

/** A W' in joules as kilojoules, such as `14.4`. */
export const kilojoules = (joules: number | null): string =>
  numberText(joules === null ? null : joules / 1000, 1);

/** The table with its race, and what the runner has. */
interface SplitView {
  readonly race: PacedRace;
  readonly unit: DistanceUnit;
  readonly display: PowerDisplay;
  /** The full W' in joules, for the bar of each split, or `null` without one. */
  readonly wPrimeJoules: number | null;
}

/** The numbers of a row of the table. The total row has the sum or the mean of the splits. */
interface SplitRow {
  readonly key: string;
  readonly label: string;
  readonly fuel: ReadonlyArray<string>;
  readonly climbM: number | null;
  readonly watts: number | null;
  readonly secPerKm: number | null;
  readonly seconds: number | null;
  readonly cumulative: number;
  readonly leftJoules: number | null;
}

/** One column: its class, its head, and the content of its cell in a row. */
interface SplitColumn<M> {
  readonly name: string;
  readonly head: string;
  readonly numeric: boolean;
  readonly cell: (row: SplitRow) => ReadonlyArray<string | View.Content<M>>;
}

/** The bar of the W' that is left. The number beside it has the same value. */
const balanceBar = <M>(h: Html.H<M>, joules: number, full: number) =>
  h.span
    .class("rr-race-bar")
    .attr("aria-hidden", "true")
    .children(h.i.style({ width: `${Math.max(0, Math.min(100, (joules / full) * 100))}%` }));

/**
 * The columns of the table. A column without a value in the whole race does
 * not show: the climb without a route, the powers without a CP, and the W'
 * without a fitted value. A runner who reads powers in percent of CP has no
 * column in watts.
 */
const splitColumns = <M>(
  h: Html.H<M>,
  { race, unit, display, wPrimeJoules }: SplitView,
): ReadonlyArray<SplitColumn<M>> => {
  const hasPower = race.meanWatts !== null;
  const column = (name: string, head: string, text: (row: SplitRow) => string): SplitColumn<M> => ({
    name,
    head,
    numeric: true,
    cell: (row) => [text(row)],
  });
  return [
    ...(Arr.some(race.splits, ({ climbM }) => climbM !== null)
      ? [column("climb", "Climb m", ({ climbM }) => numberText(climbM))]
      : []),
    {
      name: "fuel",
      head: "Fuel",
      numeric: false,
      cell: ({ fuel }) =>
        Arr.map(fuel, (gel) => h.span.key(gel).class("rr-plan-gel").children(gel)),
    },
    ...(hasPower && display.unit === "W"
      ? [column("power", "Target W", ({ watts }) => numberText(watts))]
      : []),
    ...(hasPower
      ? [column("share", "% CP", ({ watts }) => numberText(cpShare(watts, display.cpWatts)))]
      : []),
    column("pace", `Est. pace /${unit}`, ({ secPerKm }) => paceNumber(secPerKm, unit)),
    column("split", "Split", ({ seconds }) => (seconds === null ? "" : clockText(seconds))),
    column("total", "Cumulative", ({ cumulative }) => clockText(cumulative)),
    ...(wPrimeJoules === null || race.leftJoules === null
      ? []
      : [
          {
            name: "balance",
            head: "W' left kJ",
            numeric: true,
            cell: ({ leftJoules }: SplitRow) =>
              leftJoules === null
                ? []
                : [
                    balanceBar(h, leftJoules, wPrimeJoules),
                    h.span.class("rr-race-left").children(kilojoules(leftJoules)),
                  ],
          },
        ]),
  ];
};

/** The name of a split, such as `5 to 10 km`. The last one ends at the finish. */
const splitLabel = (
  { fromKm, toKm }: RaceSplitTarget,
  isLast: boolean,
  unit: DistanceUnit,
): string =>
  isLast
    ? `${planDistance(fromKm, unit)} ${unit} to Finish`
    : `${planDistance(fromKm, unit)} to ${planDistance(toKm, unit)} ${unit}`;

/** The rows of the splits, with the gels numbered along the race. */
const splitRows = (
  { splits }: PacedRace,
  unit: DistanceUnit,
): readonly [ReadonlyArray<SplitRow>, SplitRow] => {
  const gels = Arr.flatMap(splits, ({ fuelKm }) => fuelKm);
  let cumulative = 0;
  let metres = 0;
  const rows = Arr.map(splits, (split, index): SplitRow => {
    cumulative += split.seconds;
    metres += split.metres;
    return {
      key: String(index),
      label: splitLabel(split, index > 0 && index === splits.length - 1, unit),
      fuel: Arr.map(
        split.fuelKm,
        (km) => `Gel ${gels.indexOf(km) + 1} at ${planDistance(km, unit)} ${unit}`,
      ),
      climbM: split.climbM,
      watts: split.watts,
      secPerKm: paceSecPerKm(split.metres / split.seconds),
      seconds: split.seconds,
      cumulative,
      leftJoules: split.leftJoules,
    };
  });
  return [
    rows,
    {
      key: "total",
      label: "Total and average",
      fuel: [],
      climbM: Arr.reduce(splits, 0, (sum, { climbM }) => sum + (climbM ?? 0)),
      watts: null,
      secPerKm: metres > 0 ? cumulative / (metres / 1000) : null,
      seconds: null,
      cumulative,
      leftJoules: null,
    },
  ];
};

/** One row of the table. A split above the CP has the heather mark. */
const splitRow = <M>(
  h: Html.H<M>,
  row: SplitRow,
  columns: ReadonlyArray<SplitColumn<M>>,
  cpWatts: number | null,
) =>
  h.tr
    .key(row.key)
    .attr("data-over", (cpShare(row.watts, cpWatts) ?? 0) > 100 ? "true" : undefined)
    .children(
      h.th.attr("scope", "row").children(row.label),
      Arr.map(columns, ({ name, numeric, cell }) =>
        h.td
          .key(name)
          .class(`rr-plan-${name}`, numeric && "rr-num")
          .children(cell(row)),
      ),
    );

/** The table of the splits of a race at one total time, with a total row. */
export const splitTable = <M>(h: Html.H<M>, view: SplitView): View.Content<M> => {
  const { race, unit, display } = view;
  const columns = splitColumns(h, view);
  const [rows, total] = splitRows(race, unit);
  const { cpWatts } = display;
  return h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Race power plan table" })
    .children(
      h.table
        .class("rr-plan-split-table")
        .attr("aria-label", "Race power plan")
        .children(
          h.thead(
            h.tr(
              h.th.key("segment").attr("scope", "col").children("Segment"),
              Arr.map(columns, ({ name, head, numeric }) =>
                h.th
                  .key(name)
                  .attr("scope", "col")
                  .class(numeric && "rr-num")
                  .children(head),
              ),
            ),
          ),
          h.tbody(Arr.map(rows, (row) => splitRow(h, row, columns, cpWatts))),
          h.tfoot(splitRow(h, { ...total, watts: race.meanWatts }, columns, null)),
        ),
    );
};

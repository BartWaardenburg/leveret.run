/**
 * The equal sessions of a run: the power and the heart rate of each rep as
 * lines, and a table with the averages of each session. This run is solid, and
 * an older session is paler. A hidden table holds the values of each chart.
 */
import { coordinate } from "@leveret/ui/geometry/number";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { numberText, signedClock, signedWhole, timeText } from "../../format.ts";
import { AppRoute } from "../../routes.ts";
import { paceIn, paceNumber } from "../../units.ts";
import { dayMonthText, shownChange } from "./change.ts";
import { hasSameReps, repText, type Session, type SessionRep, targetText } from "./sessions.ts";
import type { PowerRange } from "./steps.ts";
import { TEMP_UNITS, type TempUnit, tempIn, weatherCredit } from "./weather.ts";

/** The width of the view box of a chart, in pixels. CSS keeps its text at 11 px. */
export const SESSION_CHART_WIDTH = 560;

/** The plot of a chart inside its view box. */
const PLOT = { left: 40, right: 12, top: 22, bottom: 22 } as const;

/** The most reps that show the value of this run at each dot. The hidden table holds each value. */
const MAX_LABELS = 12;

/** The strength of the line of a session: this run first, then the earlier ones, newest first. */
const OPACITY = [1, 0.62, 0.42, 0.28] as const;

const opacityOf = (age: number): string => String(OPACITY[age] ?? OPACITY[3]);

/** One chart: a value of each rep, its height and its colour. */
interface ChartSpec {
  readonly name: string;
  readonly height: number;
  readonly pick: (rep: SessionRep) => number | null;
  readonly color: string;
  /** The smallest span of the value axis. */
  readonly minSpan: number;
  readonly band: PowerRange | null;
}

/** The units of the card. */
interface SessionUnits {
  readonly distance: DistanceUnit;
  readonly power: PowerUnit;
  readonly temp: TempUnit;
}

interface ValueAxis {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** The value axis of a chart, on whole steps with room for each value and the target. */
const valueAxis = (
  sessions: ReadonlyArray<Session>,
  { band, minSpan, pick }: ChartSpec,
): ValueAxis | null => {
  const values = Arr.flatMap(sessions, ({ reps }) =>
    Arr.flatMap(reps, (rep) => {
      const value = pick(rep);
      return value === null ? [] : [value];
    }),
  );
  if (values.length === 0) {
    return null;
  }
  const all = band === null ? values : [...values, band.min, band.max];
  const low = Math.min(...all);
  const high = Math.max(...all);
  const step = high - low > 2 * minSpan ? minSpan : minSpan / 2;
  const min = Math.floor(low / step) * step;
  return { min, max: Math.max(Math.ceil(high / step) * step, min + minSpan), step };
};

/** The place of a rep and of a value in a chart. */
interface Scale {
  readonly x: (index: number) => number;
  readonly y: (value: number) => number;
}

const chartScale = (axis: ValueAxis, count: number, height: number): Scale => {
  const width = SESSION_CHART_WIDTH - PLOT.left - PLOT.right;
  const plotHeight = height - PLOT.top - PLOT.bottom;
  return {
    x: (index) => coordinate(PLOT.left + ((index + 0.5) / count) * width),
    y: (value) =>
      coordinate(PLOT.top + (1 - (value - axis.min) / (axis.max - axis.min)) * plotHeight),
  };
};

/** The parts of a line without a gap, each as the points of its reps. */
const lineParts = (
  reps: ReadonlyArray<SessionRep>,
  pick: ChartSpec["pick"],
  { x, y }: Scale,
): ReadonlyArray<ReadonlyArray<string>> => {
  const parts: Array<Array<string>> = [[]];
  for (const [index, rep] of reps.entries()) {
    const value = pick(rep);
    if (value === null) {
      parts.push([]);
    } else {
      parts[parts.length - 1]?.push(`${x(index)},${y(value)}`);
    }
  }
  return Arr.filter(parts, (part) => part.length > 0);
};

/** The dot of a rep, with its value for this run. */
const repDot = <M>(
  h: Html.H<M>,
  { x, y }: Scale,
  spec: ChartSpec,
  index: number,
  value: number,
  mark: "now" | "now-labelled" | "before",
) => [
  h.circle.key(`dot-${index}`).attrs({
    cx: String(x(index)),
    cy: String(y(value)),
    r: mark === "before" ? "3" : "4",
    fill: spec.color,
  }),
  mark === "now-labelled"
    ? h.svgText
        .key(`value-${index}`)
        .attrs({
          x: String(x(index)),
          y: String(y(value)),
          dy: "-0.8em",
          "text-anchor": "middle",
          "data-value": "",
        })
        .children(numberText(value))
    : null,
];

/** The line and the dots of one session. */
const sessionLine = <M>(
  h: Html.H<M>,
  session: Session,
  age: number,
  spec: ChartSpec,
  scale: Scale,
) => {
  const isNow = age === 0;
  const mark = !isNow ? "before" : session.reps.length <= MAX_LABELS ? "now-labelled" : "now";
  return h.g
    .key(session.runId)
    .attrs({ "data-session": session.runId, opacity: opacityOf(age) })
    .children(
      Arr.map(lineParts(session.reps, spec.pick, scale), (points) =>
        h.polyline.key(points[0] ?? "").attrs({
          points: Arr.join(points, " "),
          fill: "none",
          stroke: spec.color,
          "stroke-width": isNow ? "3" : "2",
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }),
      ),
      Arr.flatMap(session.reps, (rep, index) => {
        const value = spec.pick(rep);
        return value === null ? [] : repDot(h, scale, spec, index, value, mark);
      }),
    );
};

/** The day of a session, with its start time when another session has the same day. */
const sessionName = (session: Session, sessions: ReadonlyArray<Session>): string => {
  const day = dayMonthText(session.startedAt);
  const isShared = Arr.some(
    sessions,
    (other) => other.runId !== session.runId && dayMonthText(other.startedAt) === day,
  );
  return isShared ? `${day} ${timeText(session.startedAt)}` : day;
};

/** The values of a chart as a table for a screen reader. */
const chartTable = <M>(h: Html.H<M>, sessions: ReadonlyArray<Session>, spec: ChartSpec) =>
  h.table
    .class("rr-visually-hidden")
    .attr("aria-label", spec.name)
    .children(
      h.thead(
        h.tr(
          h.th.attr("scope", "col").children("Rep"),
          Arr.map(sessions, (session) =>
            h.th.key(session.runId).attr("scope", "col").children(sessionName(session, sessions)),
          ),
        ),
      ),
      h.tbody(
        Arr.map(sessions[0]?.reps ?? [], (rep, index) =>
          h.tr.key(String(index)).children(
            h.th.attr("scope", "row").children(rep.name),
            Arr.map(sessions, (session) => {
              const other = session.reps[index];
              return h.td
                .key(session.runId)
                .children(repText(other, other === undefined ? null : spec.pick(other)));
            }),
          ),
        ),
      ),
    );

/** The target band, the value lines and the rep numbers of a chart. */
const chartGrid = <M>(
  h: Html.H<M>,
  axis: ValueAxis,
  count: number,
  spec: ChartSpec,
  { x, y }: Scale,
) => {
  const right = SESSION_CHART_WIDTH - PLOT.right;
  const every = Math.ceil(count / MAX_LABELS);
  const ticks = Arr.makeBy(
    Math.floor((axis.max - axis.min) / axis.step) + 1,
    (index) => axis.min + index * axis.step,
  );
  return [
    spec.band === null
      ? null
      : h.rect.key("band").attrs({
          x: String(PLOT.left),
          y: String(y(spec.band.max)),
          width: String(right - PLOT.left),
          height: String(Math.max(2, y(spec.band.min) - y(spec.band.max))),
          fill: "rgb(86 99 63 / 14%)",
          "data-band": "",
        }),
    ...Arr.map(ticks, (tick) =>
      h.g.key(`tick-${tick}`).children(
        h.line.attrs({
          x1: String(PLOT.left),
          x2: String(right),
          y1: String(y(tick)),
          y2: String(y(tick)),
          stroke: "var(--color-hairline)",
        }),
        h.svgText
          .attrs({
            x: String(PLOT.left - 8),
            y: String(y(tick)),
            "text-anchor": "end",
            "dominant-baseline": "central",
          })
          .children(String(tick)),
      ),
    ),
    ...Arr.map(
      Arr.filter(
        Arr.makeBy(count, (index) => index),
        (index) => index % every === 0,
      ),
      (index) =>
        h.svgText
          .key(`rep-${index}`)
          .attrs({ x: String(x(index)), y: String(spec.height - 4), "text-anchor": "middle" })
          .children(String(index + 1)),
    ),
  ];
};

/** One chart of the reps of each session. `null` without a value. */
const repChart = <M>(h: Html.H<M>, sessions: ReadonlyArray<Session>, spec: ChartSpec) => {
  const axis = valueAxis(sessions, spec);
  const count = sessions[0]?.reps.length ?? 0;
  if (axis === null || count === 0) {
    return null;
  }
  const scale = chartScale(axis, count, spec.height);
  return h.div
    .key(spec.name)
    .class("rr-rv-session-chart")
    .children(
      h.span.class("rr-rv-micro").attr("aria-hidden", "true").children(spec.name),
      h.svg
        .attrs({ viewBox: `0 0 ${SESSION_CHART_WIDTH} ${spec.height}`, "aria-hidden": "true" })
        .children(
          chartGrid(h, axis, count, spec, scale),
          // The oldest session is first, so this run is on top.
          Arr.reverse(
            Arr.map(sessions, (session, age) => sessionLine(h, session, age, spec, scale)),
          ),
        ),
      chartTable(h, sessions, spec),
    );
};

/** The day of each session with the mark of its line. */
const legend = <M>(h: Html.H<M>, sessions: ReadonlyArray<Session>) =>
  h.div
    .class("rr-legend")
    .attrs({ role: "group", "aria-label": "Sessions" })
    .children(
      Arr.map(sessions, (session, age) =>
        h.span.key(session.runId).children(
          h.span
            .class("rr-swatch-line")
            .attrs({ "aria-hidden": "true", "data-dashed": "false" })
            .style({ color: "var(--color-deep-olive)", opacity: opacityOf(age) }),
          sessionName(session, sessions),
        ),
      ),
    );

/** One column of the table: its head, the text of a session, and the change since the oldest one. */
interface Column {
  readonly head: string;
  readonly cell: (session: Session) => string;
  readonly change: (now: Session, oldest: Session) => string;
}

const NO_CHANGE = (): string => "";

const wholeColumn = (head: string, pick: (session: Session) => number | null): Column => ({
  head,
  cell: (session) => numberText(pick(session)),
  change: (now, oldest) => {
    const change = shownChange(pick(now), pick(oldest));
    return change === null ? "-" : signedWhole(change);
  },
});

/** The hundredths of the shown value, so the change is the difference of the shown numbers. */
const hundredths = (value: number | null): number | null =>
  value === null ? null : Number(value.toFixed(2)) * 100;

const efficiencyColumn: Column = {
  head: "W/bpm",
  cell: ({ efficiency }) => numberText(efficiency, 2),
  change: (now, oldest) => {
    const change = shownChange(hundredths(now.efficiency), hundredths(oldest.efficiency));
    if (change === null) {
      return "-";
    }
    const sign = change > 0 ? "+" : change < 0 ? "\u2212" : "";
    return `${sign}${(Math.abs(change) / 100).toFixed(2)}`;
  },
};

const paceColumn = (unit: DistanceUnit): Column => ({
  head: `Pace /${unit}`,
  cell: ({ paceSecPerKm }) => paceNumber(paceSecPerKm, unit),
  change: (now, oldest) => {
    const change = shownChange(paceIn(now.paceSecPerKm, unit), paceIn(oldest.paceSecPerKm, unit));
    return change === null ? "-" : signedClock(change);
  },
});

const hasTemperature = (sessions: ReadonlyArray<Session>): boolean =>
  Arr.some(sessions, ({ tempC }) => tempC !== null);

/** The columns of the table. A column that no session has a value for is left out. */
const columnsOf = (
  sessions: ReadonlyArray<Session>,
  units: SessionUnits,
): ReadonlyArray<Column> => [
  ...(Arr.every(sessions, ({ doneCount, reps }) => doneCount === reps.length)
    ? []
    : [
        {
          head: "Reps",
          cell: ({ doneCount, reps }: Session) => `${doneCount} of ${reps.length}`,
          change: NO_CHANGE,
        },
      ]),
  ...(Arr.some(sessions, ({ hasTarget }) => hasTarget)
    ? [{ head: `Target ${units.power}`, cell: targetText, change: NO_CHANGE }]
    : []),
  wholeColumn(`Power ${units.power}`, ({ power }) => power),
  paceColumn(units.distance),
  wholeColumn("HR bpm", ({ heartRateBpm }) => heartRateBpm),
  efficiencyColumn,
  ...(Arr.some(sessions, ({ inTargetPct }) => inTargetPct !== null)
    ? [wholeColumn("In target %", ({ inTargetPct }) => inTargetPct)]
    : []),
  ...(hasTemperature(sessions)
    ? [wholeColumn(TEMP_UNITS[units.temp], ({ tempC }) => tempIn(tempC, units.temp))]
    : []),
];

/** The averages of each session, and the change from the oldest one to this run. */
const sessionTable = <M>(
  h: Html.H<M>,
  sessions: Arr.NonEmptyReadonlyArray<Session>,
  units: SessionUnits,
) => {
  const now = sessions[0];
  const oldest = Arr.lastNonEmpty(sessions);
  const columns = columnsOf(sessions, units);
  return compareTable(h, {
    label: "Averages of the reps",
    columns: ["Session", ...Arr.map(columns, ({ head }) => head)],
    strong: [],
    rows: Arr.map(sessions, (session, age) => ({
      key: session.runId,
      name: sessionName(session, sessions),
      href: age === 0 ? undefined : AppRoute.RunReview.href({ params: { runId: session.runId } }),
      cells: Arr.map(columns, ({ cell }) => cell(session)),
      tone: age === 0 ? "now" : undefined,
    })),
    foot: hasSameReps(now, oldest)
      ? {
          key: "change",
          name: `Since ${sessionName(oldest, sessions)}`,
          cells: Arr.map(columns, ({ change }) => change(now, oldest)),
        }
      : undefined,
  });
};

/**
 * The card of the equal sessions, newest first, with the run on the page as
 * the first one. The change row is there only when this run and the oldest
 * session did the same reps in full.
 */
export const similarSessions = <M>(
  h: Html.H<M>,
  sessions: Arr.NonEmptyReadonlyArray<Session>,
  units: SessionUnits,
): View.Content<M> => {
  const now = sessions[0];
  return h.section
    .class("rr-card", "rr-rv-sessions")
    .attr("aria-label", "Similar sessions")
    .children(
      h.div
        .class("rr-rv-card-head")
        .children(h.h2.class("rr-card-title").children("Similar sessions"), legend(h, sessions)),
      h.div.class("rr-rv-sessions-body").children(
        h.div.class("rr-rv-session-charts").children(
          repChart(h, sessions, {
            name: `Rep power ${units.power}`,
            height: 196,
            pick: ({ power }) => power,
            color: "var(--color-deep-olive)",
            minSpan: units.power === "W" ? 40 : 20,
            band: now.target,
          }),
          repChart(h, sessions, {
            name: "Rep heart rate bpm",
            height: 130,
            pick: ({ heartRateBpm }) => heartRateBpm,
            color: "var(--color-deep-heather)",
            minSpan: 20,
            band: null,
          }),
        ),
        h.div.children(
          sessionTable(h, sessions, units),
          hasTemperature(sessions) ? h.p.class("rr-rv-foot").children(weatherCredit(h)) : null,
        ),
      ),
    );
};

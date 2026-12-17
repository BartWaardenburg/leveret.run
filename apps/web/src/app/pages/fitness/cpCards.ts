/**
 * The critical power cards of the Fitness page, as in the Paper design: the
 * CP history with the efforts behind the newest CP, and the power duration
 * card with the two-parameter model of the newest and the previous CP.
 */
import { fontStack, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { Html } from "effect/ui/html";

import { finite, numberText } from "../../format.ts";
import { AppRoute } from "../../routes.ts";
import type { CpRunSource } from "../../runStats.ts";
import {
  changeText,
  type CpEffort,
  type CpFit,
  type CpRow,
  cpRange,
  dayMonthText,
  historyDateText,
} from "./data.ts";

/** A card section of the Fitness page. */
type Section<M> = Html.Element<M, never, Html.Events, HTMLElement, "section">;

/** A block of the Fitness page. */
type Block<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** The standard durations of the history columns, in seconds. */
const HISTORY_EFFORTS: ReadonlyArray<number> = [180, 720];

/** The text of each source of a critical power. */
const SOURCE_NAMES: Readonly<Record<CpRunSource, string>> = {
  test: "Test",
  auto: "Auto",
  unknown: "Unknown",
};

/** The type badge of a critical power. */
const typeBadge = <M>(h: Html.H<M>, source: CpRunSource) =>
  h.span.class("rr-badge", "rr-fit-type").attr("data-type", source).children(SOURCE_NAMES[source]);

/** A check of one effort duration: an olive disc with a tick, or an empty ring. */
const check = <M>(h: Html.H<M>, ok: boolean) =>
  h.svg.attrs({ viewBox: "0 0 12 12", width: "12", height: "12", "aria-hidden": "true" }).children(
    ok
      ? [
          h.circle.key("disc").attrs({ cx: "6", cy: "6", r: "6", fill: palette.olive }),
          h.path.key("tick").attrs({
            d: "M3.4 6.2l1.7 1.6 3.5-3.6",
            fill: "none",
            stroke: palette.paper,
            "stroke-width": "1.4",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ]
      : h.circle.attrs({
          cx: "6",
          cy: "6",
          r: "5.4",
          fill: "none",
          stroke: palette.label,
          "stroke-width": "1.2",
        }),
  );

/** The efforts of 3, 12 and 20 minutes that a CP fit needs, each found or missing. */
const eligibility = <M>(
  h: Html.H<M>,
  checks: ReadonlyArray<{ readonly seconds: number; readonly ok: boolean }>,
): Block<M> =>
  h.div
    .class("rr-fit-checks")
    .attrs({ role: "group", "aria-label": "Efforts in 90 days" })
    .children(
      Arr.map(checks, (entry) =>
        h.span
          .key(String(entry.seconds))
          .class("rr-fit-check")
          .attr("data-ok", entry.ok ? "true" : "false")
          .children(
            check(h, entry.ok),
            `${Math.round(entry.seconds / 60)}m`,
            h.span.class("rr-visually-hidden").children(entry.ok ? " found" : " missing"),
          ),
      ),
    );

/** The text of the role of an effort. */
const ROLE_TEXT: Readonly<Record<CpEffort["role"], string>> = {
  new: "New",
  maintained: "Maintained",
  dropped: "Dropped · 90 d",
};

/** One effort behind the newest CP: duration and power, source and day, and its role. */
const effortChip = <M>(h: Html.H<M>, effort: CpEffort) =>
  h.span
    .key(`${effort.durationSeconds}-${effort.role}-${effort.date}`)
    .class("rr-fit-effort")
    .attr("data-role", effort.role)
    .children(
      h.span
        .class("rr-fit-effort-value")
        .children(`${Math.round(effort.durationSeconds / 60)} min ${Math.round(effort.watts)} W`),
      h.span
        .class("rr-fit-effort-source")
        .children(`${effort.test ? "Test" : "Auto"} ${dayMonthText(effort.date)}`),
      h.span.class("rr-fit-effort-role").children(ROLE_TEXT[effort.role]),
    );

/** The width of the CP range bar, in pixels. */
const RANGE_WIDTH = 150;

/** The CP of a row on the range bar of the history. */
const rangeBar = <M>(
  h: Html.H<M>,
  cp: number,
  range: { readonly low: number; readonly high: number },
  newest: boolean,
) => {
  const at =
    Math.round(
      Math.max(0, Math.min(1, (cp - range.low) / (range.high - range.low))) * RANGE_WIDTH * 10,
    ) / 10;
  return h.svg
    .attrs({
      viewBox: `0 0 ${RANGE_WIDTH} 12`,
      width: String(RANGE_WIDTH),
      height: "12",
      "aria-hidden": "true",
    })
    .children(
      h.rect.key("track").attrs({
        x: "0",
        y: "5",
        width: String(RANGE_WIDTH),
        height: "2",
        rx: "1",
        fill: palette.well,
      }),
      h.rect.key("fill").attrs({
        x: "0",
        y: "5",
        width: String(at),
        height: "2",
        rx: "1",
        fill: newest ? palette.ink : palette.tick,
      }),
      h.circle.key("dot").attrs({
        cx: String(at),
        cy: "6",
        r: newest ? "3.6" : "3",
        fill: newest ? palette.ink : palette.surface,
        stroke: newest ? palette.ink : palette.label,
        "stroke-width": "1.2",
      }),
    );
};

/** What the history card needs beyond its rows. */
interface HistoryContext {
  /** The efforts behind the newest CP, or an empty list without runs. */
  readonly efforts: ReadonlyArray<CpEffort>;
  readonly checks: ReadonlyArray<{ readonly seconds: number; readonly ok: boolean }>;
  readonly hasRuns: boolean;
}

/** The block under the newest CP: the efforts behind it and the efforts that predictions need. */
const provenanceRow = <M>(h: Html.H<M>, cp: number, columns: number, context: HistoryContext) =>
  h.tr
    .key("provenance")
    .class("rr-fit-why")
    .children(
      h.td
        .attr("colspan", String(columns))
        .children(
          h.div
            .class("rr-fit-why-body")
            .children(
              h.div
                .class("rr-fit-why-efforts")
                .children(
                  h.span
                    .class("rr-micro")
                    .children(`Why ${Math.round(cp)} W · contributing efforts`),
                  context.efforts.length === 0
                    ? null
                    : h.div
                        .class("rr-fit-effort-list")
                        .children(Arr.map(context.efforts, (effort) => effortChip(h, effort))),
                ),
              h.div
                .class("rr-fit-why-checks")
                .children(
                  h.span.class("rr-micro").children("Prediction eligibility"),
                  eligibility(h, context.checks),
                  Arr.every(context.checks, (entry) => entry.ok)
                    ? h.span.class("rr-fit-note").children("Race predictions use this CP.")
                    : null,
                ),
            ),
        ),
    );

/** The tone of a CP change: olive for a rise, the label colour for a fall. */
const changeTone = (change: number): "up" | "down" => (Math.round(change) >= 0 ? "up" : "down");

/** One row of the CP history. */
const historyRow = <M>(
  h: Html.H<M>,
  row: CpRow,
  newest: boolean,
  range: { readonly low: number; readonly high: number } | null,
  showStryd: boolean,
) => {
  const entry = row.provenance.entry;
  const cp = finite(entry.leveretCpWatts);
  const change = row.provenance.change;
  return h.tr
    .key(`${entry.date}-${entry.runId}`)
    .attr("data-newest", newest ? "true" : undefined)
    .children(
      h.td
        .class("rr-fit-date")
        .children(
          h.a
            .attr("href", AppRoute.RunReview.href({ params: { runId: entry.runId } }))
            .children(historyDateText(entry.date)),
        ),
      h.td.children(typeBadge(h, row.provenance.source)),
      Arr.map(HISTORY_EFFORTS, (seconds) => {
        const effort = Arr.findFirst(row.provenance.efforts, (item) => item.seconds === seconds);
        return h.td
          .key(String(seconds))
          .class("rr-num", "rr-fit-soft")
          .children(
            Option.match(effort, {
              onNone: () => "",
              onSome: (item) => (item.watts === null ? "" : numberText(item.watts)),
            }),
          );
      }),
      h.td.class("rr-num", "rr-strong").children(numberText(cp)),
      showStryd
        ? h.td
            .class("rr-num", "rr-fit-soft")
            .children(finite(entry.strydCpWatts) === null ? "" : numberText(entry.strydCpWatts))
        : null,
      h.td
        .class("rr-fit-range-cell")
        .children(cp === null || range === null ? null : rangeBar(h, cp, range, newest)),
      h.td.class("rr-num").children(row.fit === null ? "" : numberText(row.fit.wPrimeKj, 1)),
      h.td
        .class("rr-num", "rr-fit-change")
        .attr("data-tone", change === null ? undefined : changeTone(change))
        .children(change === null ? "" : `${changeText(change)} W`),
    );
};

/** The point types of the history legend, in the order of the Paper design. */
const LEGEND_TYPES: ReadonlyArray<CpRunSource> = ["test", "auto", "unknown"];

/**
 * The CP history card: a head with the legend of the point types, and a
 * table of the CPs, newest first. The newest Leveret CP has the efforts
 * behind it in a block below its row.
 */
export const cpHistoryCard = <M>(
  h: Html.H<M>,
  rows: ReadonlyArray<CpRow>,
  context: HistoryContext,
): Section<M> => {
  const range = cpRange(rows);
  const showStryd = Arr.some(rows, (row) => finite(row.provenance.entry.strydCpWatts) !== null);
  const newestIndex = Option.getOrElse(
    Arr.findFirstIndex(rows, (row) => finite(row.provenance.entry.leveretCpWatts) !== null),
    () => -1,
  );
  const columns = showStryd ? 9 : 8;
  const types = Arr.filter(LEGEND_TYPES, (type) =>
    Arr.some(rows, (row) => row.provenance.source === type),
  );
  return h.section
    .class("rr-card", "rr-fit-history")
    .attr("aria-label", "Critical power history")
    .children(
      h.div.class("rr-fit-history-head").children(
        h.h2.class("rr-card-title").children("Critical power history"),
        types.length === 0
          ? null
          : h.div.class("rr-fit-legend").children(
              h.span.class("rr-micro").children("Point type"),
              Arr.map(types, (type) =>
                h.span
                  .key(type)
                  .class("rr-fit-legend-type")
                  .attr("data-type", type)
                  .children(SOURCE_NAMES[type]),
              ),
            ),
      ),
      rows.length === 0
        ? h.p.class("rr-muted", "rr-fit-empty").children("No critical power.")
        : h.div
            .class("rr-table-wrap")
            .attrs({ tabindex: "0", role: "region", "aria-label": "Critical power table" })
            .children(
              h.table
                .class("rr-fit-table")
                .attr("aria-label", "Critical power")
                .children(
                  h.thead(
                    h.tr(
                      h.th.attr("scope", "col").children("Date"),
                      h.th.attr("scope", "col").class("rr-fit-col-type").children("Type"),
                      Arr.map(HISTORY_EFFORTS, (seconds) =>
                        h.th
                          .key(String(seconds))
                          .attr("scope", "col")
                          .class("rr-num", "rr-fit-col-effort")
                          .children(`${Math.round(seconds / 60)} min W`),
                      ),
                      h.th.attr("scope", "col").class("rr-num", "rr-fit-col-cp").children("CP W"),
                      showStryd
                        ? h.th
                            .attr("scope", "col")
                            .class("rr-num", "rr-fit-col-cp")
                            .children("Stryd W")
                        : null,
                      h.th
                        .attr("scope", "col")
                        .class("rr-fit-col-range")
                        .children(range === null ? "CP" : `CP ${range.low}\u2013${range.high} W`),
                      h.th
                        .attr("scope", "col")
                        .class("rr-num", "rr-fit-col-cp")
                        .children("W\u2032 kJ"),
                      h.th
                        .attr("scope", "col")
                        .class("rr-num", "rr-fit-col-change")
                        .children("Change"),
                    ),
                  ),
                  h.tbody(
                    Arr.flatMap(rows, (row, index) => {
                      const line = historyRow(h, row, index === newestIndex, range, showStryd);
                      const cp = finite(row.provenance.entry.leveretCpWatts);
                      return index === newestIndex && cp !== null && context.hasRuns
                        ? [line, provenanceRow(h, cp, columns, context)]
                        : [line];
                    }),
                  ),
                ),
            ),
    );
};

/** The layout of the power duration chart in the units of its view box. */
const PD = { width: 404, height: 196, left: 34, right: 396, top: 8, base: 174 } as const;

/** The span of the power axis below the CP and the span of the axis, in watts. */
const PD_BELOW_CP = 15;
const PD_SPAN = 140;

/** The longest duration of the chart, in minutes. */
const PD_MINUTES = 60;

/** The duration ticks of the chart, in minutes. */
const PD_TICKS: ReadonlyArray<number> = [1, 3, 5, 12, 20, 60];

const round = (value: number): number => Math.round(value * 10) / 10;

/** The x of a duration in minutes on the log axis. */
const pdX = (minutes: number): number =>
  round(PD.left + ((PD.right - PD.left) * Math.log(minutes)) / Math.log(PD_MINUTES));

/** The points of the model curve `P = CP + W′ / t` from the top of the chart to 60 minutes. */
const modelPoints = (fit: CpFit, y: (watts: number) => number, high: number): string => {
  const wPrime = fit.wPrimeKj * 1000;
  const start = Math.max(1, high > fit.cpWatts ? wPrime / ((high - fit.cpWatts) * 60) : 1);
  const steps = 60;
  const ratio = Math.log(PD_MINUTES / start);
  return Arr.join(
    Arr.makeBy(steps + 1, (index) => {
      const minutes = start * Math.exp((ratio * index) / steps);
      return `${pdX(minutes)},${y(fit.cpWatts + wPrime / (minutes * 60))}`;
    }),
    " ",
  );
};

/** The text of an axis label of the power duration chart. */
const pdText = <M>(
  h: Html.H<M>,
  key: string,
  attrs: Readonly<Record<string, string>>,
  content: string,
) =>
  h.svgText
    .key(key)
    .attrs({ "font-size": "8.5", fill: palette.label, ...attrs })
    .children(content);

/** What the power duration card shows. */
export interface PowerDuration {
  readonly cpWatts: number;
  readonly date: string;
  readonly source: CpRunSource;
  readonly fit: CpFit | null;
  readonly previous: { readonly date: string; readonly fit: CpFit } | null;
  readonly efforts: ReadonlyArray<{ readonly seconds: number; readonly watts: number }>;
}

/** The power duration chart: the model curves, the CP line and the efforts of the newest CP. */
const pdChart = <M>(h: Html.H<M>, data: PowerDuration) => {
  const low = Math.round(data.cpWatts) - PD_BELOW_CP;
  const high = Math.max(low + PD_SPAN, ...Arr.map(data.efforts, (effort) => effort.watts + 22));
  const y = (watts: number): number =>
    round(
      PD.base - ((Math.max(low, Math.min(high, watts)) - low) / (high - low)) * (PD.base - PD.top),
    );
  const ticks = Arr.filter(
    Arr.makeBy(Math.floor((high - low) / 25) + 1, (index) => (Math.ceil(low / 25) + index) * 25),
    (value) => value > low && value <= high,
  );
  const cpY = y(data.cpWatts);
  return h.svg
    .attrs({
      viewBox: `0 0 ${PD.width} ${PD.height}`,
      width: String(PD.width),
      height: String(PD.height),
      role: "img",
      "aria-label": `Power duration model: CP ${Math.round(data.cpWatts)} W`,
      "font-family": fontStack("sans"),
    })
    .class("rr-fit-pd-chart")
    .children(
      Arr.map(ticks, (value) =>
        h.g.key(`w-${value}`).children(
          h.line.attrs({
            x1: String(PD.left),
            x2: String(PD.right),
            y1: String(y(value)),
            y2: String(y(value)),
            stroke: "rgb(31 29 26 / 13%)",
            "stroke-dasharray": "1 3",
          }),
          pdText(
            h,
            "label",
            { x: "28", y: String(round(y(value) + 3)), "text-anchor": "end" },
            String(value),
          ),
        ),
      ),
      Arr.map(PD_TICKS, (minutes, index) =>
        h.g.key(`t-${minutes}`).children(
          h.line.attrs({
            x1: String(pdX(minutes)),
            x2: String(pdX(minutes)),
            y1: String(PD.base),
            y2: String(PD.base + 4),
            stroke: palette.label,
            "stroke-width": "0.75",
          }),
          pdText(
            h,
            "label",
            {
              x: String(pdX(minutes)),
              y: "189",
              "letter-spacing": "0.06em",
              "text-anchor":
                index === 0 ? "start" : index === PD_TICKS.length - 1 ? "end" : "middle",
            },
            index === PD_TICKS.length - 1 ? `${minutes} MIN` : String(minutes),
          ),
        ),
      ),
      h.line.attrs({
        x1: String(PD.left),
        x2: String(PD.right),
        y1: String(PD.base),
        y2: String(PD.base),
        stroke: palette.border,
      }),
      h.line.attrs({
        x1: String(PD.left),
        x2: String(PD.right),
        y1: String(cpY),
        y2: String(cpY),
        stroke: palette.olive,
        "stroke-dasharray": "4 3",
      }),
      h.svgText
        .attrs({
          x: String(PD.right),
          y: String(round(cpY + 12)),
          "text-anchor": "end",
          "font-size": "8.5",
          "font-weight": "600",
          "letter-spacing": "0.08em",
          fill: palette.olive,
        })
        .children(`CP ${Math.round(data.cpWatts)} W`),
      data.previous === null
        ? null
        : h.polyline.key("previous").attrs({
            points: modelPoints(data.previous.fit, y, high),
            fill: "none",
            stroke: "#1F1D1A42",
            "stroke-width": "1.5",
            "data-series": "previous",
          }),
      data.fit === null
        ? null
        : h.polyline.key("current").attrs({
            points: modelPoints(data.fit, y, high),
            fill: "none",
            stroke: palette.ink,
            "stroke-width": "1.8",
            "stroke-linejoin": "round",
            "data-series": "current",
          }),
      Arr.map(data.efforts, (effort) => {
        const cx = pdX(effort.seconds / 60);
        const cy = y(effort.watts);
        return h.g.key(`effort-${effort.seconds}`).children(
          h.circle.attrs({
            cx: String(cx),
            cy: String(cy),
            r: "3.6",
            fill: palette.surface,
            stroke: palette.ink,
            "stroke-width": "1.6",
          }),
          h.svgText
            .attrs({
              x: String(round(cx + 7)),
              y: String(round(cy - 6)),
              "font-size": "9",
              "font-weight": "600",
              fill: palette.ink,
            })
            .children(`${Math.round(effort.watts)} W`),
        );
      }),
    );
};

/** The sentence under the model: the run or the efforts of the fit, and the fit error. */
const modelNote = (data: PowerDuration, fit: CpFit): string =>
  `${
    data.source === "test"
      ? `Fitted on the ${dayMonthText(data.date)} test.`
      : `Fitted on ${fit.effortCount} ${fit.effortCount === 1 ? "effort" : "efforts"} in 90 days.`
  } Fit error ${numberText(fit.standardErrorPct, 1)}%.`;

/** The power duration card of the newest CP. */
export const powerDurationCard = <M>(h: Html.H<M>, data: PowerDuration): Section<M> =>
  h.section
    .class("rr-card", "rr-fit-pd")
    .attr("aria-label", "Power duration")
    .children(
      h.div
        .class("rr-fit-pd-head")
        .children(
          h.h2.class("rr-card-title").children("Power duration"),
          h.div
            .class("rr-fit-pd-legend")
            .children(
              data.fit === null
                ? null
                : h.span.attr("data-series", "current").children(h.i(), dayMonthText(data.date)),
              data.previous === null
                ? null
                : h.span
                    .attr("data-series", "previous")
                    .children(h.i(), dayMonthText(data.previous.date)),
            ),
        ),
      h.div.class("rr-fit-pd-plot").children(pdChart(h, data)),
      h.div
        .class("rr-fit-model")
        .children(
          h.div
            .class("rr-fit-model-line")
            .children(
              h.span.class("rr-micro").children("Model"),
              h.span
                .class("rr-fit-model-value")
                .children(
                  data.fit === null
                    ? "2-parameter CP"
                    : `2-parameter CP · W\u2032 ${numberText(data.fit.wPrimeKj, 1)} kJ`,
                ),
            ),
          data.fit === null ? null : h.p.class("rr-fit-note").children(modelNote(data, data.fit)),
        ),
    );

/**
 * The power duration card before a CP fit: what the fit needs and the
 * efforts of the last 90 days.
 */
export const unfittedCard = <M>(
  h: Html.H<M>,
  checks: ReadonlyArray<{ readonly seconds: number; readonly ok: boolean }>,
): Section<M> =>
  h.section
    .class("rr-card", "rr-fit-pd")
    .attrs({ "aria-label": "Power duration", "data-state": "uncalibrated" })
    .children(
      h.div
        .class("rr-fit-pd-head")
        .children(h.h2.class("rr-card-title").children("Power duration")),
      h.div
        .class("rr-fit-unfitted")
        .children(
          h.h3("Critical power not fitted yet"),
          h.p
            .class("rr-fit-note")
            .children(
              "Leveret fits CP from hard efforts between 2 and 15 minutes in the last 90 days.",
            ),
          h.span.class("rr-micro").children("Efforts in 90 days"),
          eligibility(h, checks),
        ),
    );

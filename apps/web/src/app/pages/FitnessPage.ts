import type { FitnessDailyPoint, FitnessReportDocument } from "@leveret/contract/Runs";
import { fontStack, palette } from "@leveret/tokens/tokens";
import type { IconName } from "@leveret/ui/components/icons";
import { MetricStatView } from "@leveret/ui/components/MetricStatView";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { finite, numberText, signedText } from "../format.ts";
import { GetFitness } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import { cardHeading, headCell, loading, numberCell, pageHeading, readFailure } from "../view.ts";

/** The number of recent days in the fitness table. */
const RECENT_DAYS = 14;

/** The number of days in the load chart. */
const CHART_DAYS = 42;

/** The layout of the load chart, in pixels. */
const CHART = { width: 880, height: 220, left: 40, right: 8, top: 12, bottom: 24 };

/**
 * The opacity of a load bar. Olive at this opacity on white keeps a 3:1
 * contrast, which WCAG asks of a graphical object that carries data.
 */
const LOAD_BAR_OPACITY = "0.72";

/** The widest bar of the load chart, in pixels. */
const MAX_BAR_WIDTH = 16;

/** The difference between the critical power of Leveret and of Stryd, or `null`. */
const cpDelta = (leveret: number | null, stryd: number | null): number | null =>
  leveret === null || stryd === null ? null : leveret - stryd;

const headRow = <M>(h: Html.H<M>, labels: ReadonlyArray<string>) =>
  h.thead(h.tr(Arr.map(labels, (label, index) => headCell(h, label, index > 0))));

/** One hero card: an icon, the name and the large number. */
const hero = <M>(
  h: Html.H<M>,
  key: string,
  label: string,
  value: number | null,
  unit: string,
  decimals: number,
  iconName: IconName,
) =>
  h.div
    .key(key)
    .class("rr-card", "rr-hero")
    .children(
      MetricStatView(h, {
        key,
        props: { label, value, unit, decimals, icon: iconName, size: "lg" },
      }),
    );

/** The top of the y axis of the load chart: the highest value, rounded up to a step of 20. */
const chartTop = (days: ReadonlyArray<FitnessDailyPoint>): number => {
  const values = Arr.flatMap(days, (day) =>
    Arr.filter([day.load, day.fitness, day.fatigue], (value) => Number.isFinite(value)),
  );
  const high = values.length === 0 ? 0 : Math.max(...values);
  return Math.max(20, Math.ceil(high / 20) * 20);
};

/** The path of one daily series through the middle of each day. */
const seriesPath = (
  days: ReadonlyArray<FitnessDailyPoint>,
  pick: (day: FitnessDailyPoint) => number,
  x: (index: number) => number,
  y: (value: number) => number,
): string =>
  Arr.join(
    Arr.map(days, (day, index) => `${index === 0 ? "M" : "L"}${x(index)} ${y(pick(day))}`),
    "",
  );

const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * The daily load as bars over the last six weeks, with the fitness and the
 * fatigue as lines on the same axis (DESIGN.md: bars for a value over time).
 */
const loadChart = <M>(h: Html.H<M>, series: ReadonlyArray<FitnessDailyPoint>) => {
  const days = Arr.takeRight(series, CHART_DAYS);
  const top = chartTop(days);
  const plotWidth = CHART.width - CHART.left - CHART.right;
  const plotHeight = CHART.height - CHART.top - CHART.bottom;
  const slot = plotWidth / Math.max(1, days.length);
  const x = (index: number): number => round(CHART.left + slot * (index + 0.5));
  const barWidth = round(Math.min(MAX_BAR_WIDTH, slot * 0.64));
  const y = (value: number): number =>
    round(CHART.top + plotHeight - (Math.max(0, Math.min(top, value)) / top) * plotHeight);
  const ticks = Arr.makeBy(5, (index) => (top / 4) * index);
  const labelDays = Arr.dedupe([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  const text = (
    tx: number,
    ty: number,
    anchor: "start" | "middle" | "end",
    content: string,
    key: string,
  ) =>
    h.svgText
      .key(key)
      .attrs({
        x: String(tx),
        y: String(ty),
        "text-anchor": anchor,
        fill: palette.muted,
        "font-size": "11",
      })
      .children(content);
  return h.figure.style({ margin: "0" }).children(
    h.figcaption
      .class("rr-legend")
      .children(
        h.span(
          h.span.class("rr-swatch").style({ background: palette.olive, opacity: LOAD_BAR_OPACITY }),
          "Load",
        ),
        h.span(h.span.class("rr-swatch").style({ background: palette.deepOlive }), "Fitness"),
        h.span(h.span.class("rr-swatch").style({ background: palette.deepHeather }), "Fatigue"),
      ),
    h.svg
      .attrs({
        viewBox: `0 0 ${CHART.width} ${CHART.height}`,
        width: String(CHART.width),
        height: String(CHART.height),
        role: "img",
        "aria-label": `Load, fitness and fatigue: last ${days.length} days`,
        "font-family": fontStack("sans"),
      })
      .style({ display: "block", width: "100%", height: "auto", marginTop: "10px" })
      .children(
        Arr.map(ticks, (value) =>
          h.g.key(`tick-${value}`).children(
            h.line.attrs({
              x1: String(CHART.left),
              y1: String(y(value)),
              x2: String(CHART.width - CHART.right),
              y2: String(y(value)),
              stroke: palette.ink,
              "stroke-opacity": value === 0 ? "0.12" : "0.06",
              "shape-rendering": "crispEdges",
            }),
            text(CHART.left - 8, y(value) + 4, "end", String(Math.round(value)), "label"),
          ),
        ),
        h.g.attr("data-series", "load").children(
          Arr.map(days, (day, index) =>
            h.rect.key(day.date).attrs({
              x: String(round(x(index) - barWidth / 2)),
              y: String(y(day.load)),
              width: String(barWidth),
              height: String(round(y(0) - y(day.load))),
              rx: String(Math.min(2, barWidth / 2)),
              fill: palette.olive,
              "fill-opacity": LOAD_BAR_OPACITY,
            }),
          ),
        ),
        days.length === 1 && days[0] !== undefined
          ? h.circle.attrs({
              cx: String(x(0)),
              cy: String(y(days[0].fitness)),
              r: "3",
              fill: palette.deepOlive,
              "data-series": "fitness",
            })
          : h.path.attrs({
              d: seriesPath(days, (day) => day.fitness, x, y),
              fill: "none",
              stroke: palette.deepOlive,
              "stroke-width": "1.8",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "data-series": "fitness",
            }),
        days.length === 1 && days[0] !== undefined
          ? h.circle.attrs({
              cx: String(x(0)),
              cy: String(y(days[0].fatigue)),
              r: "3",
              fill: palette.deepHeather,
              "data-series": "fatigue",
            })
          : h.path.attrs({
              d: seriesPath(days, (day) => day.fatigue, x, y),
              fill: "none",
              stroke: palette.deepHeather,
              "stroke-width": "1.8",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "data-series": "fatigue",
            }),
        Arr.flatMap(labelDays, (index) =>
          Option.match(Arr.get(days, index), {
            onNone: () => [],
            onSome: (day) => [
              text(
                x(index),
                CHART.height - 6,
                index === 0 ? "start" : index === days.length - 1 ? "end" : "middle",
                day.date,
                `date-${day.date}`,
              ),
            ],
          }),
        ),
      ),
  );
};

const report = <M>(h: Html.H<M>, value: FitnessReportDocument) => {
  const latest = Arr.last(value.series);
  const latestOf = (pick: (point: FitnessDailyPoint) => number): number | null =>
    Option.match(latest, { onNone: () => null, onSome: (point) => finite(pick(point)) });
  const recent = Arr.reverse(Arr.takeRight(value.series, RECENT_DAYS));
  const history = Arr.reverse(value.cpHistory);
  return h.div.style({ display: "grid", gap: "16px" }).children(
    h.div.class("rr-hero-grid").children(
      hero(h, "cp", "Critical power", finite(value.latestCpWatts), "W", 0, "power"),
      hero(
        h,
        "fitness",
        "Fitness",
        latestOf((point) => point.fitness),
        "",
        1,
        "fitness",
      ),
      hero(
        h,
        "fatigue",
        "Fatigue",
        latestOf((point) => point.fatigue),
        "",
        1,
        "load",
      ),
      hero(
        h,
        "form",
        "Form",
        latestOf((point) => point.form),
        "",
        1,
        "form",
      ),
    ),
    value.series.length === 0
      ? null
      : h.section
          .class("rr-card", "rr-card-pad")
          .children(
            h.div.class("rr-card-head").children(cardHeading(h, "Load")),
            loadChart(h, value.series),
          ),
    h.section.class("rr-card", "rr-card-pad").children(
      h.div.class("rr-card-head").children(cardHeading(h, "Critical power")),
      history.length === 0
        ? h.p.class("rr-muted").children("No critical power.")
        : h.div.class("rr-table-wrap").children(
            h.table
              .class("rr-table")
              .attr("aria-label", "Critical power")
              .children(
                headRow(h, ["Date", "Leveret CP · W", "Stryd CP · W", "Delta · W"]),
                h.tbody(
                  Arr.map(history, (entry) =>
                    h.tr
                      .key(`${entry.date}-${entry.runId}`)
                      .children(
                        h.td.children(
                          h.a
                            .attr(
                              "href",
                              AppRoute.RunReview.href({ params: { runId: entry.runId } }),
                            )
                            .children(entry.date),
                        ),
                        numberCell(h, numberText(entry.leveretCpWatts), true),
                        numberCell(h, numberText(entry.strydCpWatts)),
                        numberCell(
                          h,
                          signedText(cpDelta(entry.leveretCpWatts, entry.strydCpWatts)),
                        ),
                      ),
                  ),
                ),
              ),
          ),
    ),
    h.section.class("rr-card", "rr-card-pad").children(
      h.div.class("rr-card-head").children(cardHeading(h, "Fitness, fatigue and form")),
      recent.length === 0
        ? h.p.class("rr-muted").children("No load.")
        : h.div.class("rr-table-wrap").children(
            h.table
              .class("rr-table")
              .attr("aria-label", "Fitness, fatigue and form")
              .children(
                headRow(h, ["Date", "Load", "Fitness", "Fatigue", "Form"]),
                h.tbody(
                  Arr.map(recent, (point) =>
                    h.tr
                      .key(point.date)
                      .children(
                        h.td.class("rr-muted").children(point.date),
                        numberCell(h, numberText(point.load, 1)),
                        numberCell(h, numberText(point.fitness, 1), true),
                        numberCell(h, numberText(point.fatigue, 1)),
                        numberCell(h, numberText(point.form, 1)),
                      ),
                  ),
                ),
              ),
          ),
    ),
  );
};

/** The critical power history and the fitness, fatigue and form of the user. */
export const FitnessPage = Html.component({
  name: "FitnessPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fitness: { query: GetFitness, args: ({ props }) => ({ userId: props.userId }) } },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    head: () => [Head.title("Fitness")],
    view: (h) =>
      h.section.class("rr-page").children(
        pageHeading(h, "Fitness"),
        AsyncResult.match(h.queries.fitness, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) => report(h, value),
        }),
      ),
  })
  .pipe(Component.provide(GetFitness.layer));

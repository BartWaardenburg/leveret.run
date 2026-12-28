/**
 * The training load chart of the Fitness page, as in the Paper design: the
 * daily load as bars with the fitness and the fatigue as lines on one axis,
 * the CP tests in ink, and the form as bars in a lane below.
 */
import type { FitnessDailyPoint } from "@leveret/contract/Runs";
import { CONTROL_EDGE, fontStack, palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { finite } from "../../format.ts";
import { dayMonthText } from "../../dateText.ts";
import { isoDayMs, wholeText } from "./data.ts";

/** The layout of the chart in the units of its view box. */
const CHART = {
  width: 1296,
  height: 308,
  left: 60,
  right: 1288,
  loadTop: 32,
  loadBase: 202,
  formZero: 241.6,
  formBottom: 280,
  formTop: 225,
} as const;

/** The pixels of one form unit in the Paper design. */
const FORM_UNIT = 1.6;

/** The share of a day slot that a bar fills. */
const BAR_SHARE = 0.69;

/** The edge of a load bar, in screen pixels at each width. The pale fill alone has too little contrast. */
const BAR_EDGE = 1;

/** The faint ink of the grid lines and of the week lines. */
const GRID = "rgb(31 29 26 / 13%)";
const WEEK_LINE = "rgb(31 29 26 / 10%)";

/** The size of the axis text at the full width. A narrower chart makes it larger in its own units. */
const AXIS_FONT = "11";

/** The baselines of the names of the axis and of the days. */
const LOAD_NAME_Y = "15";
const FORM_NAME_Y = "225";
const DAY_Y = "301";

/** The space between two day labels, and before the label of the last day. */
const DAY_LABEL_SPACE = 56;
const LAST_LABEL_SPACE = 96;

/** The same spaces in a chart that is narrower than `NARROW_CHART` in the styles. */
const NARROW_LABEL_SPACE = 88;
const NARROW_LAST_LABEL_SPACE = 160;
const NARROW_FORM_SPACE = 20;

/** The least space between two form labels, so they do not overlap in a chart of `NARROW_CHART`. */
const MIN_FORM_SPACE = 14;

const round = (value: number): number => Math.round(value * 10) / 10;

/** The first of `steps` that gives at most `count` ticks up to `top`. */
const tickStep = (top: number, count: number, steps: ReadonlyArray<number>): number =>
  Option.getOrElse(
    Arr.findFirst(steps, (step) => top / step <= count),
    () => Option.getOrElse(Arr.last(steps), () => 1),
  );

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/** `true` for an ISO day that is a Monday, in UTC. The epoch day 0 is a Thursday. */
const isMonday = (iso: string): boolean =>
  (((Math.floor(isoDayMs(iso) / DAY_MS) + 3) % 7) + 7) % 7 === 0;

/** The day of the axis as `9 NOV`. */
const axisDay = (iso: string): string => Str.toUpperCase(dayMonthText(iso));

/** The text of an axis label. */
const axisText = <M>(
  h: Html.H<M>,
  key: string,
  attrs: Readonly<Record<string, string>>,
  content: string,
) =>
  h.svgText
    .key(key)
    .attrs({ "font-size": AXIS_FONT, fill: palette.label, ...attrs })
    .children(content);

/**
 * The chart of the days of the window. The axis is a drawing of its own, so
 * it stays in view while the plot scrolls. `tests` holds the days of the CP
 * tests, and `today` the ISO day of the clock or `null`.
 */
export const loadChart = <M>(
  h: Html.H<M>,
  days: ReadonlyArray<FitnessDailyPoint>,
  tests: ReadonlySet<string>,
  today: string | null,
): View.Content<M> => {
  const plot = CHART.right - CHART.left;
  const slot = plot / Math.max(1, days.length);
  const x = (index: number): number => round(CHART.left + slot * (index + 0.5));
  const barWidth = round(slot * BAR_SHARE);
  const top = Math.max(
    1,
    ...Arr.flatMap(days, (day) =>
      Arr.filter([day.load, day.fitness, day.fatigue], (value) => Number.isFinite(value)),
    ),
  );
  const y = (value: number): number =>
    round(
      CHART.loadBase - (Math.max(0, Math.min(top, value)) / top) * (CHART.loadBase - CHART.loadTop),
    );
  const loadStep = tickStep(top, 5, [10, 25, 50, 100, 250, 500]);
  const loadTicks = Arr.filter(
    Arr.makeBy(Math.floor(top / loadStep), (index) => (index + 1) * loadStep),
    (value) => value <= top,
  );
  const forms = Arr.map(days, (day) => finite(day.form) ?? 0);
  const deepest = Math.max(1, ...Arr.map(forms, (form) => -form));
  const highest = Math.max(1, ...forms);
  const formUnit = Math.min(
    FORM_UNIT,
    (CHART.formBottom - CHART.formZero - 2) / deepest,
    (CHART.formZero - CHART.formTop) / highest,
  );
  const formStep = tickStep(deepest, 2, [10, 20, 50, 100, 200]);
  const formTicks = Arr.filter(
    Arr.makeBy(formStep * formUnit < MIN_FORM_SPACE ? 1 : 2, (index) => -(index + 1) * formStep),
    (value) => CHART.formZero - value * formUnit <= CHART.formBottom - 4,
  );
  const isFormTight = formStep * formUnit < NARROW_FORM_SPACE;
  const formY = (value: number): number => round(CHART.formZero - value * formUnit);
  const weekStarts = Arr.filter(
    Arr.map(days, (day, index) => ({ day, index })),
    ({ day }) => isMonday(day.date),
  );
  const labelEvery = Math.max(1, Math.ceil(DAY_LABEL_SPACE / (slot * 7)));
  const isDense = labelEvery * slot * 7 < NARROW_LABEL_SPACE;
  const lastIndex = days.length - 1;
  const lastDay = days[lastIndex];
  const line = (pick: (day: FitnessDailyPoint) => number): string =>
    Arr.join(
      Arr.map(days, (day, index) => `${x(index)},${y(pick(day))}`),
      " ",
    );
  const endDot = (value: number, color: string, series: string) =>
    h.circle.key(`end-${series}`).attrs({
      cx: String(x(lastIndex)),
      cy: String(y(value)),
      r: "3.2",
      fill: color,
      stroke: palette.surface,
      "stroke-width": "1.2",
    });
  const axis = h.svg
    .attrs({
      viewBox: `0 0 ${CHART.left} ${CHART.height}`,
      width: String(CHART.left),
      height: String(CHART.height),
      "aria-hidden": "true",
      "font-family": fontStack("sans"),
    })
    .class("rr-fit-chart-axis")
    .children(
      axisText(
        h,
        "load-name",
        { x: "0", y: LOAD_NAME_Y, "font-weight": "600", "letter-spacing": "0.08em" },
        "LOAD",
      ),
      axisText(
        h,
        "form-name",
        { x: "0", y: FORM_NAME_Y, "font-weight": "600", "letter-spacing": "0.08em" },
        "FORM",
      ),
      Arr.map(loadTicks, (value) =>
        axisText(
          h,
          `load-${value}`,
          { x: "52", y: String(round(y(value) + 4)), "text-anchor": "end" },
          String(value),
        ),
      ),
      Arr.map(formTicks, (value) =>
        axisText(
          h,
          `form-${value}`,
          {
            x: "52",
            y: String(round(formY(value) + 4)),
            "text-anchor": "end",
            ...(isFormTight && value !== -formStep ? { "data-tight": "" } : {}),
          },
          wholeText(value),
        ),
      ),
    );
  const plotted = h.svg
    .attrs({
      viewBox: `${CHART.left} 0 ${CHART.width - CHART.left} ${CHART.height}`,
      width: String(CHART.width - CHART.left),
      height: String(CHART.height),
      role: "img",
      "aria-label": `Training load, fitness, fatigue and form: last ${days.length} days`,
      "font-family": fontStack("sans"),
    })
    .class("rr-fit-chart")
    .children(
      Arr.map(loadTicks, (value) =>
        h.g.key(`load-${value}`).children(
          h.line.attrs({
            x1: String(CHART.left),
            x2: String(CHART.right),
            y1: String(y(value)),
            y2: String(y(value)),
            stroke: GRID,
            "stroke-dasharray": "1 3",
          }),
        ),
      ),
      Arr.map(formTicks, (value) =>
        h.g.key(`form-${value}`).children(
          h.line.attrs({
            x1: String(CHART.left),
            x2: String(CHART.right),
            y1: String(formY(value)),
            y2: String(formY(value)),
            stroke: GRID,
            "stroke-dasharray": "1 3",
          }),
        ),
      ),
      Arr.map(weekStarts, ({ day, index }) =>
        h.line.key(`week-${day.date}`).attrs({
          x1: String(round(x(index) - slot / 2)),
          x2: String(round(x(index) - slot / 2)),
          y1: String(CHART.loadTop),
          y2: String(CHART.formBottom),
          stroke: WEEK_LINE,
          "stroke-width": "0.75",
        }),
      ),
      h.g.attr("data-series", "load").children(
        Arr.flatMap(days, (day, index) =>
          day.load > 0
            ? [
                h.rect.key(day.date).attrs({
                  x: String(round(x(index) - barWidth / 2 + BAR_EDGE / 2)),
                  y: String(round(y(day.load) + BAR_EDGE / 2)),
                  width: String(round(barWidth - BAR_EDGE)),
                  height: String(round(Math.max(0, CHART.loadBase - y(day.load) - BAR_EDGE / 2))),
                  rx: String(Math.min(2, barWidth / 2)),
                  fill: tests.has(day.date) ? palette.ink : palette.line,
                  stroke: tests.has(day.date) ? palette.ink : CONTROL_EDGE,
                  "stroke-width": String(BAR_EDGE),
                  "vector-effect": "non-scaling-stroke",
                  "data-test": tests.has(day.date) ? "true" : undefined,
                }),
              ]
            : [],
        ),
      ),
      h.line.attrs({
        x1: String(CHART.left),
        x2: String(CHART.right),
        y1: String(CHART.loadBase),
        y2: String(CHART.loadBase),
        stroke: palette.border,
      }),
      Arr.flatMap(days, (day, index) =>
        tests.has(day.date) && day.load > 0
          ? [
              h.svgText
                .key(`test-${day.date}`)
                .attrs({
                  x: String(x(index)),
                  y: LOAD_NAME_Y,
                  "text-anchor": "middle",
                  "font-size": AXIS_FONT,
                  "font-weight": "600",
                  "letter-spacing": "0.08em",
                  fill: palette.ink,
                })
                .children("CP TEST"),
            ]
          : [],
      ),
      days.length > 0
        ? [
            h.polyline.key("fatigue").attrs({
              points: line((day) => day.fatigue),
              fill: "none",
              stroke: palette.deepHeather,
              "stroke-width": "1.5",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "data-series": "fatigue",
            }),
            h.polyline.key("fitness").attrs({
              points: line((day) => day.fitness),
              fill: "none",
              stroke: palette.deepOlive,
              "stroke-width": "2.2",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
              "data-series": "fitness",
            }),
          ]
        : [],
      lastDay === undefined
        ? null
        : [
            endDot(lastDay.fitness, palette.deepOlive, "fitness"),
            endDot(lastDay.fatigue, palette.deepHeather, "fatigue"),
          ],
      h.line.attrs({
        x1: String(CHART.left),
        x2: String(CHART.right),
        y1: String(CHART.formZero),
        y2: String(CHART.formZero),
        stroke: palette.label,
        "stroke-width": "0.75",
      }),
      h.g.attr("data-series", "form").children(
        Arr.flatMap(days, (day, index) => {
          const form = forms[index] ?? 0;
          const height = round(Math.abs(form) * formUnit);
          return height === 0
            ? []
            : [
                h.rect.key(day.date).attrs({
                  x: String(round(x(index) - barWidth / 2)),
                  y: String(form < 0 ? CHART.formZero : round(CHART.formZero - height)),
                  width: String(barWidth),
                  height: String(height),
                  rx: String(Math.min(1.5, barWidth / 2)),
                  fill: form < 0 ? palette.ochre : palette.olive,
                }),
              ];
        }),
      ),
      h.line.attrs({
        x1: String(CHART.left),
        x2: String(CHART.right),
        y1: String(CHART.formBottom),
        y2: String(CHART.formBottom),
        stroke: palette.border,
      }),
      slot >= 4
        ? Arr.map(days, (day, index) =>
            h.line.key(`tick-${day.date}`).attrs({
              x1: String(x(index)),
              x2: String(x(index)),
              y1: String(CHART.formBottom),
              y2: "282.5",
              stroke: palette.tick,
              "stroke-width": "0.75",
            }),
          )
        : null,
      Arr.flatMap(weekStarts, ({ day, index }, position) => {
        const at = round(x(index) - slot / 2);
        const isTight =
          at > CHART.right - NARROW_LAST_LABEL_SPACE ||
          (isDense && (position / labelEvery) % 2 === 1);
        return position % labelEvery !== 0 || at > CHART.right - LAST_LABEL_SPACE
          ? []
          : [
              h.line.key(`week-tick-${day.date}`).attrs({
                x1: String(at),
                x2: String(at),
                y1: String(CHART.formBottom),
                y2: "285",
                stroke: palette.label,
                "stroke-width": "0.75",
              }),
              axisText(
                h,
                `week-label-${day.date}`,
                {
                  x: String(round(at + 3)),
                  y: DAY_Y,
                  "letter-spacing": "0.06em",
                  ...(isTight ? { "data-tight": "" } : {}),
                },
                axisDay(day.date),
              ),
            ];
      }),
      lastDay === undefined
        ? null
        : h.svgText
            .key("last-day")
            .attrs({
              x: String(CHART.right),
              y: DAY_Y,
              "text-anchor": "end",
              "font-size": AXIS_FONT,
              "font-weight": "600",
              "letter-spacing": "0.06em",
              fill: palette.ink,
            })
            .children(lastDay.date === today ? "TODAY" : axisDay(lastDay.date)),
    );
  return h.div.class("rr-fit-chart-frame").children(axis, plotted);
};

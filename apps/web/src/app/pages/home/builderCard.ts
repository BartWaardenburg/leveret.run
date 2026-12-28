/** The workout builder of the homepage: the step chart and the step rows of the example workout. */
import { colorValue, palette, stepKindColors } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { clockText } from "../../format.ts";
import { familyBadge } from "../../view.ts";
import {
  COOL_DOWN,
  CP_WATTS,
  PLAN,
  type PlannedStep,
  RECOVERY,
  WARM_UP,
  watts,
  WORK,
  WORKOUT_NAME,
} from "./homeFixture.ts";
import { homeStrip } from "./homeParts.ts";

/** The length, the estimated distance and the load of the workout. */
const FACTS = "48:00, about 10.4 km, load 51";

/** The step chart, in pixels: one minute across and one percent of critical power up. */
const CHART = { width: 812, height: 132, minute: 812 / 48 } as const;

/** The first rep, which the builder has open. */
const OPEN_STEP = 1;

/** The place of each step of the workout on the chart. */
const BLOCKS = Arr.map(
  Arr.zip(
    PLAN,
    Arr.scan(PLAN, 0, (minute, step) => minute + step.minutes),
  ),
  ([step, minute]) => ({
    step,
    x: minute * CHART.minute + 1,
    width: step.minutes * CHART.minute - 2,
    top: CHART.height - step.highPct,
    middle: CHART.height - step.lowPct,
  }),
);

/** The minutes with a label under the chart. */
const MINUTES = [0, 12, 24, 36, 48];

/** A length of the chart as a share of its width. */
const share = (px: number): string => `${((px / CHART.width) * 100).toFixed(3)}%`;

/** A handle of the open step: a white pill with an ink edge. */
const handle = <M>(h: Html.H<M>, x: number, y: number, width: number, height: number) =>
  h.rect.attrs({
    x: (x - width / 2).toFixed(1),
    y: (y - height / 2).toFixed(1),
    width: String(width),
    height: String(height),
    rx: "3",
    fill: palette.surface,
    stroke: palette.ink,
    "stroke-width": "1.4",
  });

/** Each step as a block: its height is the low end of the target, and the pale top is the range. */
const stepChart = <M>(h: Html.H<M>) => {
  const open = BLOCKS[OPEN_STEP];
  const reps = Arr.filter(BLOCKS, ({ step }) => step.kind === "work" || step.kind === "recovery");
  const first = reps[0];
  const last = reps[reps.length - 1];
  return h.div.class("rr-home-chart").children(
    h.svg.attrs({ viewBox: `0 0 ${CHART.width} ${CHART.height}` }).children(
      Arr.map(BLOCKS, ({ step, x, width, top, middle }, index) =>
        h.g.key(String(index)).children(
          h.rect.attrs({
            x: x.toFixed(1),
            y: String(middle),
            width: width.toFixed(1),
            height: String(step.lowPct),
            rx: "3",
            fill: palette[stepKindColors[step.kind]],
          }),
          h.rect.attrs({
            x: x.toFixed(1),
            y: String(top),
            width: width.toFixed(1),
            height: (middle - top).toFixed(1),
            rx: "2",
            fill: palette[stepKindColors[step.kind]],
            "fill-opacity": "0.38",
          }),
        ),
      ),
      h.line.attrs({
        x1: "0",
        x2: String(CHART.width),
        y1: "32",
        y2: "32",
        stroke: palette.ink,
        "stroke-opacity": "0.55",
        "stroke-dasharray": "3 3",
      }),
      open === undefined
        ? null
        : h.g.children(
            h.rect.attrs({
              x: (open.x - 2).toFixed(1),
              y: (open.top - 3).toFixed(1),
              width: (open.width + 4).toFixed(1),
              height: (CHART.height - open.top + 3).toFixed(1),
              rx: "4",
              fill: "none",
              stroke: palette.ink,
              "stroke-width": "1.6",
            }),
            handle(h, open.x + open.width / 2, open.top - 3, 18, 6),
            handle(h, open.x + open.width + 2, open.middle + 44, 6, 18),
          ),
    ),
    first === undefined || last === undefined
      ? null
      : h.div
          .class("rr-home-bracket")
          .style({ left: share(first.x), width: share(last.x + last.width - first.x) })
          .children(h.b("5x")),
    h.span.class("rr-home-cp").children(`CP ${CP_WATTS} W`),
    Arr.map([BLOCKS[0], BLOCKS[BLOCKS.length - 1]], (block) =>
      block === undefined
        ? null
        : h.b
            .key(block.step.name)
            .style({ left: `calc(${share(block.x)} + 9px)` })
            .children(`${block.step.name} ${clockText(block.step.minutes * 60)}`),
    ),
    Arr.map(MINUTES, (minute) =>
      h.small
        .key(String(minute))
        .style({ left: share(minute * CHART.minute) })
        .children(`${minute}\u2032`),
    ),
  );
};

/** The grip of a row: six dots. */
const grip = <M>(h: Html.H<M>) =>
  h.svg
    .attrs({ viewBox: "0 0 20 20", width: "18", height: "18", fill: palette.tick })
    .children(
      Arr.map([6, 10, 14], (cy) =>
        h.g
          .key(String(cy))
          .children(
            h.circle.attrs({ cx: "7.5", cy: String(cy), r: "1.2" }),
            h.circle.attrs({ cx: "12.5", cy: String(cy), r: "1.2" }),
          ),
      ),
    );

/** The chevron of a select. */
const chevron = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 20 20", width: "14", height: "14" }).children(
    h.path.attrs({
      d: "M6 8l4 4 4-4",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );

/** One editable row: the kind, the time, the target in percent, and the target in watts. */
const stepRow = <M>(h: Html.H<M>, step: PlannedStep) => {
  const open = step.kind === "work";
  return h.div
    .key(step.kind)
    .class("rr-home-row")
    .attr("data-open", open ? "true" : undefined)
    .children(
      grip(h),
      h.span
        .class("rr-home-field")
        .children(
          h.i.style({ background: colorValue(stepKindColors[step.kind]) }),
          h.b(step.name),
          chevron(h),
        ),
      h.span
        .class("rr-home-field")
        .attr("data-align", "end")
        .children(h.b(clockText(step.minutes * 60)), h.small("min")),
      h.span.class("rr-home-range").children(
        h.span
          .class("rr-home-field")
          .attr("data-focus", open ? "true" : undefined)
          .children(h.b(String(step.lowPct))),
        "to",
        h.span.class("rr-home-field").children(h.b(String(step.highPct)), h.small("%")),
      ),
      h.strong(String(watts(step.lowPct))),
      h.strong(String(watts(step.highPct))),
      h.span.class("rr-home-row-note").children(open ? "Below CP" : ""),
      icon(h, "trash", 16),
    );
};

/** The workout in the builder of a wide page. */
export const builderCard = <M>(h: Html.H<M>): View.Content<M> =>
  h.div
    .class("rr-card", "rr-home-builder")
    .children(
      h.div
        .class("rr-home-card-head")
        .children(
          h.b(WORKOUT_NAME),
          h.span(FACTS),
          h.span.class("rr-button", "rr-button-quiet").children(icon(h, "copy", 14), "Duplicate"),
          h.span.class("rr-button").children(icon(h, "watch", 14), "Send to Watch"),
        ),
      stepChart(h),
      h.div
        .class("rr-home-rows")
        .children(
          h.div
            .class("rr-home-row", "rr-home-row-head")
            .children(
              h.span(),
              h.span("Kind"),
              h.span("Duration"),
              h.span("Target % CP"),
              h.span("From W"),
              h.span("To W"),
              h.span(),
              h.span(),
            ),
          stepRow(h, WARM_UP),
          h.div
            .class("rr-home-repeat")
            .children(
              h.p.children(
                h.b("Repeat 5x"),
                h.span("Skip the last recovery"),
                h.span("28:00 in the block"),
              ),
              stepRow(h, WORK),
              stepRow(h, RECOVERY),
            ),
          stepRow(h, COOL_DOWN),
          h.p
            .class("rr-home-add")
            .children(
              icon(h, "plus", 14),
              h.b("Add step"),
              h.span("Distance steps resolve at 3:20 /km threshold pace."),
            ),
        ),
    );

/** A target in whole percent or in watts, such as `93 to 98`. */
const rangeText = (low: number, high: number): string =>
  `${Math.floor(low)} to ${Math.floor(high)}`;

/** The workout of a narrow page: the strip and the steps in a table. */
export const workoutCard = <M>(h: Html.H<M>): View.Content<M> =>
  h.div.class("rr-card", "rr-home-plan").children(
    h.div.class("rr-home-plan-head").children(h.b(WORKOUT_NAME), familyBadge(h, "reps")),
    h.p.children(FACTS),
    homeStrip(h, "plan", "narrow", 318),
    h.table.children(
      h.thead(h.tr(h.th("Step"), h.th("Min"), h.th("% CP"), h.th("Power W"))),
      h.tbody(
        Arr.map([WARM_UP, WORK, RECOVERY, COOL_DOWN], (step) =>
          h.tr
            .key(step.kind)
            .attr("data-kind", step.kind)
            .children(
              h.th.children(h.i(), step.kind === "work" ? "Work, 5 x" : step.name),
              h.td(clockText(step.minutes * 60)),
              h.td(rangeText(step.lowPct, step.highPct)),
              h.td(rangeText(watts(step.lowPct), watts(step.highPct))),
            ),
        ),
      ),
    ),
  );

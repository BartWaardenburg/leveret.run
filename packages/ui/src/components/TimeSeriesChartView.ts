import {
  colorValue,
  fontStack,
  numericFeature,
  palette,
  seriesColors,
  typeScale,
} from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { coordinate } from "../geometry/number.ts";
import {
  defaultLaneFrame,
  type LaneGeometry,
  type LaneKind,
  laneUnits,
  timeSeriesLane,
  timeTicks,
} from "../geometry/timeSeries.ts";

const Lane = Schema.Struct({
  kind: Schema.Literals(["power", "heartRate", "pace"]),
  values: Schema.Array(Schema.NullOr(Schema.Finite)),
});

/**
 * The props of the chart: a title, one lane per series, the time between two
 * samples, the step boundaries in seconds from the start, and the seconds that
 * the time axis spans. The axis spans at least the samples, so a view that
 * draws a workout strip above the chart can give both the same time axis.
 */
const TimeSeriesChartProps = Schema.Struct({
  title: Schema.String,
  lanes: Schema.Array(Lane),
  sampleSeconds: Schema.optional(Schema.Finite),
  durationSeconds: Schema.optional(Schema.Finite),
  boundaries: Schema.optional(Schema.Array(Schema.Finite)),
  width: Schema.optional(Schema.Finite),
});

/** The plain name of each lane. */
const laneNames: Readonly<Record<LaneKind, string>> = {
  power: "Power",
  heartRate: "Heart rate",
  pace: "Pace",
};

/** The layout of the chart, in pixels. */
export const chartLayout = {
  left: 48,
  right: 12,
  laneTitle: 18,
  laneHeight: 96,
  laneGap: 16,
  timeAxis: 22,
};

const laneTop = (index: number): number =>
  index * (chartLayout.laneTitle + chartLayout.laneHeight + chartLayout.laneGap) +
  chartLayout.laneTitle;

const label = <M>(
  h: Html.H<M>,
  x: number,
  y: number,
  anchor: "start" | "middle" | "end",
  text: string,
) =>
  h.svgText
    .attrs({
      x: String(x),
      y: String(y),
      "text-anchor": anchor,
      fill: palette.muted,
      "font-size": String(typeScale.xs),
    })
    .children(text);

const LaneView = <M>(h: Html.H<M>, lane: LaneGeometry, index: number) =>
  h.g
    .key(`${lane.kind}-${index}`)
    .attrs({
      transform: `translate(${chartLayout.left} ${laneTop(index)})`,
      "data-lane": lane.kind,
    })
    .children(
      label(h, 0, -6, "start", `${laneNames[lane.kind]} (${laneUnits[lane.kind]})`),
      Arr.map(lane.yTicks, (tick) =>
        h.g.key(String(tick.value)).children(
          h.line.attrs({
            x1: "0",
            y1: String(tick.position),
            x2: String(lane.width),
            y2: String(tick.position),
            stroke: palette.line,
            "stroke-width": "1",
          }),
          label(h, -6, coordinate(tick.position + 4), "end", tick.label),
        ),
      ),
      lane.domain === null
        ? label(h, coordinate(lane.width / 2), coordinate(lane.height / 2), "middle", "No data")
        : h.path.attrs({
            d: lane.path,
            fill: "none",
            stroke: palette[seriesColors[lane.kind]],
            "stroke-width": "1.5",
            "stroke-linejoin": "round",
            "stroke-linecap": "round",
          }),
    );

/** `value` when it is a finite number above zero, otherwise `fallback`. */
const positiveOr = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;

/** The seconds of the time axis: the longest lane, or `requested` when it is longer. */
const axisSeconds = (
  lanes: ReadonlyArray<{ readonly values: ReadonlyArray<unknown> }>,
  sampleSeconds: number,
  requested: number | undefined,
): number =>
  Arr.reduce(lanes, positiveOr(requested, 0), (longest, lane) =>
    Math.max(longest, Math.max(0, lane.values.length - 1) * sampleSeconds),
  );

/**
 * Power, heart rate and pace over time, one lane per series, with a shared
 * time axis. The step boundaries go through all lanes (DESIGN.md).
 */
export const TimeSeriesChartView = Html.component({
  name: "TimeSeriesChartView",
  props: TimeSeriesChartProps,
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const margins = chartLayout.left + chartLayout.right;
    const rawWidth = h.props.width;
    const width = Math.max(
      margins,
      rawWidth !== undefined && Number.isFinite(rawWidth)
        ? rawWidth
        : defaultLaneFrame.width + margins,
    );
    const plotWidth = width - margins;
    const sampleSeconds = positiveOr(h.props.sampleSeconds, 1);
    const duration = axisSeconds(h.props.lanes, sampleSeconds, h.props.durationSeconds);
    const lanes = Arr.map(h.props.lanes, (lane) =>
      timeSeriesLane(
        {
          kind: lane.kind,
          values: lane.values,
          sampleSeconds,
          durationSeconds: duration,
        },
        { ...defaultLaneFrame, width: plotWidth, height: chartLayout.laneHeight },
      ),
    );
    const plotBottom = Math.max(
      0,
      laneTop(lanes.length) - chartLayout.laneTitle - chartLayout.laneGap,
    );
    const height = plotBottom + chartLayout.timeAxis;
    const boundaries = Arr.filter(
      h.props.boundaries ?? [],
      (seconds) => seconds > 0 && seconds < duration,
    );
    return h.figure
      .style({ margin: "0", fontFamily: fontStack("sans"), color: colorValue("ink") })
      .children(
        h.figcaption
          .style({ fontSize: `${typeScale.md}px`, fontWeight: "600" })
          .children(h.props.title),
        h.svg
          .attrs({
            viewBox: `0 0 ${width} ${height}`,
            width: String(width),
            height: String(height),
            role: "img",
            "aria-label": `${h.props.title}: ${Arr.join(
              Arr.map(lanes, (lane) => laneNames[lane.kind]),
              ", ",
            )}`,
            "font-family": fontStack("sans"),
          })
          .style({ fontVariantNumeric: numericFeature })
          .children(
            Arr.map(lanes, (lane, index) => LaneView(h, lane, index)),
            Arr.map(boundaries, (seconds) => {
              const x = String(coordinate(chartLayout.left + (seconds / duration) * plotWidth));
              return h.line.key(`boundary-${seconds}`).attrs({
                x1: x,
                y1: String(chartLayout.laneTitle),
                x2: x,
                y2: String(plotBottom),
                stroke: palette.muted,
                "stroke-width": "1",
                "stroke-dasharray": "2 3",
                "data-boundary": String(seconds),
              });
            }),
            lanes.length === 0
              ? []
              : Arr.map(timeTicks(duration, plotWidth, defaultLaneFrame.xTickCount), (tick) =>
                  h.g
                    .key(`time-${tick.value}`)
                    .children(
                      label(
                        h,
                        coordinate(chartLayout.left + tick.position),
                        plotBottom + 16,
                        "middle",
                        tick.label,
                      ),
                    ),
                ),
          ),
      );
  },
});

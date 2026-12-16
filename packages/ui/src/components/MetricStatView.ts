import { colorValue, fontStack, numericFeature, typeScale } from "@leveret/tokens/tokens";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { clockLabel } from "../geometry/timeSeries.ts";
import { icon, IconName } from "./icons.ts";

/** The props of a metric: its plain name, its value and its unit. */
const MetricStatProps = Schema.Struct({
  label: Schema.String,
  value: Schema.NullOr(Schema.Finite),
  unit: Schema.String,
  /** `clock` shows seconds as `m:ss`, for a pace or a duration. */
  format: Schema.optional(Schema.Literals(["number", "clock"])),
  decimals: Schema.optional(Schema.Finite),
  /** The icon before the name. */
  icon: Schema.optional(IconName),
  /** `lg` is the size of a header readout, `md` the size of a row of readouts. */
  size: Schema.optional(Schema.Literals(["md", "lg"])),
});

/** The font size of the number of each readout size, in pixels. */
const VALUE_SIZE: Readonly<Record<"md" | "lg", number>> = { md: typeScale.xl, lg: typeScale.xxl };

/** The text of a missing value. */
export const MISSING_VALUE = "-";

/** The text of a metric value. A missing or non-finite value shows `-`. */
export const metricText = (
  value: number | null,
  format: "number" | "clock",
  decimals: number,
): string => {
  if (value === null || !Number.isFinite(value)) {
    return MISSING_VALUE;
  }
  return format === "clock"
    ? clockLabel(value)
    : value.toFixed(Math.min(20, Math.max(0, Math.round(decimals))));
};

/**
 * One metric readout: an icon and the name, the number in Source Serif 4
 * with tabular figures, and the unit next to the number (DESIGN.md).
 */
export const MetricStatView = Html.component({
  name: "MetricStatView",
  props: MetricStatProps,
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div
      .attr("role", "group")
      .attr("aria-label", h.props.label)
      .style({ display: "grid", gap: "6px", fontFamily: fontStack("sans") })
      .children(
        h.span
          .class("rr-kpi-label")
          .style({ color: colorValue("ink"), fontSize: `${typeScale.sm}px`, fontWeight: "600" })
          .children(h.props.icon === undefined ? null : icon(h, h.props.icon, 15), h.props.label),
        h.span.style({ color: colorValue("ink"), whiteSpace: "nowrap" }).children(
          h.span
            .class("rr-kpi-value")
            .attr("data-metric-value", "")
            .style({
              fontFamily: fontStack("serif"),
              fontSize: `${VALUE_SIZE[h.props.size ?? "md"]}px`,
              fontVariantNumeric: numericFeature,
            })
            .children(metricText(h.props.value, h.props.format ?? "number", h.props.decimals ?? 0)),
          " ",
          h.span.class("rr-kpi-unit").children(h.props.unit),
        ),
      ),
});

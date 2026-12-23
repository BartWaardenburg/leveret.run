import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import {
  defaultSignatureFrame,
  runSignature,
  SIGNATURE_LENGTH,
  type SignatureBar,
} from "../geometry/runSignature.ts";

const Series = Schema.Array(Schema.NullOr(Schema.Finite));

/**
 * The props of the run signature: two normalised series of 64 values, the
 * name that tells its facts, the size, and the number of bars. With fewer
 * than 64 bars each bar shows the mean of its share of the values.
 */
const RunSignatureProps = Schema.Struct({
  pace: Series,
  heartRate: Series,
  label: Schema.String,
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
  bars: Schema.optional(Schema.Int),
});

/** The share of a slot that a bar fills, as in the run row of the Paper design. */
const BAR_SHARE = 0.6;

/** The corner radius of a bar, in pixels. */
const BAR_RADIUS = 1;

/** The mean of the values of a series that fall in each of `count` equal slots. */
const resample = (
  values: ReadonlyArray<number | null>,
  count: number,
): ReadonlyArray<number | null> =>
  Arr.makeBy(count, (slot) => {
    const from = Math.floor((slot * SIGNATURE_LENGTH) / count);
    const to = Math.max(from + 1, Math.floor(((slot + 1) * SIGNATURE_LENGTH) / count));
    const present = Arr.filter(
      Arr.map(Arr.range(from, to - 1), (index) => values[index] ?? null),
      (value): value is number => value !== null && Number.isFinite(value),
    );
    return present.length === 0
      ? null
      : Arr.reduce(present, 0, (sum, value) => sum + value) / present.length;
  });

const bar = <M>(h: Html.H<M>, item: SignatureBar, fill: string, side: string) =>
  h.rect.key(`${side}-${item.index}`).attrs({
    x: String(item.x),
    y: String(item.y),
    width: String(item.width),
    height: String(item.height),
    rx: String(BAR_RADIUS),
    fill,
  });

/**
 * The identity of a run: olive bars for pace above the line, heather bars
 * for heart rate below it (DESIGN.md). The geometry lays out 64 slots, so a
 * signature with fewer bars lays them out on a wider frame and scales the
 * drawing back to the given width.
 */
export const RunSignatureView = Html.component({
  name: "RunSignatureView",
  props: RunSignatureProps,
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const width = h.props.width ?? defaultSignatureFrame.width;
    const height = h.props.height ?? defaultSignatureFrame.height;
    const count = Math.min(SIGNATURE_LENGTH, Math.max(1, h.props.bars ?? SIGNATURE_LENGTH));
    const slot = width / count;
    const geometry = runSignature(
      {
        pace: count === SIGNATURE_LENGTH ? h.props.pace : resample(h.props.pace, count),
        heartRate:
          count === SIGNATURE_LENGTH ? h.props.heartRate : resample(h.props.heartRate, count),
      },
      {
        ...defaultSignatureFrame,
        width: slot * SIGNATURE_LENGTH,
        height,
        barGap: slot * (1 - BAR_SHARE),
      },
    );
    return h.svg
      .attrs({
        viewBox: `0 0 ${width} ${height}`,
        width: String(width),
        height: String(height),
        role: "img",
        "aria-label": h.props.label,
      })
      .children(
        h.line.attrs({
          x1: "0",
          y1: String(geometry.baseline),
          x2: String(width),
          y2: String(geometry.baseline),
          stroke: palette.border,
          "stroke-width": "1",
        }),
        h.g
          .attrs({
            "data-series": "pace",
            transform: `translate(${(slot * (1 - BAR_SHARE)) / 2} 0)`,
          })
          .children(Arr.map(geometry.pace, (item) => bar(h, item, palette.olive, "pace"))),
        h.g
          .attrs({
            "data-series": "heartRate",
            transform: `translate(${(slot * (1 - BAR_SHARE)) / 2} 0)`,
          })
          .children(
            Arr.map(geometry.heartRate, (item) => bar(h, item, palette.heather, "heartRate")),
          ),
      );
  },
});

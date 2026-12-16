import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import {
  defaultSignatureFrame,
  runSignature,
  type SignatureBar,
} from "../geometry/runSignature.ts";

const Series = Schema.Array(Schema.NullOr(Schema.Finite));

/** The props of the run signature: two normalised series of 64 values. */
const RunSignatureProps = Schema.Struct({
  pace: Series,
  heartRate: Series,
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
});

const bar = <M>(h: Html.H<M>, item: SignatureBar, fill: string, side: string) =>
  h.rect.key(`${side}-${item.index}`).attrs({
    x: String(item.x),
    y: String(item.y),
    width: String(item.width),
    height: String(item.height),
    fill,
    "shape-rendering": "crispEdges",
  });

/**
 * The identity of a run: olive bars for pace above the line, heather bars
 * for heart rate below it (DESIGN.md).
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
    const geometry = runSignature(
      { pace: h.props.pace, heartRate: h.props.heartRate },
      {
        ...defaultSignatureFrame,
        width: h.props.width ?? defaultSignatureFrame.width,
        height: h.props.height ?? defaultSignatureFrame.height,
      },
    );
    return h.svg
      .attrs({
        viewBox: `0 0 ${geometry.width} ${geometry.height}`,
        width: String(geometry.width),
        height: String(geometry.height),
        role: "img",
        "aria-label": "Run signature: pace above the line, heart rate below",
      })
      .children(
        h.line.attrs({
          x1: "0",
          y1: String(geometry.baseline),
          x2: String(geometry.width),
          y2: String(geometry.baseline),
          stroke: palette.muted,
          "stroke-opacity": "0.45",
          "stroke-width": "1",
          "shape-rendering": "crispEdges",
        }),
        h.g
          .attr("data-series", "pace")
          .children(Arr.map(geometry.pace, (item) => bar(h, item, palette.olive, "pace"))),
        h.g
          .attr("data-series", "heartRate")
          .children(
            Arr.map(geometry.heartRate, (item) => bar(h, item, palette.heather, "heartRate")),
          ),
      );
  },
});

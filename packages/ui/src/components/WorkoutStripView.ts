import { palette, stepKindColors } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { clockLabel } from "../geometry/timeSeries.ts";
import { defaultStripFrame, workoutStrip } from "../geometry/workoutStrip.ts";

/** The step kinds, as in `StepKind` of the contract. */
const StepKind = Schema.Literals(["warmUp", "work", "recovery", "coolDown"]);

/** The props of the strip: the steps with their durations in seconds. */
const WorkoutStripProps = Schema.Struct({
  steps: Schema.Array(Schema.Struct({ kind: StepKind, seconds: Schema.Finite })),
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
});

/**
 * A workout as blocks on a time axis: warm-up, work, recovery and cool-down
 * (DESIGN.md). The width of a block is its duration.
 */
export const WorkoutStripView = Html.component({
  name: "WorkoutStripView",
  props: WorkoutStripProps,
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const geometry = workoutStrip(h.props.steps, {
      ...defaultStripFrame,
      width: h.props.width ?? defaultStripFrame.width,
      height: h.props.height ?? defaultStripFrame.height,
    });
    return h.svg
      .attrs({
        viewBox: `0 0 ${geometry.width} ${geometry.height}`,
        width: String(geometry.width),
        height: String(geometry.height),
        role: "img",
        "aria-label": `Workout strip: ${geometry.blocks.length} steps, ${clockLabel(geometry.totalSeconds)}`,
      })
      .children(
        geometry.blocks.length === 0
          ? h.rect.attrs({
              x: "0",
              y: "0",
              width: String(geometry.width),
              height: String(geometry.height),
              fill: "none",
              stroke: palette.line,
              "stroke-width": "1",
            })
          : Arr.map(geometry.blocks, (block) =>
              h.rect.key(String(block.step)).attrs({
                x: String(block.x),
                y: "0",
                width: String(block.width),
                height: String(geometry.height),
                fill: palette[stepKindColors[block.kind]],
                "data-kind": block.kind,
              }),
            ),
      );
  },
});

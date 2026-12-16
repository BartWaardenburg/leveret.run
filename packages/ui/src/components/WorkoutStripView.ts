import { fontStack, palette, stepKindColors, stepKindTextColors } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Html } from "effect/ui/html";
import { coordinate } from "../geometry/number.ts";
import { clockLabel } from "../geometry/timeSeries.ts";
import { defaultStripFrame, type StripBlock, workoutStrip } from "../geometry/workoutStrip.ts";

/** The step kinds, as in `StepKind` of the contract. */
const StepKind = Schema.Literals(["warmUp", "work", "recovery", "coolDown"]);

/**
 * One step of the strip: its kind, its duration in seconds, and an optional
 * name and detail (such as the average power) that the block shows when it
 * is wide enough.
 */
const StripStep = Schema.Struct({
  kind: StepKind,
  seconds: Schema.Finite,
  label: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});

type StripStep = typeof StripStep.Type;

/** The props of the strip: the steps with their durations in seconds. */
const WorkoutStripProps = Schema.Struct({
  steps: Schema.Array(StripStep),
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
});

/** The font size of a block label, in pixels. */
const LABEL_SIZE = 11;

/** The width that one character of a block label needs, in pixels. */
const CHARACTER_WIDTH = 6.5;

/** The corner radius of a block, in pixels. */
const BLOCK_RADIUS = 4;

/** The space on each side of a block label, in pixels. */
const LABEL_PADDING = 6;

/** The lowest block that shows a second line with the detail, in pixels. */
const TWO_LINE_HEIGHT = 34;

/** `true` when `text` fits in a block of `width` pixels. */
const fits = (text: string, width: number): boolean =>
  text.length * CHARACTER_WIDTH + 2 * LABEL_PADDING <= width;

/** The text lines that a block shows: none, the name, or the name and the detail. */
export const blockLines = (
  step: Pick<StripStep, "label" | "detail">,
  width: number,
  height: number,
): ReadonlyArray<string> => {
  const label = step.label ?? "";
  if (label === "" || !fits(label, width)) {
    return [];
  }
  const detail = step.detail ?? "";
  return detail !== "" && height >= TWO_LINE_HEIGHT && fits(detail, width)
    ? [label, detail]
    : [label];
};

const blockText = <M>(
  h: Html.H<M>,
  block: StripBlock,
  lines: ReadonlyArray<string>,
  height: number,
) => {
  const centre = coordinate(block.x + block.width / 2);
  const first = lines.length === 2 ? height / 2 - 2 : height / 2 + LABEL_SIZE / 3;
  return h.svgText
    .key(`label-${block.step}`)
    .attrs({
      x: String(centre),
      y: String(coordinate(first)),
      "text-anchor": "middle",
      fill: palette[stepKindTextColors[block.kind]],
      "font-size": String(LABEL_SIZE),
      "font-weight": "600",
      "font-family": fontStack("sans"),
      "aria-hidden": "true",
    })
    .children(
      Arr.map(lines, (line, index) =>
        h.tspan
          .key(String(index))
          .attrs({
            x: String(centre),
            dy: index === 0 ? "0" : String(LABEL_SIZE + 2),
            "font-weight": index === 0 ? "600" : "400",
            "fill-opacity": index === 0 ? undefined : "0.82",
          })
          .children(line),
      ),
    );
};

/**
 * A workout as blocks on a time axis: warm-up, work, recovery and cool-down
 * (DESIGN.md). The width of a block is its duration. A wide block shows the
 * name of its step and, when the strip is tall enough, its detail.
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
    const labels = Arr.flatMap(geometry.blocks, (block) => {
      const lines = Option.match(Arr.get(h.props.steps, block.step), {
        onNone: () => [],
        onSome: (step) => blockLines(step, block.width, geometry.height),
      });
      return lines.length === 0 ? [] : [blockText(h, block, lines, geometry.height)];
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
              rx: String(BLOCK_RADIUS),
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
                rx: String(Math.min(BLOCK_RADIUS, block.width / 2)),
                fill: palette[stepKindColors[block.kind]],
                "data-kind": block.kind,
              }),
            ),
        labels,
      );
  },
});

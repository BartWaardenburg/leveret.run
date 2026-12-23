/** The small strip of a workout: the catalogue and the week draw it. */
import type { Workout } from "@leveret/contract/Workout";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { type PlannedBlock, plannedBlocks } from "./workoutCatalogue.ts";

/** The colour of a step block by its kind. Work above CP takes deep heather. */
export const blockColor = (block: Pick<PlannedBlock, "kind" | "lowPct" | "highPct">): string => {
  switch (block.kind) {
    case "warm-up":
      return palette.wheat;
    case "recovery":
      return palette.tick;
    case "cool-down":
      return palette.heather;
    case "work":
      return (blockMiddle(block) ?? 0) > 100 ? palette.deepHeather : palette.deepOlive;
  }
};

/** The middle of the target band of a block, in percent of CP, or `null` without a band. */
const blockMiddle = (block: Pick<PlannedBlock, "lowPct" | "highPct">): number | null =>
  block.lowPct === null || block.highPct === null ? null : (block.lowPct + block.highPct) / 2;

/** The height of a block without a power target, in percent of CP. */
export const OPEN_PCT = 50;

/** The size of the strip of a workout, in pixels. CSS scales it to its box. */
const MINI = { width: 428, height: 34, gap: 1.2, pxPerPct: 0.262 };

/** The strip of a workout: a block per step, as high as its target, under a dashed CP line. A target in watts needs `cpWatts` for its height. */
export const miniStrip = <M>(
  h: Html.H<M>,
  base: Workout,
  cpWatts?: number,
): Html.SvgElement<M, never, SVGSVGElement, "svg"> => {
  const blocks = plannedBlocks(base, cpWatts === undefined ? {} : { cpWatts });
  const total = Arr.reduce(blocks, 0, (sum, block) => sum + block.seconds);
  const usable = MINI.width - MINI.gap * (blocks.length + 1);
  let x = MINI.gap / 2;
  const rects = Arr.map(blocks, (block, index) => {
    const width = total > 0 ? (block.seconds / total) * usable : 0;
    const height = Math.min(MINI.height - 2, (blockMiddle(block) ?? OPEN_PCT) * MINI.pxPerPct);
    const rect = h.rect.key(String(index)).attrs({
      x: x.toFixed(1),
      y: (MINI.height - height).toFixed(1),
      width: width.toFixed(1),
      height: height.toFixed(1),
      rx: "1.5",
      fill: blockColor(block),
    });
    x += width + MINI.gap;
    return rect;
  });
  const cpY = (MINI.height - 100 * MINI.pxPerPct).toFixed(1);
  return h.svg
    .class("rr-prep-mini")
    .attrs({
      viewBox: `0 0 ${MINI.width} ${MINI.height}`,
      width: String(MINI.width),
      height: String(MINI.height),
      "aria-hidden": "true",
    })
    .children(
      h.line.attrs({
        x1: "0",
        x2: String(MINI.width),
        y1: "33.5",
        y2: "33.5",
        stroke: palette.border,
      }),
      ...rects,
      h.line.attrs({
        x1: "0",
        x2: String(MINI.width),
        y1: cpY,
        y2: cpY,
        stroke: "#1F1D1A59",
        "stroke-dasharray": "2 3",
      }),
    );
};

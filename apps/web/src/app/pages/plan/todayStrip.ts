/** The strip of the workout of today: a segment per step, as wide as its time. */
import type { Workout } from "@leveret/contract/Workout";
import { palette } from "@leveret/tokens/tokens";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { blockColor } from "../../miniStrip.ts";
import { ariaFlag } from "../../view.ts";
import { type PlannedBlock, plannedBlocks } from "../../workoutCatalogue.ts";

/** The text of a segment: the round of a work step, the name and the length of a step around the work, or nothing. */
const segmentText = ({ kind, name, end }: PlannedBlock, workBefore: number): string => {
  switch (kind) {
    case "work":
      return String(workBefore + 1);
    case "recovery":
      return "";
    default:
      return `${name} ${end}`;
  }
};

/** The number of segments above which a strip has no gaps. The gaps of more segments fill a narrow card. */
const MAX_SPACED_SEGMENTS = 24;

/** The strip, which the table of the steps repeats for assistive technology. CSS hides a text that is wider than its segment. */
export const todayStrip = <M>(
  h: Html.H<M>,
  workout: Workout,
  { unit, cpWatts }: { readonly unit: DistanceUnit; readonly cpWatts: number | null },
): View.Content<M> => {
  const blocks = plannedBlocks(workout, cpWatts === null ? { unit } : { unit, cpWatts });
  return h.div
    .class("rr-today-strip")
    .attrs({
      "aria-hidden": "true",
      "data-dense": ariaFlag(blocks.length > MAX_SPACED_SEGMENTS),
    })
    .children(
      Arr.map(blocks, (block, index) => {
        const text = segmentText(
          block,
          Arr.filter(Arr.take(blocks, index), ({ kind }) => kind === "work").length,
        );
        return h.i
          .key(String(index))
          .attr("data-kind", block.kind)
          .style({
            background: block.kind === "recovery" ? palette.line : blockColor(block),
            flexGrow: String(block.seconds),
          })
          .children(text === "" ? null : h.span(text));
      }),
    );
};

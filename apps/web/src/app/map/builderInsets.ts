/** The tools over the map of the route builder. The client passes `builderInsets` to the map entry, because a module in both bundles makes a third file. */
import type { MapInsets } from "./mapInsets.ts";

/** The width of the route builder map below which its tools stand on top of each other. `builderStyle.ts` has the same width. */
export const BUILDER_STACK_PX = 950;

/** The buttons, and the tools at the foot of the route builder map with the status as the highest one. */
export const builderInsets = (width: number): MapInsets => ({
  top: 0,
  right: 46,
  bottom: width <= BUILDER_STACK_PX ? 154 : 72,
});

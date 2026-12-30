/** The parts of a live map that the lens, the buttons and the docked lane cover, in pixels from each edge. */
export interface MapInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A map that keeps nothing free. */
export const NO_INSETS: MapInsets = { top: 0, right: 0, bottom: 0 };

/** The lens picker with its legend, and the column of buttons. */
const INLINE_INSETS: MapInsets = { top: 80, right: 46, bottom: 0 };

/** The lens picker, the buttons and the docked lane, each 16 pixels from its edge. */
const EXPANDED_INSETS: MapInsets = { top: 84, right: 50, bottom: 172 };

/** The width of the route builder map below which its tools stand on top of each other. `builderStyle.ts` has the same width. */
export const BUILDER_STACK_PX = 950;

/** The buttons, and the tools at the foot of the route builder map with the status as the highest one. */
export const builderInsets = (width: number): MapInsets => ({
  top: 0,
  right: 46,
  bottom: width <= BUILDER_STACK_PX ? 154 : 72,
});

/** The insets of a map. `mapCss.ts` sets the sizes that they follow. */
export const insetsOf = (editable: boolean, expanded: boolean): MapInsets =>
  editable ? NO_INSETS : expanded ? EXPANDED_INSETS : INLINE_INSETS;

/** The move that brings a coordinate inside `[low, high]`, or to the middle when the range is empty. */
export const intoRange = (value: number, low: number, high: number): number =>
  low > high
    ? value - (low + high) / 2
    : value < low
      ? value - low
      : value > high
        ? value - high
        : 0;

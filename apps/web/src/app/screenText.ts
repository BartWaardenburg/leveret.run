/** The smallest chart text on a phone, in pixels on the screen. */
const SCREEN_TEXT_PX = 11;

/**
 * The CSS `font-size` that gives the text of a drawing 11 px on the screen
 * when CSS scales the drawing down. `width` is the width of its view box, and
 * the parent of the drawing must be an inline-size container. The tangent of
 * the arctangent divides the two lengths, because CSS `calc` cannot.
 */
export const screenText = (width: number): string =>
  `calc(${SCREEN_TEXT_PX}px * max(1, tan(atan2(${width}px, 100cqi))))`;

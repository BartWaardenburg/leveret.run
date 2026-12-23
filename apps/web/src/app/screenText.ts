/** The smallest chart text, in pixels on the screen. */
const SCREEN_TEXT_PX = 11;

/**
 * The CSS `font-size` that gives the text of a drawing 11 px on the screen
 * when CSS scales the drawing up or down. `width` is the width of its view
 * box, and `shown` is its width on the screen: by default the width of its
 * parent, which must be an inline-size container. The tangent of the
 * arctangent divides the two lengths, because CSS `calc` cannot.
 */
export const screenText = (width: number, shown = "100cqi"): string =>
  `calc(${SCREEN_TEXT_PX}px * tan(atan2(${width}px, ${shown})))`;

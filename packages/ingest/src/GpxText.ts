/**
 * Checks on the text of a GPX file. This module imports no parser, so the
 * browser can use it without the FIT code.
 */

/** The text of a GPX file that ends before its last element. */
export const GPX_CUT_OFF = "The GPX file is incomplete. Export it again.";

/**
 * `true` when the text opens the root element of a GPX file and does not close
 * it. The parsers collect points by pattern, so half a file would else read
 * as a shorter route or a shorter run.
 */
export const isCutOffGpx = (xml: string): boolean =>
  /<(?:[\w-]+:)?gpx\b/u.test(xml) && !/<\/(?:[\w-]+:)?gpx\s*>/u.test(xml);

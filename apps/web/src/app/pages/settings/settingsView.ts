/**
 * View functions that the cards of the settings share: the card title, the
 * segmented control, and the small glyphs of the Paper settings design. The classes come from `setupStyle`.
 */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { NO_PASSKEY } from "../../passkeys.ts";
import { ariaFlag } from "../../view.ts";

/** A div element of a view. */
type Div<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** The title of a settings card: 16 px Figtree in ink. */
export const settingsTitle = <M>(
  h: Html.H<M>,
  title: string,
): Html.Element<M, never, Html.Events, HTMLHeadingElement, "h2"> =>
  h.h2.class("rr-set-title").children(title);

/** A 16 px line glyph on a 20 px grid. */
export const glyph = <M>(
  h: Html.H<M>,
  paths: ReadonlyArray<string>,
  size = 16,
): Html.SvgElement<M, never, SVGSVGElement, "svg"> =>
  h.svg
    .attrs({
      viewBox: "0 0 20 20",
      width: String(size),
      height: String(size),
      "aria-hidden": "true",
    })
    .children(
      Arr.map(paths, (d) =>
        h.path.key(d).attrs({
          d,
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      ),
    );

/** One option of a segmented control. */
interface SegmentOption {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
}

/**
 * A segmented control: a group of toggle buttons on a well track. A `row`
 * control has the fixed width of a setting row, a `fit` control takes the
 * width of its labels.
 */
export const segmented = <M>(
  h: Html.H<M>,
  name: string,
  options: ReadonlyArray<SegmentOption>,
  choose: (index: number) => M,
  width: "row" | "fit",
): Div<M> =>
  h.div
    .class("rr-set-seg")
    .attrs({ role: "group", "aria-label": name, "data-width": width })
    .children(
      Arr.map(options, (option, index) =>
        h.button
          .key(option.label)
          .attrs({ type: "button", "aria-pressed": ariaFlag(option.selected) })
          .disabled(option.disabled)
          .on("click", choose(index))
          .children(option.label),
      ),
    );

/**
 * The status line of a card. It stays in the page while it is empty, because a
 * screen reader only reads a change of a status that it knows.
 */
export const statusNotice = <M>(
  h: Html.H<M>,
  text: string,
): Html.Element<M, never, Html.Events, HTMLParagraphElement, "p"> =>
  h.p.attr("role", "status").class("rr-set-notice").children(text);

/** The status line that tells that a passkey check gave no passkey. */
export const passkeyNotice = <M>(
  h: Html.H<M>,
  shown: boolean,
): Html.Element<M, never, Html.Events, HTMLParagraphElement, "p"> =>
  statusNotice(h, shown ? NO_PASSKEY : "");

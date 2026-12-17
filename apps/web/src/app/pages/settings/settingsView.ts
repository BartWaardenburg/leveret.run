/**
 * View functions that the cards of the settings share: the card title, the
 * segmented control, and the small glyphs of the Paper settings design. The classes come from `setupStyle`.
 */
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import { ariaFlag } from "../../view.ts";

/** A div element of a view. */
type Div<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** An svg element of a view. */
type Svg<M> = Html.SvgElement<M, never, SVGSVGElement, "svg">;

/** The title of a settings card: 16 px Figtree in ink. */
export const settingsTitle = <M>(
  h: Html.H<M>,
  title: string,
): Html.Element<M, never, Html.Events, HTMLHeadingElement, "h2"> =>
  h.h2.class("rr-set-title").children(title);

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

/** The clock glyph of a policy note. */
export const clockGlyph = <M>(h: Html.H<M>): Svg<M> =>
  h.svg.attrs({ viewBox: "0 0 20 20", width: "14", height: "14", "aria-hidden": "true" }).children(
    h.circle.attrs({
      cx: "10",
      cy: "10",
      r: "7.5",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
    }),
    h.path.attrs({
      d: "M10 6v4.5l3 1.8",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
    }),
  );

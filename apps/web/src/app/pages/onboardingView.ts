/**
 * View functions that the onboarding pages share: the step card, the Paper
 * emblems, and the option card. The classes come from `setupStyle`.
 */
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

type H<M> = Html.H<M>;

/** An svg element of a view. */
type Svg<M> = Html.SvgElement<M, never, SVGSVGElement, "svg">;

/** An article element of a view. */
type Article<M> = Html.Element<M, never, Html.Events, HTMLElement, "article">;

/** An anchor element of a view. */
type Anchor<M> = Html.Element<M, never, Html.Events, HTMLAnchorElement, "a">;

/** What a slot of a step card holds: text, one node, or a list of nodes. */
type Slot<M> = string | View.Content<M> | ReadonlyArray<View.Content<M> | string | null> | null;

/** The number of steps of the onboarding. */
const STEP_COUNT = 3;

/** The props of one onboarding step card. */
interface StepCardProps<M> {
  readonly step: number;
  /** The level of the title: `h1` when the card is the whole page. */
  readonly heading: "h1" | "h2";
  readonly state: "todo" | "done";
  readonly emblem: Slot<M>;
  readonly title: string;
  readonly sentence: Slot<M>;
  readonly body: Slot<M>;
  readonly foot: Slot<M>;
}

/**
 * One card of the onboarding as in the Paper design: the step label with
 * three progress segments, an emblem, a serif title, one sentence, the
 * action, and a foot line at the bottom of the card.
 */
export const stepCard = <M>(h: H<M>, props: StepCardProps<M>): Article<M> =>
  h.article
    .key(String(props.step))
    .class("rr-onb-card")
    .attrs({ "data-state": props.state, "aria-labelledby": `step-${props.step}` })
    .children(
      h.div.class("rr-onb-progress").children(
        h.span(`Step ${props.step} of ${STEP_COUNT}`),
        h.span
          .class("rr-onb-segments")
          .attr("aria-hidden", "true")
          .children(
            Arr.makeBy(STEP_COUNT, (index) =>
              h.span.key(String(index)).attr("data-on", index < props.step ? "true" : "false"),
            ),
          ),
      ),
      h.div
        .class("rr-onb-intro")
        .children(
          h.span.class("rr-onb-emblem").attr("aria-hidden", "true").children(props.emblem),
          (props.heading === "h1" ? h.h1 : h.h2)
            .attr("id", `step-${props.step}`)
            .children(props.title),
          h.p(props.sentence),
        ),
      h.div.class("rr-onb-action").children(props.body),
      h.p.class("rr-onb-foot").children(props.foot),
    );

/** The sync emblem of the second step: two arcs with arrow heads. */
export const syncEmblem = <M>(h: H<M>): Svg<M> =>
  h.svg.attrs({ viewBox: "0 0 48 48", width: "48", height: "48", "aria-hidden": "true" }).children(
    h.path.class("rr-onb-olive").attrs({
      d: "M40 24a16 16 0 0 1-27.6 11M8 24a16 16 0 0 1 27.6-11",
      fill: "none",
      "stroke-width": "3",
      "stroke-linecap": "round",
    }),
    h.path.class("rr-onb-deep").attrs({
      d: "M36.5 4.5v9H27.5M11.5 43.5v-9h9",
      fill: "none",
      "stroke-width": "3",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );

/** The Watch emblem of the third step. */
export const watchEmblem = <M>(h: H<M>): Svg<M> =>
  h.svg.attrs({ viewBox: "0 0 48 48", width: "48", height: "48", "aria-hidden": "true" }).children(
    h.path.class("rr-onb-olive").attrs({
      d: "M17.5 11.5V5.5h13v6M17.5 36.5v6h13v-6",
      fill: "none",
      "stroke-width": "3",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
    h.rect.class("rr-onb-deep").attrs({
      x: "12.5",
      y: "11.5",
      width: "23",
      height: "25",
      rx: "7.5",
      fill: "none",
      "stroke-width": "3",
    }),
    h.path.class("rr-onb-deep").attrs({
      d: "M38.5 20v5",
      fill: "none",
      "stroke-width": "3",
      "stroke-linecap": "round",
    }),
  );

/** The Face ID glyph of the note below the sign-in button. */
export const faceGlyph = <M>(h: H<M>): Svg<M> =>
  h.svg.attrs({ viewBox: "0 0 44 44", width: "16", height: "16", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M4 13V9a5 5 0 0 1 5-5h4M31 4h4a5 5 0 0 1 5 5v4M40 31v4a5 5 0 0 1-5 5h-4M13 40H9a5 5 0 0 1-5-5v-4",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "3.4",
      "stroke-linecap": "round",
    }),
    h.path.attrs({
      d: "M15 16v3M29 16v3M22 16v8h-2M16 30c3.5 3 8.5 3 12 0",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "3.4",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );

/** The chevron at the end of an option card. */
const chevron = <M>(h: H<M>): Svg<M> =>
  h.svg.attrs({ viewBox: "0 0 20 20", width: "20", height: "20", "aria-hidden": "true" }).children(
    h.path.attrs({
      d: "M7.5 4.5 13 10l-5.5 5.5",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
  );

/**
 * An option card of the onboarding: a tile, a title, one line, and a
 * chevron. The title names the link and the line describes it.
 */
export const optionCard = <M>(
  h: H<M>,
  href: string,
  tile: View.Content<M>,
  title: string,
  detail: string,
): Anchor<M> => {
  const titleId = `option-${Str.replace(/[^a-z]+/gu, "-")(href)}-title`;
  const detailId = `option-${Str.replace(/[^a-z]+/gu, "-")(href)}-detail`;
  return h.a
    .class("rr-onb-option")
    .attrs({ href, "aria-labelledby": titleId, "aria-describedby": detailId })
    .children(
      h.span.class("rr-onb-tile").attr("aria-hidden", "true").children(tile),
      h.span
        .class("rr-onb-option-copy")
        .children(
          h.b.attr("id", titleId).children(title),
          h.span.attr("id", detailId).children(detail),
        ),
      h.span.class("rr-onb-chevron").children(chevron(h)),
    );
};

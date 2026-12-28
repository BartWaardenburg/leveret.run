/** The parts that the sections of the homepage share. */
import type { StepKind } from "@leveret/tokens/tokens";
import { WorkoutStripView } from "@leveret/ui/components/WorkoutStripView";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { PLAN } from "./homeFixture.ts";

type Div<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/**
 * A drawing of the product. It takes no focus and no input, and assistive
 * technology reads `text` in its place.
 */
export const specimen = <M>(
  h: Html.H<M>,
  text: string,
  ...drawing: ReadonlyArray<View.Content<M>>
): Div<M> =>
  h.div
    .class("rr-home-specimen")
    .children(
      h.p.class("rr-visually-hidden").children(text),
      h.div.class("rr-home-drawing").attrs({ inert: "", "aria-hidden": "true" }).children(drawing),
    );

/** The head of a section: its place in the three moments, its name and what it does. */
export const sectionHead = <M>(
  h: Html.H<M>,
  head: {
    readonly id: string;
    readonly eyebrow: string;
    readonly title: string;
    readonly text: string;
  },
): Div<M> =>
  h.div
    .class("rr-home-head")
    .children(
      h.div.children(
        h.p.class("rr-home-eyebrow").children(head.eyebrow),
        h.h2.attr("id", head.id).children(head.title),
      ),
      h.p.class("rr-home-lede").children(head.text),
    );

/** The name of each step on a strip: a rep shows its number, and an easy part shows nothing. */
const stripLabels: Readonly<Record<StepKind, (minutes: number, rep: number) => string>> = {
  warmUp: (minutes) => String(minutes),
  work: (_, rep) => String(rep),
  recovery: () => "",
  coolDown: (minutes) => String(minutes),
};

/** The longer names of the outer steps, for a strip with the room. */
const WIDE_LABELS = { warmUp: "Warm-up 12", coolDown: "Cool-down 8" } as const;

/**
 * The workout as a strip of `width` pixels. A wide strip names the warm-up
 * and the cool-down, so a page draws one strip for each layout. `place` keeps
 * the keys of the strips of one page apart.
 */
export const homeStrip = <M>(
  h: Html.H<M>,
  place: "hero" | "plan" | "result",
  layout: "wide" | "narrow",
  width: number,
): View.Content<M> =>
  h.div
    .key(layout)
    .class("rr-home-strip")
    .attr("data-layout", layout)
    .children(
      WorkoutStripView(h, {
        key: `strip-${place}-${layout}`,
        props: {
          width,
          height: 20,
          steps: Arr.map(PLAN, ({ kind, minutes }, index) => ({
            kind,
            seconds: minutes * 60,
            label:
              layout === "wide" && (kind === "warmUp" || kind === "coolDown")
                ? WIDE_LABELS[kind]
                : stripLabels[kind](
                    minutes,
                    Arr.filter(Arr.take(PLAN, index + 1), (step) => step.kind === "work").length,
                  ),
          })),
        },
      }),
    );

/**
 * The small effort marks of the runs list: the 4-pip load meter, the heart
 * rate micro-bar under a heart rate, and the result pill. The tones come
 * from `../geometry/effort.ts`, and the classes from `reedRhythmStyle`.
 */
import { colorValue } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { Html } from "effect/ui/html";
import type { EffortLevel, EffortTone } from "../geometry/effort.ts";
import { effortTone } from "../geometry/effort.ts";

/** A span element of a view. */
type Span<M> = Html.Element<M, never, Html.Events, HTMLSpanElement, "span">;

/** The number of pips of the load meter. */
const PIP_COUNT = 4;

/** The width of the heart rate micro-bar, in pixels. */
const HEART_RATE_BAR_WIDTH = 24;

/**
 * The load meter: four pips, of which `level` are filled in the tone of the
 * level. Assistive technology reads the level as `Effort 3 of 4`.
 */
export const effortMeter = <M>(h: Html.H<M>, level: EffortLevel): Span<M> =>
  h.span
    .class("rr-pips")
    .attrs({
      role: "img",
      "aria-label": `Effort ${level} of ${PIP_COUNT}`,
      "data-level": String(level),
    })
    .children(
      Arr.makeBy(PIP_COUNT, (index) =>
        h.span
          .key(String(index))
          .class("rr-pip")
          .attr("data-on", index < level ? "true" : "false")
          .style(index < level ? { background: colorValue(effortTone(level)) } : {}),
      ),
    );

/**
 * The micro-bar under a heart rate: a 24 px track with a fill in the tone of
 * the level. It repeats the number above it, so it is hidden from assistive
 * technology.
 */
export const heartRateMicroBar = <M>(
  h: Html.H<M>,
  bar: { readonly tone: EffortTone; readonly fill: number; readonly level: string },
): Span<M> =>
  h.span
    .class("rr-hr-bar")
    .attrs({ "aria-hidden": "true", "data-level": bar.level })
    .children(
      h.span.style({
        width: `${Math.round(bar.fill * HEART_RATE_BAR_WIDTH)}px`,
        background: colorValue(bar.tone),
      }),
    );

/** The tone of a result pill: a work target hit, under or over it, a CP result, or a best. */
export type ResultTone = "in" | "under" | "over" | "cp" | "pr";

/** A result pill: a dot in the tone, the number in bold and a short name after it. */
export const resultPill = <M>(
  h: Html.H<M>,
  tone: ResultTone,
  value: string,
  label: string,
): Span<M> =>
  h.span
    .class("rr-pill")
    .attr("data-tone", tone)
    .children(h.span.class("rr-pill-dot").attr("aria-hidden", "true"), h.b(value), ` ${label}`);

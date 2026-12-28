/** The drawn Apple Watch of the hero: the live screen of the run in the case. */
import { watchStepColors, kebab } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { RUN_SECONDS } from "./exampleRun.ts";
import { NOW_SECONDS, PLAN } from "./homeFixture.ts";

/** The strip of the watch, in pixels, with the space between two blocks. */
const STRIP = { width: 358, height: 16, block: 10, gap: 2 } as const;

/** The opacity of the time that is still to come. A done step is solid. */
const AHEAD_OPACITY = "0.4";

/** The strip of the workout on the watch, with a mark at the present moment. */
const watchStrip = <M>(h: Html.H<M>) => {
  const x = (seconds: number): number => (seconds / RUN_SECONDS) * STRIP.width;
  const starts = Arr.scan(PLAN, 0, (start, step) => start + step.minutes * 60);
  return h.svg
    .attrs({
      viewBox: `0 0 ${STRIP.width} ${STRIP.height}`,
      width: String(STRIP.width),
      height: String(STRIP.height),
    })
    .children(
      Arr.map(PLAN, ({ kind, minutes }, index) => {
        const start = starts[index] ?? 0;
        const end = start + minutes * 60;
        const color = `var(--watch-${kebab(watchStepColors[kind])})`;
        const block = (from: number, to: number, opacity: string) =>
          h.rect.key(String(to)).attrs({
            x: from.toFixed(1),
            y: "3",
            width: (to - from).toFixed(1),
            height: String(STRIP.block),
            rx: "2.5",
            fill: color,
            "fill-opacity": opacity,
          });
        const current = start <= NOW_SECONDS && NOW_SECONDS < end;
        return h.g
          .key(String(index))
          .children(
            block(x(start), x(end) - STRIP.gap, end <= NOW_SECONDS ? "1" : AHEAD_OPACITY),
            current ? block(x(start), x(NOW_SECONDS), "1") : null,
          );
      }),
      h.rect.attrs({
        x: (x(NOW_SECONDS) - 1.25).toFixed(1),
        y: "0",
        width: "2.5",
        height: String(STRIP.height),
        rx: "1.25",
        fill: "var(--color-surface)",
      }),
    );
};

/** One pace of the screen: its name and the time for one kilometre. */
const pace = <M>(h: Html.H<M>, name: string, value: string) =>
  h.div.children(h.small(name), h.span.children(h.b(value), h.i("/km")));

/** One small instrument at the foot of the screen. */
const instrument = <M>(h: Html.H<M>, name: View.Content<M> | string, value: string) =>
  h.div.children(h.small.children(name), h.b(value));

/** The heart in front of the heart rate. */
const heart = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 20 20", width: "15", height: "15" }).children(
    h.path.attrs({
      d: "M10 17s-7-4.1-7-9.1A3.9 3.9 0 0 1 10 5.6a3.9 3.9 0 0 1 7 2.3c0 5-7 9.1-7 9.1z",
      fill: "var(--watch-over)",
    }),
  );

/** The live screen in rep 4, as the watch app draws it. */
const watchScreen = <M>(h: Html.H<M>) =>
  h.div.class("rr-home-screen").children(
    h.div.class("rr-home-screen-top").children(h.small("Rep 4 / 5"), h.time("7:14")),
    watchStrip(h),
    h.div
      .class("rr-home-screen-main")
      .children(
        h.span.class("rr-home-screen-power").children(h.b("303"), h.i("W")),
        h.span.class("rr-home-screen-left").children(h.b("1:25"), h.small("Left")),
      ),
    h.div.class("rr-home-screen-state").children(
      h.svg.attrs({ viewBox: "0 0 20 20", width: "20", height: "20" }).children(
        h.path.attrs({
          d: "M5 12.5 10 7.5l5 5",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      ),
      h.b("Over"),
      h.span("285\u2013300 W"),
      h.i(),
    ),
    h.div
      .class("rr-home-screen-paces")
      .children(pace(h, "Lap pace", "3:24"), pace(h, "Pace", "3:20")),
    h.div
      .class("rr-home-screen-foot")
      .children(
        instrument(h, "Dist km", "7.21"),
        instrument(h, h.span.children(heart(h), "HR"), "174"),
        instrument(h, "Elapsed", "32:35"),
      ),
  );

/** The watch: the bands, the case with its buttons, the glass and the live screen. */
export const watchView = <M>(h: Html.H<M>): View.Content<M> =>
  h.div
    .class("rr-home-watch")
    .children(
      h.i.attr("data-part", "band-top"),
      h.i.attr("data-part", "band-bottom"),
      h.i.attr("data-part", "action"),
      h.i.attr("data-part", "guard"),
      h.i.attr("data-part", "crown"),
      h.i.attr("data-part", "side"),
      h.div.class("rr-home-case").children(h.div.class("rr-home-glass").children(watchScreen(h))),
    );

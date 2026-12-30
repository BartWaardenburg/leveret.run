/**
 * The route card of the homepage. The outline and the elevation are drawn by
 * hand for this page, so the card has no map data and no attribution.
 */
import { mapThemes } from "@leveret/tokens/mapTheme";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { breakdownRow, fact, mapGrid, shapeGlyph, startMark } from "../prepare/routeCardParts.ts";
import { ROUTE_NAME } from "./homeFixture.ts";

/** The river below the route. */
const RIVER = "M0 30 C80 40 140 20 200 34 S330 60 408 44";

/** The outline of the loop, 10.4 km on a drawing of 408 by 112 pixels. */
const OUTLINE =
  "M40 50C53.3 44.7 85 41.3 110 38C135 34.7 161.7 30 190 30C218.3 30 251.7 33.7 280 38C308.3 42.3 343.7 49.3 360 56C376.3 62.7 383 72.3 378 78C373 83.7 353 89 330 90C307 91 270 84.3 240 84C210 83.7 178.3 88 150 88C121.7 88 90 87 70 84C50 81 35 75.7 30 70C25 64.3 26.7 55.3 40 50";

/** The short line across the outline at each whole kilometre. */
const KILOMETRE_TICKS = [
  "M109.2 34.1L110.2 42",
  "M180 26.2L180.3 34.2",
  "M251.3 30.1L250.3 38",
  "M321.6 41.4L319.9 49.2",
  "M382.9 77.7L375.5 74.6",
  "M311.3 93.6L311.8 85.6",
  "M240.9 88L241 80",
  "M170.4 91.4L170 83.4",
  "M99.2 90.7L99.6 82.8",
  "M28.5 74.1L33.8 68.2",
];

/** The elevation along the loop, on a drawing of 408 by 40 pixels. */
const PROFILE =
  "M0 35L8.7 35.2L17.4 34.8L26 35L34.7 35.2L43.4 34.8L52.1 34.3L60.8 34.3L69.4 34.3L78.1 34.5L86.8 33.7L95.5 33.3L104.2 32.7L112.9 32L121.5 31.7L130.2 31.2L138.9 31.8L147.6 32.7L156.3 33.3L164.9 34.5L173.6 34.7L182.3 34.5L191 34.5L199.7 34.3L208.3 34.3L217 34.8L225.7 34.2L234.4 33.7L243.1 33.3L251.7 32.8L260.4 31.7L269.1 31.3L277.8 30.2L286.5 30L295.1 30.5L303.8 31.3L312.5 31.5L321.2 32.7L329.9 33L338.6 33.7L347.2 34.3L355.9 34.7L364.6 34.5L373.3 34.8L382 35L390.6 35L399.3 34.5L408 35.2";

/** The steepest part of the profile, about 6.4 km from the start. */
const STEEPEST = "M243.1 33.3L251.7 32.8L260.4 31.7";

/** A line of a drawing with round ends. */
const line = <M>(h: Html.H<M>, d: string, stroke: string, width: string) =>
  h.path.attrs({
    d,
    fill: "none",
    stroke,
    "stroke-width": width,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });

const outlineMap = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 408 112" }).children(
    mapGrid(h),
    line(h, RIVER, mapThemes.light.water, "7"),
    line(h, OUTLINE, palette.surface, "6"),
    line(h, OUTLINE, palette.deepOlive, "2.4"),
    Arr.map(KILOMETRE_TICKS, (tick) =>
      h.g
        .key(tick)
        .children(line(h, tick, palette.surface, "3"), line(h, tick, palette.label, "1.2")),
    ),
    startMark(h, { x: 40, y: 50 }),
  );

const elevation = <M>(h: Html.H<M>) =>
  h.svg.attrs({ viewBox: "0 0 408 40" }).children(
    h.path.attrs({ d: `${PROFILE}V36.5H0Z`, fill: palette.heather, "fill-opacity": "0.26" }),
    line(h, "M0 36.5H408", palette.line, "1"),
    line(h, PROFILE, palette.deepHeather, "1.2"),
    line(h, STEEPEST, palette.ochre, "2.6"),
    h.circle.attrs({
      cx: "286.5",
      cy: "30",
      r: "2.8",
      fill: palette.deepHeather,
      stroke: palette.paper,
      "stroke-width": "1.2",
    }),
    h.circle.attrs({
      cx: "4",
      cy: "35",
      r: "3",
      fill: palette.paper,
      stroke: palette.ink,
      "stroke-width": "1.4",
    }),
    h.circle.attrs({ cx: "404", cy: "35.2", r: "3", fill: palette.ink, stroke: palette.paper }),
  );

/** A saved route: its outline, its elevation, its facts and its surface. */
export const routeCard = <M>(h: Html.H<M>): View.Content<M> =>
  h.div.class("rr-card", "rr-home-route").children(
    h.div
      .class("rr-home-map")
      .children(
        outlineMap(h),
        elevation(h),
        h.p.children(
          h.span.attr("data-mark", "high").children(h.i(), "High point 6 m at km 7.3"),
          h.span.attr("data-mark", "steep").children(h.i(), "Steepest at km 6.4"),
        ),
      ),
    h.div.class("rr-prep-route-body").children(
      h.div
        .class("rr-home-route-head")
        .children(
          h.div.children(
            h.b(ROUTE_NAME),
            h.p.children(shapeGlyph(h, "loop"), h.span("Loop"), h.span("Amstel and Ouderkerk")),
          ),
          h.span.class("rr-home-tag").children("Road"),
        ),
      h.dl
        .class("rr-prep-facts")
        .children(
          fact(h, "Distance", "10.40", "km", "2 stretches"),
          fact(h, "Climb", "+38", "m", "4.1% max grade"),
          fact(h, "Est. time", "1:00:40", "", "Easy at 5:50 /km"),
        ),
      breakdownRow(h, "Surface", [
        { label: "Paved", pct: 72 },
        { label: "Gravel", pct: 22 },
        { label: "Trail", pct: 6 },
      ]),
      h.div
        .class("rr-home-route-foot")
        .children(
          h.span("Run 23 times, last 13 Dec"),
          h.span
            .class("rr-button", "rr-button-quiet")
            .children(icon(h, "calendar", 14), "Plan run"),
          h.span
            .class("rr-button", "rr-button-quiet")
            .children(icon(h, "watch", 14), "Send to Watch"),
        ),
    ),
  );

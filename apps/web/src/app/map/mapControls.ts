/** The controls that the live map and the sketch map share: the scale bar and the zoom buttons. */
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import type { Html } from "effect/ui/html";

/** A `div` element of a map. */
type MapBox<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** The length that the scale bar aims for, in pixels. */
const SCALE_TARGET_PX = 80;

/** The zoom step of a zoom button. */
const ZOOM_STEP = 1;

/** The unit of a scale bar that is shorter than one kilometre or one mile. */
const SMALL_UNITS: Readonly<
  Record<DistanceUnit, { readonly name: string; readonly metres: number }>
> = { km: { name: "m", metres: 1 }, mi: { name: "ft", metres: 0.3048 } };

/**
 * The scale bar: a round ground distance near `SCALE_TARGET_PX`, its width in
 * pixels and its text, such as `200 m` or `2 km`, or `500 ft` or `2 mi`.
 */
const scaleBar = (
  metresPerPixel: number,
  unit: DistanceUnit,
): { readonly widthPx: number; readonly text: string } | null => {
  if (!Number.isFinite(metresPerPixel) || metresPerPixel <= 0) {
    return null;
  }
  const metresWide = metresPerPixel * SCALE_TARGET_PX;
  const large = { name: unit, metres: METRES_PER_UNIT[unit] };
  const shown = metresWide >= large.metres ? large : SMALL_UNITS[unit];
  const target = metresWide / shown.metres;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = target / power >= 5 ? 5 : target / power >= 2 ? 2 : 1;
  const length = step * power;
  return {
    widthPx: Math.round((length * shown.metres) / metresPerPixel),
    text: `${length} ${shown.name}`,
  };
};

/** The scale bar of a map with `metresPerPixel`. */
export const mapScale = <M>(
  h: Html.H<M>,
  metresPerPixel: number,
  unit: DistanceUnit,
): MapBox<M> | null => {
  const scale = scaleBar(metresPerPixel, unit);
  return scale === null
    ? null
    : h.div
        .class("rr-map-scale")
        .attr("aria-hidden", "true")
        .children(scale.text, h.span.attr("style", `width: ${scale.widthPx}px`));
};

/** The line icons of the map buttons: the size of the box, the stroke width and the path. */
const ICONS = {
  zoomIn: { box: 14, stroke: "1.6", d: "M7 2v10M2 7h10" },
  zoomOut: { box: 14, stroke: "1.6", d: "M2 7h10" },
  fit: {
    box: 16,
    stroke: "1.5",
    d: "M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5M5.2 9.6c.6-2.4 1.6-3.6 2.8-3.6s1.6 1.6 2.8 1.2",
  },
  expand: { box: 16, stroke: "1.5", d: "M9.5 2H14v4.5M14 2 9 7M6.5 14H2V9.5M2 14l5-5" },
  collapse: {
    box: 16,
    stroke: "1.5",
    d: "M14 2 9.5 6.5M9.5 3v3.5H13M2 14l4.5-4.5M6.5 13V9.5H3",
  },
} satisfies Record<string, { readonly box: number; readonly stroke: string; readonly d: string }>;

/** One map button: a white square with a line icon. */
export const mapButton = <M>(
  h: Html.H<M>,
  name: string,
  icon: keyof typeof ICONS,
  message: M,
): Html.Element<M, never, Html.Events, HTMLButtonElement, "button"> => {
  const { box, d, stroke } = ICONS[icon];
  return h.button
    .key(name)
    .attrs({ type: "button", "aria-label": name, title: name })
    .on("click", message)
    .children(
      h.svg
        .attrs({
          viewBox: `0 0 ${box} ${box}`,
          width: String(box),
          height: String(box),
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d,
            fill: "none",
            stroke: "currentColor",
            "stroke-width": stroke,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ),
    );
};

/** The two zoom buttons in one joined pair. `message` gets the step: 1 to zoom in, -1 to zoom out. */
export const zoomButtons = <M>(h: Html.H<M>, message: (delta: number) => M): MapBox<M> =>
  h.div
    .key("zoom")
    .class("rr-map-zoom")
    .children(
      mapButton(h, "Zoom in", "zoomIn", message(ZOOM_STEP)),
      mapButton(h, "Zoom out", "zoomOut", message(-ZOOM_STEP)),
    );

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

/** The two zoom buttons. `message` gets the step: 1 to zoom in, -1 to zoom out. */
export const zoomButtons = <M>(h: Html.H<M>, message: (delta: number) => M): MapBox<M> =>
  h.div
    .class("rr-map-zoom")
    .children(
      h.button
        .attrs({ type: "button", "aria-label": "Zoom in" })
        .on("click", message(ZOOM_STEP))
        .children("+"),
      h.button
        .attrs({ type: "button", "aria-label": "Zoom out" })
        .on("click", message(-ZOOM_STEP))
        .children("\u2212"),
    );

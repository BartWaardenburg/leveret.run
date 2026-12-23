/**
 * The GPX export of a route, as Paper W4-03 draws it: a native modal
 * dialog with the file name, the distance and the climb, what the file
 * contains, and the download. The route builder and the route cards use it.
 */
import type { RouteCoordinate, ElevationProfile } from "@leveret/contract/Routing";
import { decodePolyline, elevationsAlong } from "@leveret/models/Route";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { gpxFromRoute, routeGpxFilename } from "../../gpx.ts";
import { distanceText } from "../../units.ts";

/** What the export of one route reads. */
export interface RouteExport {
  readonly name: string;
  readonly polyline: string;
  readonly distanceM: number;
  readonly elevationGainM: number | null;
  readonly controlPoints: ReadonlyArray<RouteCoordinate>;
  readonly elevation: ElevationProfile | null;
}

/** Tells if the export writes the elevation: only terrain or file data, never a synthetic profile. */
const writesElevation = (route: RouteExport): boolean =>
  route.elevation !== null && route.elevation.source !== "synthetic";

/** The GPX file of a route: its name and its text. */
export const routeGpxFile = (
  route: RouteExport,
): { readonly filename: string; readonly text: string } => {
  const points = decodePolyline(route.polyline);
  const elevations =
    route.elevation !== null && writesElevation(route)
      ? elevationsAlong(points, route.elevation)
      : Arr.map(points, () => null);
  return {
    filename: routeGpxFilename(route.name),
    text: gpxFromRoute({
      name: route.name,
      points: Arr.map(points, (point, index) => ({ ...point, ele: elevations[index] ?? null })),
      controlPoints: route.controlPoints,
    }),
  };
};

/** The messages of the dialog: the runner closes it, or downloads the file. */
interface ExportMessages<M> {
  readonly cancel: M;
  readonly download: M;
}

/** One row of the dialog: the name on the left, the value on the right. */
const row = <M>(h: Html.H<M>, name: string, ...values: ReadonlyArray<string>) =>
  h.div
    .class("rr-export-row")
    .children(h.dt(name), h.dd(...Arr.map(values, (value) => h.span(value))));

/**
 * The export dialog of a route, open as a modal while `route` is not
 * `null`. Escape and Cancel send `cancel`. Download GPX sends `download`.
 */
export const exportDialog = <M>(
  h: Html.H<M>,
  route: RouteExport | null,
  messages: ExportMessages<M>,
  unit: DistanceUnit,
): Html.Element<M, never, Html.EventsOf<"dialog">, HTMLDialogElement, "dialog"> => {
  const climb =
    route !== null && route.elevationGainM !== null && writesElevation(route)
      ? [`+${numberText(route.elevationGainM)} m`]
      : [];
  return h.dialog
    .class("rr-export")
    .attr("aria-labelledby", "rr-export-title")
    .modal(route !== null)
    .on("cancel", () => messages.cancel, { preventDefault: true })
    .children(
      route === null
        ? null
        : h.div
            .class("rr-export-body")
            .children(
              h.h2.attr("id", "rr-export-title").children("Export GPX"),
              h.dl(
                row(h, "File", routeGpxFilename(route.name)),
                row(h, "Route", distanceText(route.distanceM, unit), ...climb),
                row(
                  h,
                  "Contains",
                  writesElevation(route)
                    ? "Track (trk), route (rte), elevation"
                    : "Track (trk), route (rte)",
                ),
              ),
              h.div
                .class("rr-export-actions")
                .children(
                  h.button
                    .attr("type", "button")
                    .class("rr-button", "rr-button-quiet")
                    .on("click", messages.cancel)
                    .children("Cancel"),
                  h.button
                    .attr("type", "button")
                    .class("rr-button")
                    .on("click", messages.download)
                    .children("Download GPX"),
                ),
            ),
    );
};

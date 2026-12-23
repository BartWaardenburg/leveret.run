import type {
  CreateRouteRequest,
  RouteBreakdownEntry,
  RouteShape,
  SavedRoute,
} from "@leveret/contract/Routes";
import { cumulativeDistancesM, decodePolyline } from "@leveret/models/Route";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import {
  distanceStep,
  projectRoute,
  type RoutePoint,
  routeSegments,
} from "@leveret/ui/geometry/route";
import { type DistanceUnit, METRES_PER_UNIT } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import { clockText, numberText, paceSecPerKm } from "../../format.ts";
import { DownloadGpx, routeFromGpx } from "../../gpx.ts";
import { MapCanvas } from "../../map/MapCanvas.ts";
import { routeMapData } from "../../map/mapData.ts";
import { secondsAt, speedOf } from "../../routeFit.ts";
import { AppRoute } from "../../routes.ts";
import { distanceNumber, paceNumber, unitOf } from "../../units.ts";
import {
  GetSettings,
  isOld,
  keptResult,
  LeveretClient,
  ListRoutes,
  ListStretches,
  RoutesTag,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import {
  attemptAfter,
  attemptOf,
  isRepeat,
  MakeId,
  NO_ANSWER,
  send,
  writerOf,
} from "../../write.ts";
import { ariaFlag, loading, oldBanner, readFailure, unreadableNotice } from "../../view.ts";
import { RenameForm } from "./RenameForm.ts";
import { hasNoDistance, NO_DISTANCE } from "./routeDistance.ts";
import { exportDialog, type RouteExport, routeGpxFile } from "./routeExport.ts";

/** The box of a route map: a `div` around the map drawing. */
type MapBox<M> = Html.Element<M, never, Html.Events, HTMLDivElement, "div">;

/** The largest GPX file that the page reads: 5 MB. */
const MAX_GPX_BYTES = 5 * 1024 * 1024;

/** The name of each route shape. */
export const SHAPE_NAMES: Readonly<Record<RouteShape, string>> = {
  loop: "Loop",
  out_and_back: "Out and back",
  point_to_point: "Point to point",
};

/** The last outcome of a write, shown under the head of the library. */
const Notice = UiSchema.TaggedEnum({
  None: {},
  Saved: { name: Schema.String },
  Exists: { name: Schema.String },
  Deleted: {},
  Failed: { reason: Schema.String },
});

type Notice = typeof Notice.Type;

const RoutesMessage = UiSchema.TaggedEnum({
  ChoseGpx: { files: Schema.Array(Schema.instanceOf(File)) },
  SavedRoute: { name: Schema.String },
  /** The library holds a route with the outline of the file. */
  KnownRoute: { name: Schema.String },
  FailedRoute: { reason: Schema.String },
  /** The identifier is for the route of a file that the page did not send before. */
  NamedGpx: { id: Schema.String, file: Schema.instanceOf(File) },
  AskedDelete: { routeId: Schema.String },
  CancelledDelete: {},
  ConfirmedDelete: { routeId: Schema.String },
  DeletedRoute: {},
  FailedDelete: { reason: Schema.String },
  AskedExport: { routeId: Schema.String },
  ClosedExport: {},
  DownloadedExport: {},
  AskedRename: { routeId: Schema.String },
  ClosedRename: { routeId: Schema.String },
});

type RoutesMessage = typeof RoutesMessage.Type;

/**
 * Reads one GPX file in the browser and saves its route with `POST /routes`.
 * A file with the outline of an imported route saves nothing.
 * A file without elevations gets its profile from `POST /routes/elevation`.
 * A synthetic profile saves an unknown climb. When that call fails, the route saves
 * without a profile.
 */
class ImportGpxRoute extends Command.Service<ImportGpxRoute>()("leveret/ImportGpxRoute", {
  args: { writer: Writer, id: Schema.String, file: Schema.instanceOf(File) },
  success: RoutesMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const withProfile = (route: CreateRouteRequest): Effect.Effect<CreateRouteRequest> =>
        route.elevation === undefined || route.elevation === null
          ? client.routes.elevation({ payload: { polyline: route.polyline } }).pipe(
              Effect.map((answer): CreateRouteRequest => ({
                ...route,
                elevation: answer.elevation,
                elevationGainM:
                  answer.elevation.source === "synthetic"
                    ? null
                    : Math.round(answer.elevationGainM),
              })),
              Effect.orElseSucceed(() => route),
            )
          : Effect.succeed(route);
      // A route with this identifier is the answer of an earlier attempt, not a duplicate.
      const knownRoute = (id: string, polyline: string): Effect.Effect<SavedRoute | null> =>
        client.routes.list().pipe(
          Effect.map(({ routes }) =>
            Option.getOrNull(
              Arr.findFirst(
                routes,
                (route) =>
                  route.id !== id &&
                  route.controlPoints.length === 0 &&
                  route.polyline === polyline,
              ),
            ),
          ),
          Effect.orElseSucceed(() => null),
        );
      return ({ writer, id, file }) =>
        send(
          writer,
          Effect.gen(function* () {
            const text = yield* HtmlFiles.readAsText(file);
            const parsed = routeFromGpx(text, file.name);
            if (!parsed.ok) {
              return RoutesMessage.FailedRoute({ reason: parsed.reason });
            }
            if (hasNoDistance(parsed.route)) {
              return RoutesMessage.FailedRoute({ reason: NO_DISTANCE });
            }
            const known = yield* knownRoute(id, parsed.route.polyline);
            if (known !== null) {
              return RoutesMessage.KnownRoute({ name: known.name });
            }
            const payload = yield* withProfile(parsed.route);
            const { route } = yield* client.routes.create({ payload: { ...payload, id } });
            return RoutesMessage.SavedRoute({ name: route.name });
          }),
          {
            stored: (message) => message,
            refused: (reason) => RoutesMessage.FailedRoute({ reason }),
          },
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes one saved route with `DELETE /routes/:routeId`. */
class DeleteRoute extends Command.Service<DeleteRoute>()("leveret/DeleteRoute", {
  args: { writer: Writer, routeId: Schema.String },
  success: RoutesMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, routeId }) =>
        send(writer, client.routes.remove({ params: { routeId } }), {
          stored: () => RoutesMessage.DeletedRoute(),
          missing: () => RoutesMessage.DeletedRoute(),
          refused: (reason) => RoutesMessage.FailedDelete({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** What tells two chosen files apart. The browser gives a new `File` each time. */
const fileKey = ({ name, size, lastModified }: File): string => `${name} ${size} ${lastModified}`;

/** Why a chosen GPX file cannot be read, or `null` when its size is in range. */
const sizeProblem = (file: File): string | null => {
  if (file.size === 0) {
    return "The file is empty.";
  }
  return file.size > MAX_GPX_BYTES ? "The file is larger than 5 MB." : null;
};

/** The frame of the route map of a card, in pixels. CSS scales it to the card. */
const MAP_FRAME = { width: 408, height: 112, padding: 16 };

/** The space between two lines of the map grid, in pixels. */
const GRID_STEP = 20;

/** The colour of the map grid lines on the paper ground. */
const GRID_COLOR = "#EFE7DA";

/** The half length of a distance tick across the route line, in pixels. */
const TICK_HALF = 4;

/** One distance tick: a short line across the route at a whole kilometre or mile. */
interface Tick {
  readonly distance: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/**
 * The tick at `target` metres along the outline: a short line across the
 * map segment that holds it, or `null` when that segment has no length.
 */
const tickAt = (
  distance: number,
  target: number,
  along: ReadonlyArray<number>,
  projected: ReadonlyArray<RoutePoint | null>,
): Tick | null => {
  const index = Option.getOrElse(
    Arr.findFirstIndex(along, (value) => value >= target),
    () => -1,
  );
  const from = projected[index - 1];
  const to = projected[index];
  const start = along[index - 1] ?? 0;
  const end = along[index] ?? 0;
  const length = from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
  if (!from || !to || end <= start || length <= 0) {
    return null;
  }
  const share = (target - start) / (end - start);
  const x = from.x + (to.x - from.x) * share;
  const y = from.y + (to.y - from.y) * share;
  const nx = (-(to.y - from.y) / length) * TICK_HALF;
  const ny = ((to.x - from.x) / length) * TICK_HALF;
  return { distance, x1: x - nx, y1: y - ny, x2: x + nx, y2: y + ny };
};

/**
 * The distance ticks of a route on the map. The distance along the outline
 * is scaled to the distance of the route, so the ticks fall at the whole
 * kilometres or miles of the saved distance.
 */
const distanceTicks = (
  points: ReadonlyArray<{ readonly lat: number; readonly lon: number }>,
  projected: ReadonlyArray<RoutePoint | null>,
  distanceM: number,
  unit: DistanceUnit,
): ReadonlyArray<Tick> => {
  const along = cumulativeDistancesM(points);
  const outline = along[along.length - 1] ?? 0;
  if (outline <= 0 || distanceM <= 0) {
    return [];
  }
  const total = distanceM / METRES_PER_UNIT[unit];
  const step = distanceStep(total);
  const distances = Arr.filter(
    Arr.map(Arr.range(1, Math.ceil(total / step)), (index) => index * step),
    (distance) => distance < total,
  );
  return Arr.filter(
    Arr.map(distances, (distance) =>
      tickAt(distance, (distance * outline) / total, along, projected),
    ),
    (tick) => tick !== null,
  );
};

/** The grid lines of the map, every `GRID_STEP` pixels across and down. */
const mapGrid = <M>(h: Html.H<M>) => [
  ...Arr.map(Arr.range(1, Math.floor(MAP_FRAME.width / GRID_STEP)), (step) =>
    h.line.key(`x${step}`).attrs({
      x1: String(step * GRID_STEP),
      x2: String(step * GRID_STEP),
      y1: "0",
      y2: String(MAP_FRAME.height),
      stroke: GRID_COLOR,
      "stroke-width": "0.6",
    }),
  ),
  ...Arr.map(Arr.range(1, Math.floor(MAP_FRAME.height / GRID_STEP)), (step) =>
    h.line.key(`y${step}`).attrs({
      x1: "0",
      x2: String(MAP_FRAME.width),
      y1: String(step * GRID_STEP),
      y2: String(step * GRID_STEP),
      stroke: GRID_COLOR,
      "stroke-width": "0.6",
    }),
  ),
];

/** The start mark of a route: a white ring, an ink ring and an olive dot. */
const startMark = <M>(h: Html.H<M>, point: RoutePoint) => [
  h.circle.key("start-halo").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "6.5",
    fill: "none",
    stroke: palette.surface,
    "stroke-width": "4",
  }),
  h.circle.key("start-ring").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "6.5",
    fill: "none",
    stroke: palette.ink,
    "stroke-width": "1.6",
  }),
  h.circle.key("start-dot").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "3.6",
    fill: palette.olive,
    stroke: palette.surface,
    "stroke-width": "1.5",
  }),
];

/** The finish mark of a route that does not end at its start: a white dot with an ink ring. */
const finishMark = <M>(h: Html.H<M>, point: RoutePoint) =>
  h.circle.key("finish").attrs({
    cx: String(point.x),
    cy: String(point.y),
    r: "4.5",
    fill: palette.surface,
    stroke: palette.ink,
    "stroke-width": "1.6",
  });

/**
 * The map of a route card: the grid on the paper ground, the outline of the
 * route in deep olive on a white edge, a tick at each kilometre or mile, the start
 * mark, and a finish mark for a route that does not end at its start.
 */
export const routeMap = <M>(
  h: Html.H<M>,
  route: Pick<SavedRoute, "name" | "polyline" | "distanceM" | "shape">,
  unit: DistanceUnit,
): MapBox<M> => {
  const points = decodePolyline(route.polyline);
  const projected = projectRoute(
    Arr.map(points, (point) => point.lat),
    Arr.map(points, (point) => point.lon),
    MAP_FRAME,
  );
  const segments =
    projected === null
      ? []
      : routeSegments(
          projected,
          Arr.map(projected, () => "run" as const),
        );
  const ticks = projected === null ? [] : distanceTicks(points, projected, route.distanceM, unit);
  const known = projected === null ? [] : Arr.filter(projected, (point) => point !== null);
  const start = known[0];
  const finish = known[known.length - 1];
  return h.div.class("rr-prep-map").children(
    h.svg
      .attrs({
        viewBox: `0 0 ${MAP_FRAME.width} ${MAP_FRAME.height}`,
        width: String(MAP_FRAME.width),
        height: String(MAP_FRAME.height),
        role: "img",
        "aria-label": `${route.name} map`,
      })
      .children(
        ...mapGrid(h),
        ...Arr.flatMap(segments, (segment, index) => [
          h.path.key(`edge${index}`).attrs({
            d: segment.d,
            fill: "none",
            stroke: palette.surface,
            "stroke-width": "6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
          h.path.key(`line${index}`).attrs({
            d: segment.d,
            fill: "none",
            stroke: palette.deepOlive,
            "stroke-width": "2.4",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ]),
        ...Arr.flatMap(ticks, (tick) => [
          h.line.key(`tick-edge${tick.distance}`).attrs({
            x1: tick.x1.toFixed(1),
            y1: tick.y1.toFixed(1),
            x2: tick.x2.toFixed(1),
            y2: tick.y2.toFixed(1),
            stroke: palette.surface,
            "stroke-width": "3",
            "stroke-linecap": "round",
          }),
          h.line.key(`tick${tick.distance}`).attrs({
            x1: tick.x1.toFixed(1),
            y1: tick.y1.toFixed(1),
            x2: tick.x2.toFixed(1),
            y2: tick.y2.toFixed(1),
            stroke: palette.label,
            "stroke-width": "1.2",
            "stroke-linecap": "round",
          }),
        ]),
        route.shape !== "loop" && finish !== undefined && finish !== null
          ? finishMark(h, finish)
          : null,
        ...(start === undefined || start === null ? [] : startMark(h, start)),
      ),
  );
};

/** The shape glyph of a route, 16 px in the muted colour. */
const shapeGlyph = <M>(h: Html.H<M>, shape: RouteShape) =>
  h.svg.attrs({ viewBox: "0 0 16 16", width: "16", height: "16", "aria-hidden": "true" }).children(
    ...(shape === "loop"
      ? [
          h.ellipse.key("loop").attrs({
            cx: "8.6",
            cy: "8",
            rx: "5",
            ry: "4",
            fill: "none",
            stroke: palette.muted,
            "stroke-width": "1.5",
          }),
          h.circle.key("start").attrs({ cx: "3.6", cy: "8", r: "1.9", fill: palette.muted }),
        ]
      : shape === "out_and_back"
        ? [
            h.path.key("out").attrs({
              d: "M3 6h9.5M10 3.5 12.5 6 10 8.5M13 10H3.5M6 7.5 3.5 10 6 12.5",
              fill: "none",
              stroke: palette.muted,
              "stroke-width": "1.5",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            }),
          ]
        : [
            h.path.key("line").attrs({
              d: "M3 12.5 13 3.5",
              fill: "none",
              stroke: palette.muted,
              "stroke-width": "1.5",
              "stroke-linecap": "round",
            }),
            h.circle.key("a").attrs({ cx: "3", cy: "12.5", r: "1.9", fill: palette.muted }),
            h.circle.key("b").attrs({ cx: "13", cy: "3.5", r: "1.9", fill: palette.muted }),
          ]),
  );

/** The colour of a surface by its name, as the route cards of the design colour them. */
const SURFACE_COLORS: Readonly<Record<string, string>> = {
  asphalt: palette.muted,
  road: palette.muted,
  paved: palette.muted,
  gravel: palette.ochre,
  trail: palette.olive,
  dirt: palette.olive,
};

/** The colours of the shares of a breakdown in rank order, for a name without a fixed colour. */
const RANK_COLORS: ReadonlyArray<string> = [
  palette.deepOlive,
  palette.olive,
  palette.muted,
  palette.tick,
];

/** The colour of one share of a breakdown: the surface colour of its name, or the rank colour. */
const shareColor = (label: string, rank: number): string =>
  SURFACE_COLORS[Str.toLowerCase(label)] ?? RANK_COLORS[rank % RANK_COLORS.length] ?? palette.tick;

/**
 * One breakdown of a route card: the micro label, a legend with the share
 * of each name, and a 4 px bar of the shares. A route without data shows
 * `No data` in the legend.
 */
const breakdownRow = <M>(
  h: Html.H<M>,
  title: string,
  shares: ReadonlyArray<RouteBreakdownEntry>,
) => {
  const known = Arr.filter(shares, (share) => share.pct > 0);
  const summary =
    known.length === 0
      ? `${title}: no data`
      : `${title}: ${Arr.join(
          Arr.map(known, (share) => `${share.label} ${Math.round(share.pct)}%`),
          ", ",
        )}`;
  return h.div
    .class("rr-prep-breakdown")
    .attr("data-breakdown", title)
    .children(
      h.div
        .class("rr-prep-breakdown-head")
        .children(
          h.span.class("rr-micro").children(title),
          known.length === 0
            ? h.span.class("rr-prep-legend").children("No data")
            : h.span
                .class("rr-prep-legend")
                .children(
                  Arr.map(known, (share, rank) =>
                    h.span
                      .key(share.label)
                      .children(
                        h.i.style({ background: shareColor(share.label, rank) }),
                        `${share.label} `,
                        h.b(`${Math.round(share.pct)}%`),
                      ),
                  ),
                ),
        ),
      h.div
        .class("rr-prep-bar")
        .attrs({ role: "img", "aria-label": summary })
        .children(
          Arr.map(known, (share, rank) =>
            h.span.key(share.label).style({
              flexGrow: String(share.pct),
              background: shareColor(share.label, rank),
            }),
          ),
        ),
    );
};

/** One fact of a route card: the micro label, the number with its unit or an empty text, and a muted line. */
const fact = <M>(h: Html.H<M>, label: string, value: string, unit: string, detail: string | null) =>
  h.div
    .class("rr-prep-fact")
    .children(
      h.dt.class("rr-micro").children(label),
      h.dd(value, unit === "" ? null : h.small(` ${unit}`)),
      detail === null ? null : h.dd.class("rr-prep-fact-detail").children(detail),
    );

/** The number of Personal Stretches on a route in words. */
const stretchesText = (count: number): string =>
  count === 0 ? "No stretches yet" : count === 1 ? "1 stretch" : `${count} stretches`;

/** The Keep button inside the active delete confirmation. */
const KEEP_ROUTE_BUTTON = Html.ref("RouteDeleteKeep", "button");

/** The Delete button of the route whose confirmation was just cancelled. */
const DELETE_ROUTE_BUTTON = Html.ref("RouteDeleteTrigger", "button");

/** The New route link, which takes the focus after the delete of the last route. */
const NEW_ROUTE_LINK = Html.ref("RouteNew", "a");

/** The Export GPX button of the route whose export dialog opened last. */
const EXPORT_ROUTE_BUTTON = Html.ref("RouteExportTrigger", "button");

/** The Rename button of each route. */
const RENAME_ROUTE_BUTTON = Html.ref("RouteRename", "button");

/** The export of a saved route. */
const savedRouteExport = (route: SavedRoute): RouteExport => ({
  name: route.name,
  polyline: route.polyline,
  distanceM: route.distanceM,
  elevationGainM: route.elevationGainM,
  controlPoints: route.controlPoints,
  elevation: route.elevation,
});

/** The estimated time of a route with the pace that it is for. Without a recent run there is none. */
const timeFact = <M>(
  h: Html.H<M>,
  { distanceM }: SavedRoute,
  speedMps: number | null,
  unit: DistanceUnit,
) => {
  const seconds = secondsAt(distanceM, speedMps);
  return seconds === null
    ? null
    : fact(
        h,
        "Est. time",
        clockText(seconds),
        "",
        `at ${paceNumber(paceSecPerKm(speedMps), unit)} /${unit}`,
      );
};

/** The actions that change a route: Edit opens the builder for a drawn route, and Rename opens the form. */
const changeActions = (h: Html.H<RoutesMessage>, route: SavedRoute) => [
  route.controlPoints.length < 2
    ? null
    : h.a
        .key("edit")
        .attrs({
          href: AppRoute.RouteEditor.href({ params: { routeId: route.id } }),
          "aria-label": `Edit ${route.name}`,
        })
        .class("rr-button", "rr-button-quiet")
        .children(icon(h, "edit", 14), "Edit"),
  h.button
    .key("rename")
    .ref(RENAME_ROUTE_BUTTON.at(route.id))
    .attrs({ type: "button", "aria-label": `Rename ${route.name}` })
    .class("rr-button", "rr-button-quiet")
    .on("click", RoutesMessage.AskedRename({ routeId: route.id }))
    .children("Rename"),
];

/** The foot of a route card: the actions, or the delete confirmation. */
const cardFoot = (
  h: Html.H<RoutesMessage>,
  route: SavedRoute,
  confirming: string | null,
  deleting: string | null,
  focusRouteId: string | null,
  exportOpener: string | null,
  old: boolean,
) =>
  confirming === route.id
    ? h.div
        .class("rr-prep-card-foot")
        .attr("role", "group")
        .attr("aria-label", `Delete ${route.name}`)
        .children(
          h.b(`Delete ${route.name}?`),
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-danger")
            .disabled(old || deleting === route.id)
            .on("click", RoutesMessage.ConfirmedDelete({ routeId: route.id }))
            .children(deleting === route.id ? "Deleting" : "Delete route"),
          h.button
            .ref(KEEP_ROUTE_BUTTON)
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet")
            .on("click", RoutesMessage.CancelledDelete())
            .children("Keep"),
        )
    : h.div.class("rr-prep-card-foot").children(
        h.a
          .attrs({
            href: AppRoute.Plan.href({ search: { route: route.id } }),
            "aria-label": `Plan run, ${route.name}`,
          })
          .class("rr-button")
          .children(icon(h, "calendar", 14), "Plan run"),
        (exportOpener === route.id ? h.button.ref(EXPORT_ROUTE_BUTTON) : h.button)
          .attrs({ type: "button", "aria-label": `Export GPX, ${route.name}` })
          .class("rr-button", "rr-button-quiet")
          .on("click", RoutesMessage.AskedExport({ routeId: route.id }))
          .children(icon(h, "download", 14), "Export GPX"),
        ...changeActions(h, route),
        (focusRouteId === route.id ? h.button.ref(DELETE_ROUTE_BUTTON) : h.button)
          .attrs({ type: "button", "aria-label": `Delete ${route.name}` })
          .class("rr-button", "rr-button-quiet")
          .on("click", RoutesMessage.AskedDelete({ routeId: route.id }))
          .children(icon(h, "trash", 14), "Delete"),
      );

/**
 * One saved route: the map, the name and shape, the distance with its
 * Personal Stretches and the climb, the surface breakdown, and the
 * actions, or the rename form in their place.
 */
const routeCard = (
  h: Html.H<RoutesMessage>,
  route: SavedRoute,
  stretchCount: number | null,
  confirming: string | null,
  deleting: string | null,
  focusRouteId: string | null,
  exportOpener: string | null,
  unit: DistanceUnit,
  speedMps: number | null,
  old: boolean,
  renameForm: ReturnType<typeof RenameForm<RoutesMessage>> | null,
) =>
  h.article
    .key(route.id)
    .class("rr-card", "rr-prep-route")
    .attr("aria-label", route.name)
    .children(
      MapCanvas(h, {
        key: `map-${route.id}`,
        props: {
          data: routeMapData(decodePolyline(route.polyline)),
          interactive: "none",
          label: `${route.name} map`,
          frame: "card",
          distanceUnit: unit,
        },
        slots: { fallback: routeMap(h, route, unit) },
      }),
      h.div
        .class("rr-prep-route-body")
        .children(
          h.div
            .class("rr-prep-route-title")
            .children(
              h.h2(route.name),
              h.p.children(shapeGlyph(h, route.shape), SHAPE_NAMES[route.shape]),
            ),
          h.dl
            .class("rr-prep-facts")
            .children(
              fact(
                h,
                "Distance",
                distanceNumber(route.distanceM, unit),
                unit,
                stretchCount === null ? null : stretchesText(stretchCount),
              ),
              route.elevationGainM === null
                ? fact(h, "Climb", numberText(null), "", null)
                : fact(h, "Climb", `+${numberText(route.elevationGainM)}`, "m", null),
              timeFact(h, route, speedMps, unit),
            ),
          breakdownRow(h, "Surface", route.surfaceBreakdown),
          renameForm ?? cardFoot(h, route, confirming, deleting, focusRouteId, exportOpener, old),
        ),
    );

/**
 * The outcome line of a failed write or a delete, or `null`. A saved import or a duplicate
 * shows in the import bar. A route that the builder saved shows here until
 * the next write.
 */
const noticeLine = <M>(h: Html.H<M>, notice: Notice, built: string | null) => {
  switch (notice._tag) {
    case "None":
      return built === null
        ? null
        : h.p.attr("role", "status").class("rr-status").children(`Route saved: ${built}`);
    case "Saved":
    case "Exists":
      return null;
    case "Deleted":
      return h.p.attr("role", "status").class("rr-status").children("Route deleted.");
    case "Failed":
      return h.p.attr("role", "alert").class("rr-alert").children(notice.reason);
  }
};

/** The id of the GPX file input, so the visible line of the drop zone can name it. */
const GPX_INPUT_ID = "rr-prep-gpx-input";

/**
 * The GPX import bar: a dashed drop zone with a hidden file input over its
 * whole area, so a click opens the file picker and a dropped file reaches
 * the input. The line `Drop .gpx file or browse` is the label of the
 * input. The last import of this visit shows at the end of the drop zone.
 */
const gpxImport = (h: Html.H<RoutesMessage>, importing: boolean, notice: Notice) =>
  h.div.class("rr-prep-import").children(
    h.a
      .ref(NEW_ROUTE_LINK)
      .attrs({ href: AppRoute.RouteBuilder.href() })
      .class("rr-button", "rr-prep-new-route")
      .children(icon(h, "plus", 14), "New route"),
    h.div.class("rr-prep-drop").children(
      h.div
        .class("rr-prep-drop-zone")
        .attr("aria-busy", ariaFlag(importing))
        .children(
          h.span.class("rr-prep-drop-icon").children(icon(h, "import", 18)),
          h.span
            .class("rr-prep-drop-text")
            .children(
              h.label
                .attr("for", GPX_INPUT_ID)
                .children(
                  importing ? "Importing" : "Drop .gpx file or ",
                  importing ? null : h.span.class("rr-prep-link").children("browse"),
                ),
            ),
          h.input
            .attrs({ id: GPX_INPUT_ID, type: "file", accept: ".gpx,application/gpx+xml" })
            .value("")
            .on("change", ({ files }) => RoutesMessage.ChoseGpx({ files })),
        ),
      notice._tag === "Saved" || notice._tag === "Exists"
        ? h.div
            .class("rr-prep-drop-last")
            .children(
              h.span.class("rr-micro").attr("aria-hidden", "true").children("Last import"),
              h.b
                .attr("role", "status")
                .children(`${notice._tag === "Saved" ? "Saved" : "Duplicate"}: ${notice.name}`),
            )
        : null,
    ),
  );

/** The saved route with an open export dialog, or `null`. */
const exportedRoute = (
  routes: AsyncResult.AsyncResult<{ readonly routes: ReadonlyArray<SavedRoute> }, unknown>,
  routeId: string | null,
): SavedRoute | null =>
  Option.getOrNull(
    Arr.findFirst(shownValue(routes)?.routes ?? [], (route) => route.id === routeId),
  );

/** The export of the route with an open export dialog, or `null`. */
const exportOf = (
  routes: AsyncResult.AsyncResult<{ readonly routes: ReadonlyArray<SavedRoute> }, unknown>,
  routeId: string | null,
): RouteExport | null => {
  const route = exportedRoute(routes, routeId);
  return route === null ? null : savedRouteExport(route);
};

/** The route that takes the place of a deleted one: the next in the list, else the one before it. */
const nextRouteId = (
  routes: AsyncResult.AsyncResult<{ readonly routes: ReadonlyArray<SavedRoute> }, unknown>,
  routeId: string | null,
): string | null => {
  const saved = shownValue(routes)?.routes ?? [];
  return Option.match(
    Arr.findFirstIndex(saved, (route) => route.id === routeId),
    {
      onNone: () => null,
      onSome: (index) => (saved[index + 1] ?? saved[index - 1])?.id ?? null,
    },
  );
};

/** The number of Personal Stretches on each route, by route id. */
const stretchCounts = (
  stretches: ReadonlyArray<{ readonly routeId: string | null }>,
): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const stretch of stretches) {
    if (stretch.routeId !== null) {
      counts.set(stretch.routeId, (counts.get(stretch.routeId) ?? 0) + 1);
    }
  }
  return counts;
};

/**
 * The route library: a GPX import bar, and a card per saved route with its
 * map, shape, distance, the number of Personal Stretches on it, climb, the
 * surface breakdown, a rename, an edit of a drawn route, and a delete with
 * a confirmation.
 */
export const RoutesLibrary = Html.component({
  name: "RoutesLibrary",
  props: Schema.Struct({
    userId: Schema.String,
    saved: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    importing: Schema.Boolean,
    /** The last file that the page sent, by `fileKey`. */
    attempt: Schema.NullOr(attemptOf(Schema.String)),
    confirming: Schema.NullOr(Schema.String),
    deleting: Schema.NullOr(Schema.String),
    focusRouteId: Schema.NullOr(Schema.String),
    notice: Notice,
    exporting: Schema.NullOr(Schema.String),
    /** The route whose Export GPX button opened the dialog last, so the focus returns to it. */
    exportOpener: Schema.NullOr(Schema.String),
    /** The routes with an open rename form. */
    renaming: Schema.Array(Schema.String),
  }),
  message: RoutesMessage,
  // After Back or Forward, no command waits for the answer of a write.
  restore: (model) =>
    model.importing || model.deleting !== null
      ? {
          ...model,
          importing: false,
          deleting: null,
          notice: Notice.Failed({ reason: NO_ANSWER }),
        }
      : model,
  queries: {
    routes: { query: ListRoutes, args: userQueryArgs },
    stretches: { query: ListStretches, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({
      importing: false,
      attempt: null,
      confirming: null,
      deleting: null,
      focusRouteId: null,
      notice: Notice.None(),
      exporting: null,
      exportOpener: null,
      renaming: [],
    }),
    update: {
      ChoseGpx: ($, { files }) => {
        const file = files[0];
        if (file === undefined || $.model.importing) {
          return $.evolve({});
        }
        const problem = sizeProblem(file);
        return problem === null
          ? $.evolve({ importing: true, notice: Notice.None() }).run(
              isRepeat($.model.attempt, fileKey(file))
                ? ImportGpxRoute.make({
                    writer: writerOf($.props.userId),
                    id: $.model.attempt.id,
                    file,
                  })
                : MakeId.make().pipe(Command.map((id) => RoutesMessage.NamedGpx({ id, file }))),
            )
          : $.evolve({ notice: Notice.Failed({ reason: problem }) });
      },
      NamedGpx: ($, { id, file }) =>
        $.evolve({ attempt: () => ({ id, content: fileKey(file) }) }).run(
          ImportGpxRoute.make({ writer: writerOf($.props.userId), id, file }),
        ),
      SavedRoute: ($, { name }) =>
        $.evolve({ importing: false, attempt: () => null, notice: Notice.Saved({ name }) }),
      KnownRoute: ($, { name }) =>
        $.evolve({ importing: false, attempt: () => null, notice: Notice.Exists({ name }) }),
      FailedRoute: ($, { reason }) =>
        $.evolve({
          importing: false,
          attempt: (attempt) => attemptAfter(attempt, reason),
          notice: Notice.Failed({ reason }),
        }),
      AskedDelete: ($, { routeId }) =>
        $.evolve({ confirming: routeId, focusRouteId: routeId, notice: Notice.None() }).run(
          HtmlCommand.focus(KEEP_ROUTE_BUTTON, () => Component.noop),
        ),
      CancelledDelete: ($) =>
        $.evolve({ confirming: null }).run(
          HtmlCommand.focus(DELETE_ROUTE_BUTTON, () => Component.noop),
        ),
      ConfirmedDelete: ($, { routeId }) =>
        $.model.deleting === null
          ? $.evolve({ deleting: routeId }).run(
              DeleteRoute.make({ writer: writerOf($.props.userId), routeId }),
            )
          : $.evolve({}),
      DeletedRoute: ($) => {
        const focusRouteId = nextRouteId($.queries.routes, $.model.deleting);
        return $.evolve({
          deleting: null,
          // The runner can ask about another route while this one goes away.
          confirming: (routeId) => (routeId === $.model.deleting ? null : routeId),
          focusRouteId,
          notice: Notice.Deleted(),
        }).run(
          focusRouteId === null
            ? focusWhenLost(NEW_ROUTE_LINK)
            : focusWhenLost(DELETE_ROUTE_BUTTON),
        );
      },
      FailedDelete: ($, { reason }) =>
        $.evolve({ deleting: null, notice: Notice.Failed({ reason }) }),
      AskedRename: ($, { routeId }) =>
        $.evolve({
          renaming: (open) => [...open, routeId],
          confirming: null,
          notice: Notice.None(),
        }),
      ClosedRename: ($, { routeId }) =>
        $.evolve({ renaming: (open) => Arr.filter(open, (id) => id !== routeId) }).run(
          focusWhenLost(RENAME_ROUTE_BUTTON.at(routeId)),
        ),
      AskedExport: ($, { routeId }) => $.evolve({ exporting: routeId, exportOpener: routeId }),
      ClosedExport: ($) =>
        $.evolve({ exporting: null }).run(
          HtmlCommand.focus(EXPORT_ROUTE_BUTTON, () => Component.noop),
        ),
      DownloadedExport: ($) => {
        const route = exportedRoute($.queries.routes, $.model.exporting);
        const step = $.evolve({ exporting: null });
        return route === null
          ? step
          : step.run(
              DownloadGpx.make(routeGpxFile(savedRouteExport(route))).pipe(Command.asNoop),
              HtmlCommand.focus(EXPORT_ROUTE_BUTTON, () => Component.noop),
            );
      },
    },
    view: (h, model) => {
      const unit = unitOf(h.queries.settings);
      const stretches = shownValue(h.queries.stretches);
      const counts = stretches === null ? null : stretchCounts(stretches.stretches);
      return h.section
        .class("rr-stack", "rr-prep-routes")
        .attr("aria-label", "Routes")
        .children(
          gpxImport(h, model.importing, model.notice),
          noticeLine(h, model.notice, h.props.saved),
          oldBanner(h, [h.queries.routes, h.queries.stretches, h.queries.settings]),
          unreadableNotice(h, "route", shownValue(h.queries.routes)?.unreadableIds),
          AsyncResult.match(keptResult(h.queries.routes), {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) =>
              value.routes.length === 0
                ? h.p.class("rr-muted").children("No saved routes.")
                : h.div.class("rr-prep-route-grid").children(
                    Arr.map(value.routes, (route) =>
                      routeCard(
                        h,
                        route,
                        counts === null ? null : (counts.get(route.id) ?? 0),
                        model.confirming,
                        model.deleting,
                        model.focusRouteId,
                        model.exportOpener,
                        unit,
                        speedOf(h.queries.routes),
                        isOld(h.queries.routes),
                        Arr.contains(model.renaming, route.id)
                          ? RenameForm(h, {
                              key: `rename-${route.id}`,
                              props: {
                                userId: h.props.userId,
                                kind: "route",
                                id: route.id,
                                name: route.name,
                                changeSeq: route.changeSeq,
                                shown: h.props.shown,
                              },
                              onEmit: () => RoutesMessage.ClosedRename({ routeId: route.id }),
                            })
                          : null,
                      ),
                    ),
                  ),
          }),
          exportDialog(
            h,
            h.props.shown ? exportOf(h.queries.routes, model.exporting) : null,
            {
              cancel: RoutesMessage.ClosedExport(),
              download: RoutesMessage.DownloadedExport(),
            },
            unit,
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListRoutes.layer,
        ListStretches.layer,
        GetSettings.layer,
        ImportGpxRoute.layer,
        DeleteRoute.layer,
      ),
    ),
  );

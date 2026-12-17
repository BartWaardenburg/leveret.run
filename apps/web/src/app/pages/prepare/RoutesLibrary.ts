import type { RouteShape, SavedRoute } from "@leveret/contract/Routes";
import { palette } from "@leveret/tokens/tokens";
import { icon } from "@leveret/ui/components/icons";
import { breakdownBar } from "@leveret/ui/components/InstrumentMarks";
import { projectRoute, routeSegments } from "@leveret/ui/geometry/route";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { decodePolyline, routeFromGpx } from "../../gpx.ts";
import {
  LeveretClient,
  ListRoutes,
  RoutesTag,
  writeFailureText,
  userQueryArgs,
} from "../../leveret.ts";
import { ariaFlag, cardHeading, loading, readFailure } from "../../view.ts";

/** The largest GPX file that the page reads: 5 MB. */
const MAX_GPX_BYTES = 5 * 1024 * 1024;

/** The name of each route shape. */
const SHAPE_NAMES: Readonly<Record<RouteShape, string>> = {
  loop: "Loop",
  out_and_back: "Out and back",
  point_to_point: "Point to point",
};

/** The last outcome of a write, shown under the head of the library. */
const Notice = UiSchema.TaggedEnum({
  None: {},
  Saved: { name: Schema.String },
  Deleted: {},
  Failed: { reason: Schema.String },
});

type Notice = typeof Notice.Type;

const RoutesMessage = UiSchema.TaggedEnum({
  ChoseGpx: { files: Schema.Array(Schema.instanceOf(File)) },
  SavedRoute: { name: Schema.String },
  FailedRoute: { reason: Schema.String },
  AskedDelete: { routeId: Schema.String },
  CancelledDelete: {},
  ConfirmedDelete: { routeId: Schema.String },
  DeletedRoute: {},
  FailedDelete: { reason: Schema.String },
});

type RoutesMessage = typeof RoutesMessage.Type;

/** Reads one GPX file in the browser and saves its route with `POST /routes`. */
class ImportGpxRoute extends Command.Service<ImportGpxRoute>()("leveret/ImportGpxRoute", {
  args: { file: Schema.instanceOf(File) },
  success: RoutesMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ file }) =>
        Effect.gen(function* () {
          const text = yield* HtmlFiles.readAsText(file);
          const parsed = routeFromGpx(text, file.name);
          if (!parsed.ok) {
            return RoutesMessage.FailedRoute({ reason: parsed.reason });
          }
          const { route } = yield* client.routes.create({ payload: parsed.route });
          return RoutesMessage.SavedRoute({ name: route.name });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(RoutesMessage.FailedRoute({ reason: writeFailureText(error) })),
          ),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes one saved route with `DELETE /routes/:routeId`. */
class DeleteRoute extends Command.Service<DeleteRoute>()("leveret/DeleteRoute", {
  args: { routeId: Schema.String },
  success: RoutesMessage,
  invalidates: () => [RoutesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ routeId }) =>
        client.routes.remove({ params: { routeId } }).pipe(
          Effect.match({
            onSuccess: () => RoutesMessage.DeletedRoute(),
            onFailure: (error) => RoutesMessage.FailedDelete({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Why a chosen GPX file cannot be read, or `null` when its size is in range. */
const sizeProblem = (file: File): string | null => {
  if (file.size === 0) {
    return "The file is empty.";
  }
  return file.size > MAX_GPX_BYTES ? "The file is larger than 5 MB." : null;
};

/** The frame of a route outline, in pixels. */
const THUMB_FRAME = { width: 72, height: 72, padding: 6 };

/** The outline of a saved route from its polyline, or a route icon without one. */
const routeOutline = <M>(h: Html.H<M>, route: SavedRoute) => {
  const points = decodePolyline(route.polyline);
  const projected = projectRoute(
    Arr.map(points, (point) => point.lat),
    Arr.map(points, (point) => point.lon),
    THUMB_FRAME,
  );
  const segments =
    projected === null
      ? []
      : routeSegments(
          projected,
          Arr.map(projected, () => "run" as const),
        );
  return h.div.class("rr-route-thumb").children(
    segments.length === 0
      ? icon(h, "route", 28)
      : h.svg
          .attrs({
            viewBox: `0 0 ${THUMB_FRAME.width} ${THUMB_FRAME.height}`,
            width: String(THUMB_FRAME.width),
            height: String(THUMB_FRAME.height),
            "aria-hidden": "true",
          })
          .children(
            Arr.map(segments, (segment, index) =>
              h.path.key(String(index)).attrs({
                d: segment.d,
                fill: "none",
                stroke: palette.olive,
                "stroke-width": "2.2",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
              }),
            ),
          ),
  );
};

/** The Keep button inside the active delete confirmation. */
const KEEP_ROUTE_BUTTON = Html.ref("RouteDeleteKeep", "button");

/** The Delete button of the route whose confirmation was just cancelled. */
const DELETE_ROUTE_BUTTON = Html.ref("RouteDeleteTrigger", "button");

/** The delete action of a route card: a quiet button, or the confirmation. */
const deleteControl = (
  h: Html.H<RoutesMessage>,
  route: SavedRoute,
  confirming: string | null,
  deleting: string | null,
  focusRouteId: string | null,
) =>
  confirming === route.id
    ? h.div
        .class("rr-confirm")
        .attr("role", "group")
        .attr("aria-label", `Delete ${route.name}`)
        .children(
          h.b(`Delete ${route.name}?`),
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-danger", "rr-button-sm")
            .disabled(deleting === route.id)
            .on("click", RoutesMessage.ConfirmedDelete({ routeId: route.id }))
            .children(deleting === route.id ? "Deleting" : "Delete route"),
          h.button
            .ref(KEEP_ROUTE_BUTTON)
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", RoutesMessage.CancelledDelete())
            .children("Keep"),
        )
    : (focusRouteId === route.id ? h.button.ref(DELETE_ROUTE_BUTTON) : h.button)
        .attrs({ type: "button", "aria-label": `Delete ${route.name}` })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", RoutesMessage.AskedDelete({ routeId: route.id }))
        .children(icon(h, "trash", 14), "Delete");

/** One saved route: the outline, the numbers, the shape, the breakdowns and the delete action. */
const routeCard = (
  h: Html.H<RoutesMessage>,
  route: SavedRoute,
  confirming: string | null,
  deleting: string | null,
  focusRouteId: string | null,
) =>
  h.article
    .key(route.id)
    .class("rr-card", "rr-card-pad", "rr-route-card")
    .attr("aria-label", route.name)
    .children(
      routeOutline(h, route),
      h.div
        .style({ minWidth: "0" })
        .children(
          h.h3(route.name),
          h.dl
            .class("rr-stat-line")
            .children(
              h.div(h.dt("Distance"), h.dd(`${numberText(route.distanceM / 1000, 2)} km`)),
              h.div(h.dt("Gain"), h.dd(`${numberText(route.elevationGainM)} m`)),
            ),
          h.span.class("rr-shape").style({ marginTop: "8px" }).children(SHAPE_NAMES[route.shape]),
        ),
      h.div
        .class("rr-breakdowns")
        .children(
          breakdownBar(h, "Waytype", route.waytypeBreakdown),
          breakdownBar(h, "Surface", route.surfaceBreakdown),
        ),
      h.div
        .class("rr-card-actions")
        .children(deleteControl(h, route, confirming, deleting, focusRouteId)),
    );

/** The outcome line of the last write, or `null`. */
const noticeLine = <M>(h: Html.H<M>, notice: Notice) => {
  switch (notice._tag) {
    case "None":
      return null;
    case "Saved":
      return h.p.attr("role", "status").class("rr-status").children(`Saved: ${notice.name}`);
    case "Deleted":
      return h.p.attr("role", "status").class("rr-status").children("Route deleted.");
    case "Failed":
      return h.p.attr("role", "alert").class("rr-alert").children(notice.reason);
  }
};

/**
 * The GPX upload: a hidden file input inside a button-styled label. The
 * label text names the input, and the label shows the focus ring of the
 * input.
 */
const gpxUpload = (h: Html.H<RoutesMessage>, importing: boolean) =>
  h.label
    .class("rr-button", "rr-file-button")
    .attr("aria-busy", ariaFlag(importing))
    .children(
      icon(h, "import", 16),
      importing ? "Importing" : "Import GPX",
      h.input
        .attrs({ type: "file", accept: ".gpx,application/gpx+xml" })
        .value("")
        .on("change", ({ files }) => RoutesMessage.ChoseGpx({ files })),
    );

/**
 * The route library: each saved route with its outline, distance, gain,
 * shape, and its waytype and surface breakdowns, a GPX import and a delete
 * with a confirmation.
 */
export const RoutesLibrary = Html.component({
  name: "RoutesLibrary",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    importing: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
    deleting: Schema.NullOr(Schema.String),
    focusRouteId: Schema.NullOr(Schema.String),
    notice: Notice,
  }),
  message: RoutesMessage,
  queries: { routes: { query: ListRoutes, args: userQueryArgs } },
})
  .make({
    init: () => ({
      importing: false,
      confirming: null,
      deleting: null,
      focusRouteId: null,
      notice: Notice.None(),
    }),
    update: {
      ChoseGpx: ($, { files }) => {
        const file = files[0];
        if (file === undefined || $.model.importing) {
          return $.evolve({});
        }
        const problem = sizeProblem(file);
        return problem === null
          ? $.evolve({ importing: true, notice: Notice.None() }).run(ImportGpxRoute.make({ file }))
          : $.evolve({ notice: Notice.Failed({ reason: problem }) });
      },
      SavedRoute: ($, { name }) => $.evolve({ importing: false, notice: Notice.Saved({ name }) }),
      FailedRoute: ($, { reason }) =>
        $.evolve({ importing: false, notice: Notice.Failed({ reason }) }),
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
          ? $.evolve({ deleting: routeId }).run(DeleteRoute.make({ routeId }))
          : $.evolve({}),
      DeletedRoute: ($) =>
        $.evolve({
          deleting: null,
          confirming: null,
          focusRouteId: null,
          notice: Notice.Deleted(),
        }),
      FailedDelete: ($, { reason }) =>
        $.evolve({ deleting: null, notice: Notice.Failed({ reason }) }),
    },
    view: (h, model) =>
      h.section
        .class("rr-stack")
        .attr("aria-label", "Routes")
        .children(
          h.div
            .class("rr-card-head")
            .style({ margin: "0" })
            .children(
              cardHeading(h, "Saved routes"),
              h.div.class("rr-actions").children(gpxUpload(h, model.importing)),
            ),
          noticeLine(h, model.notice),
          AsyncResult.match(h.queries.routes, {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) =>
              value.routes.length === 0
                ? h.p.class("rr-muted").children("No saved routes.")
                : h.div
                    .class("rr-route-list")
                    .children(
                      Arr.map(value.routes, (route) =>
                        routeCard(h, route, model.confirming, model.deleting, model.focusRouteId),
                      ),
                    ),
          }),
        ),
  })
  .pipe(
    Component.provide(Layer.mergeAll(ListRoutes.layer, ImportGpxRoute.layer, DeleteRoute.layer)),
  );

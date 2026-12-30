/**
 * The inspector of the route builder, as Paper W4-02 draws it: the name,
 * the distance and the climb, the shape and the point count, the path
 * preference, the snap to paths, the waypoint list, the save, and the GPX export. The waypoint list is
 * the full keyboard path of the builder.
 */
import type { RoutePreference } from "@leveret/contract/Routing";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import { Html } from "effect/ui/html";
import { numberText } from "../../format.ts";
import { AppRoute } from "../../routes.ts";
import { distanceNumber, distanceText } from "../../units.ts";
import { ariaFlag } from "../../view.ts";
import { CHANGED_ELSEWHERE } from "../../write.ts";
import { BuilderMessage, nudgeFor, type SaveState } from "./builderState.ts";

/** One row of the waypoint list. */
interface WaypointRow {
  readonly id: string;
  readonly distanceM: number;
}

/** What the inspector shows. */
export interface InspectorView {
  readonly name: string;
  readonly unit: DistanceUnit;
  readonly distanceM: number | null;
  /** The climb and the descent, or `null` for a route without terrain data. */
  readonly climb: { readonly gainM: number; readonly lossM: number } | null;
  readonly shapeText: string | null;
  readonly preference: RoutePreference;
  readonly snapToPaths: boolean;
  readonly waypoints: ReadonlyArray<WaypointRow>;
  readonly selectedId: string | null;
  readonly nudging: string | null;
  /** The waypoint whose Remove button takes the focus. */
  readonly focusId: string | null;
  readonly canSave: boolean;
  /** The label of the reason that the route cannot save, or `null`. */
  readonly blocked: string | null;
  readonly save: SaveState;
}

/** The id of the name field, so its label names it. */
const NAME_INPUT_ID = "rr-builder-name";

/** The choices of the preference control. */
const PREFERENCES: ReadonlyArray<{ readonly value: RoutePreference; readonly name: string }> = [
  { value: "pedestrian", name: "Paved" },
  { value: "trail", name: "Trail" },
];

/** One readout: the micro label, the number with its unit, and a muted line. */
const readout = (
  h: Html.H<BuilderMessage>,
  label: string,
  value: string,
  unit: string,
  detail: string | null,
) =>
  h.div
    .class("rr-builder-readout")
    .children(
      h.dt.class("rr-micro").children(label),
      h.dd(value, unit === "" ? null : h.small(` ${unit}`)),
      detail === null ? null : h.dd.class("rr-builder-readout-detail").children(detail),
    );

/** The Remove button that takes the focus after the waypoint before it went away. */
export const REMOVE_WAYPOINT_REF = Html.ref("BuilderRemoveWaypoint", "button");

/** The buttons of one waypoint row: move earlier, move later, nudge, and remove. */
const rowActions = (
  h: Html.H<BuilderMessage>,
  row: WaypointRow,
  index: number,
  count: number,
  nudging: boolean,
  focused: boolean,
) => {
  const number = index + 1;
  return h.div.class("rr-builder-row-actions").children(
    h.button
      .attrs({ type: "button", "aria-label": `Move waypoint ${number} earlier` })
      .disabled(index === 0)
      .on("click", BuilderMessage.MovedEarlier({ id: row.id }))
      .children("Earlier"),
    h.button
      .attrs({ type: "button", "aria-label": `Move waypoint ${number} later` })
      .disabled(index === count - 1)
      .on("click", BuilderMessage.MovedLater({ id: row.id }))
      .children("Later"),
    h.button
      .attrs({
        type: "button",
        "aria-label": `Nudge waypoint ${number}`,
        "aria-pressed": ariaFlag(nudging),
      })
      .on("click", BuilderMessage.ToggledNudge({ id: row.id }))
      .on(
        "keydown",
        ({ key, shift }) => (nudging ? (nudgeFor(row.id, key, shift) ?? undefined) : undefined),
        { preventDefault: true },
      )
      .children("Nudge"),
    (focused ? h.button.ref(REMOVE_WAYPOINT_REF) : h.button)
      .attrs({ type: "button", "aria-label": `Remove waypoint ${number}` })
      .on("click", BuilderMessage.Removed({ id: row.id }))
      .children("Remove"),
  );
};

/** The waypoint list: the number, the distance from the start, and the row actions. */
const waypointList = (h: Html.H<BuilderMessage>, view: InspectorView) =>
  view.waypoints.length === 0
    ? h.p.class("rr-muted").children("No waypoints.")
    : h.ol.class("rr-builder-waypoints").children(
        Arr.map(view.waypoints, (row, index) =>
          h.li
            .key(row.id)
            .attrs({
              "aria-label": `Waypoint ${index + 1}, ${distanceText(row.distanceM, view.unit)}`,
              "data-selected": ariaFlag(row.id === view.selectedId),
            })
            .children(
              h.button
                .class("rr-builder-pin")
                .attrs({ type: "button", "aria-label": `Select waypoint ${index + 1}` })
                .on("click", BuilderMessage.ChoseWaypoint({ id: row.id }))
                .children(String(index + 1)),
              h.span
                .class("rr-builder-row-distance")
                .children(distanceNumber(row.distanceM, view.unit), h.small(` ${view.unit}`)),
              rowActions(
                h,
                row,
                index,
                view.waypoints.length,
                view.nudging === row.id,
                view.focusId === row.id,
              ),
            ),
        ),
      );

/** The Save button. It takes the focus after a save that failed. */
export const SAVE_ROUTE_REF = Html.ref("BuilderSave", "button");

/** The Export GPX button. It takes the focus when its dialog closes. */
export const EXPORT_ROUTE_REF = Html.ref("BuilderExport", "button");

/** The reason that the route is not saved, or `null`. */
const failureOf = (save: SaveState): string | null => {
  switch (save._tag) {
    case "Failed":
      return save.reason;
    case "Conflicted":
      return CHANGED_ELSEWHERE;
    case "Gone":
      return "Deleted elsewhere";
    default:
      return null;
  }
};

/** The label of the Save button. Without its saved route, the drawing can only be a new one. */
const saveLabel = (save: SaveState): string => {
  switch (save._tag) {
    case "Sending":
    case "Finished":
      return "Saving";
    case "Gone":
      return "Save as new route";
    default:
      return "Save route";
  }
};

/** Tells if a save is on its way, or done with the page about to leave. */
export const isSaving = (save: SaveState): boolean =>
  save._tag === "Sending" || save._tag === "Finished";

/** The alert of a save that failed, and the way to the version of the other device. */
const saveProblem = (h: Html.H<BuilderMessage>, save: SaveState) => {
  const failure = failureOf(save);
  return [
    failure === null ? null : h.p.attr("role", "alert").class("rr-alert").children(failure),
    save._tag === "Conflicted"
      ? h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .on("click", BuilderMessage.Reloaded())
          .children("Load saved route")
      : null,
  ];
};

/** The inspector of the route builder. */
export const builderInspector = (
  h: Html.H<BuilderMessage>,
  view: InspectorView,
): Html.Element<BuilderMessage, never, Html.Events, HTMLElement, "aside"> =>
  h.aside
    .class("rr-builder-inspector")
    .attr("aria-label", "Route")
    .children(
      h.div.class("rr-builder-name").children(
        h.label.attr("for", NAME_INPUT_ID).class("rr-micro").children("Route name"),
        h.input
          .attrs({ id: NAME_INPUT_ID, type: "text", placeholder: "New route", maxlength: "80" })
          .value(view.name)
          .on("input", ({ value }) => BuilderMessage.EditedName({ name: value })),
      ),
      h.dl
        .class("rr-builder-readouts")
        .children(
          readout(
            h,
            "Distance",
            distanceNumber(view.distanceM, view.unit),
            view.distanceM === null ? "" : view.unit,
            view.shapeText,
          ),
          view.climb === null
            ? readout(h, "Climb", "-", "", view.distanceM === null ? null : "No terrain data")
            : readout(
                h,
                "Climb",
                `+${numberText(view.climb.gainM)}`,
                "m",
                `-${numberText(view.climb.lossM)} m descent`,
              ),
        ),
      h.div
        .class("rr-builder-prefer")
        .attrs({ role: "group", "aria-label": "Prefer" })
        .children(
          h.span.class("rr-micro").attr("aria-hidden", "true").children("Prefer"),
          h.div.class("rr-set-seg").children(
            Arr.map(PREFERENCES, (choice) =>
              h.button
                .key(choice.value)
                .attrs({
                  type: "button",
                  "aria-pressed": ariaFlag(view.preference === choice.value),
                })
                .on("click", BuilderMessage.ChosePreference({ preference: choice.value }))
                .children(choice.name),
            ),
          ),
        ),
      h.button
        .class("rr-builder-snap")
        .attrs({ type: "button", "aria-pressed": ariaFlag(view.snapToPaths) })
        .on("click", BuilderMessage.ToggledSnap())
        .children("Snap to paths"),
      h.div
        .class("rr-builder-list")
        .children(h.h2.class("rr-card-title").children("Waypoints"), waypointList(h, view)),
      ...saveProblem(h, view.save),
      view.blocked === null ? null : h.p.class("rr-alert").children(view.blocked),
      h.div.class("rr-builder-actions").children(
        h.a
          .attrs({ href: AppRoute.Prepare.href() })
          .class("rr-button", "rr-button-quiet")
          .children("Cancel"),
        h.button
          .ref(SAVE_ROUTE_REF)
          .attrs({ type: "button", "aria-busy": ariaFlag(isSaving(view.save)) })
          .class("rr-button")
          .disabled(!view.canSave || isSaving(view.save))
          .on("click", BuilderMessage.ClickedSave())
          .children(saveLabel(view.save)),
        h.button
          .ref(EXPORT_ROUTE_REF)
          .attrs({ type: "button" })
          .class("rr-button", "rr-button-quiet", "rr-builder-export")
          .disabled(!view.canSave)
          .on("click", BuilderMessage.OpenedExport({ opener: "inspector" }))
          .children("Export GPX"),
      ),
    );

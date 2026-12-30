/** The messages of the route builder for the events of its two maps. */
import type { SketchEvent } from "../../map/SketchMap.ts";
import { BuilderMessage } from "./builderState.ts";

/** What the map tells the builder. */
type MapEvent =
  | { readonly _tag: "MapReadied" }
  | { readonly _tag: "MapFailed" }
  | { readonly _tag: "CameraMoved"; readonly lon: number; readonly lat: number }
  | { readonly _tag: "Clicked"; readonly lon: number; readonly lat: number }
  | {
      readonly _tag: "WaypointMoved";
      readonly id: string;
      readonly lon: number;
      readonly lat: number;
    }
  | { readonly _tag: "WaypointSelected"; readonly id: string }
  | {
      readonly _tag: "WaypointInserted";
      readonly lon: number;
      readonly lat: number;
      readonly anchorLon: number;
      readonly anchorLat: number;
    }
  | { readonly _tag: "LensChosen" };

/** The builder message of a map event. */
export const mapMessage = (event: MapEvent): BuilderMessage | undefined => {
  switch (event._tag) {
    case "MapReadied":
      return BuilderMessage.ReadiedMap();
    case "MapFailed":
      return BuilderMessage.LostMap();
    case "CameraMoved":
      return BuilderMessage.MovedCamera({ lon: event.lon, lat: event.lat });
    case "Clicked":
      return BuilderMessage.ClickedMap({ lon: event.lon, lat: event.lat });
    case "WaypointMoved":
      return BuilderMessage.DraggedWaypoint({ id: event.id, lon: event.lon, lat: event.lat });
    case "WaypointSelected":
      return BuilderMessage.ChoseWaypoint({ id: event.id });
    case "WaypointInserted": {
      const { anchorLat, anchorLon, lat, lon } = event;
      return BuilderMessage.InsertedWaypoint({ lon, lat, anchorLon, anchorLat });
    }
    case "LensChosen":
      return undefined;
  }
};

/** The builder message of an event of the sketch map. */
export const sketchMessage = (event: SketchEvent): BuilderMessage => {
  switch (event._tag) {
    case "ViewMoved":
      return BuilderMessage.MovedSketch({ view: event.view });
    case "Clicked":
      return BuilderMessage.ClickedMap({ lon: event.lon, lat: event.lat, view: event.view });
    case "WaypointMoved":
      return BuilderMessage.DraggedWaypoint({
        id: event.id,
        lon: event.lon,
        lat: event.lat,
        view: event.view,
      });
    case "WaypointSelected":
      return BuilderMessage.ChoseWaypoint({ id: event.id });
    case "WaypointInserted": {
      const { anchorLat, anchorLon, lat, lon, view } = event;
      return BuilderMessage.InsertedWaypoint({ lon, lat, anchorLon, anchorLat, view });
    }
    case "Resized":
      return BuilderMessage.ResizedSketch({ width: event.width, height: event.height });
  }
};

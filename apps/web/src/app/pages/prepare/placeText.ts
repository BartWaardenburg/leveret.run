/** The words and the numbers of the place search: the coordinates in a text, and the row and the zoom of a place. */
import {
  MAP_PLACES_MAX_QUERY_LENGTH,
  MAP_PLACES_MIN_QUERY_LENGTH,
  type MapPlace,
  type MapPlaceKind,
} from "@leveret/contract/Maps";
import * as Str from "effect/String";

/** A position to move the map to. */
interface Position {
  readonly lat: number;
  readonly lon: number;
}

/** One row of the search list, and the camera that it gives. */
export interface PlaceOption extends Position {
  readonly name: string;
  readonly detail: string;
  readonly zoom: number;
}

/** The zoom of a village, of a smaller place, and of typed coordinates. */
const NEAR_ZOOM = 14;

/** The name and the zoom of each kind of place. */
const KINDS: Readonly<Record<MapPlaceKind, { readonly name: string; readonly zoom: number }>> = {
  city: { name: "City", zoom: 11 },
  town: { name: "Town", zoom: 12 },
  village: { name: "Village", zoom: NEAR_ZOOM },
  neighbourhood: { name: "Neighbourhood", zoom: NEAR_ZOOM },
  park: { name: "Park", zoom: NEAR_ZOOM },
  forest: { name: "Forest", zoom: NEAR_ZOOM },
  heath: { name: "Heath", zoom: NEAR_ZOOM },
  water: { name: "Water", zoom: NEAR_ZOOM },
};

/** The row of a found place. */
export const placeOption = ({ kind, lat, lon, name, region }: MapPlace): PlaceOption => ({
  name,
  detail: region === "" ? KINDS[kind].name : `${KINDS[kind].name}, ${region}`,
  lat,
  lon,
  zoom: KINDS[kind].zoom,
});

/** A latitude and a longitude in degrees, with a comma or a space between them. */
const COORDINATES = /^([-+]?\d{1,2}(?:\.\d*)?)(?:\s*,\s*|\s+)([-+]?\d{1,3}(?:\.\d*)?)$/u;

/** The part of coordinates before the first digit of the longitude. */
const COORDINATES_START = /^[-+]?\d{1,2}(?:\.\d*)?[\s,]*[-+]?$/u;

/** The row of a text such as `52.12, 5.87`, or `null` for a text that is not a position. */
export const coordinateOption = (text: string): PlaceOption | null => {
  const [, latText, lonText] = COORDINATES.exec(Str.trim(text)) ?? [];
  if (latText === undefined || lonText === undefined) {
    return null;
  }
  const lat = Number(latText);
  const lon = Number(lonText);
  return Math.abs(lat) > 90 || Math.abs(lon) > 180
    ? null
    : { name: `${lat}, ${lon}`, detail: "Coordinates", lat, lon, zoom: NEAR_ZOOM };
};

/** The query of a text for the API, or `null` for coordinates and for a text that is too short or too long. */
export const placeQuery = (text: string): string | null => {
  const query = Str.trim(text);
  return query.length < MAP_PLACES_MIN_QUERY_LENGTH ||
    query.length > MAP_PLACES_MAX_QUERY_LENGTH ||
    COORDINATES_START.test(query) ||
    coordinateOption(query) !== null
    ? null
    : query;
};

/** The `near` value of the API. The map repeats the world, so its longitude can be outside 180 degrees. */
export const nearText = ({ lat, lon }: Position): string => {
  const wrapped = lon - 360 * Math.floor((lon + 180) / 360);
  return `${wrapped.toFixed(4)},${lat.toFixed(4)}`;
};

/**
 * The direction chevron of the route line, as one image for the web and the
 * phone. `pnpm tokens:write` writes the same pixels to the Swift tokens.
 */
import * as Arr from "effect/Array";

/** The image id of the direction chevron. Each client adds the image to its map. */
export const MAP_CHEVRON_IMAGE = "leveret-chevron";

/** The width and the height of the chevron image, in pixels. */
export const MAP_CHEVRON_SIZE = 12;

const CHEVRON_POINTS = [
  [4.5, 3.6],
  [7.5, 6],
  [4.5, 8.4],
] as const;

/** The centre line of the chevron in its image: an open "V" that points along the route. */
export const MAP_CHEVRON_PATH = `M${Arr.join(
  Arr.map(CHEVRON_POINTS, ([x, y]) => `${x} ${y}`),
  " L",
)}`;

/** Half the 1.4 px stroke of the chevron. */
const CHEVRON_HALF_STROKE = 0.7;

/** MapLibre puts the edge of a distance field image at this alpha. */
const SDF_EDGE = 0.75;

/** MapLibre maps this distance, in pixels, to the full alpha range. */
const SDF_RANGE = 8;

type Point = readonly [x: number, y: number];

const segmentDistance = ([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number => {
  const [dx, dy] = [bx - ax, by - ay];
  const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
  const share = Math.min(1, Math.max(0, along));
  return Math.hypot(x - ax - share * dx, y - ay - share * dy);
};

/**
 * The alpha of each pixel of the chevron image, from 0 to 255, row by row.
 * The image is a signed distance field, so a map can give it any colour and
 * it stays sharp at each pixel ratio.
 */
export const mapChevronAlpha: ReadonlyArray<number> = Arr.makeBy(
  MAP_CHEVRON_SIZE * MAP_CHEVRON_SIZE,
  (index) => {
    const pixel: Point = [
      (index % MAP_CHEVRON_SIZE) + 0.5,
      Math.floor(index / MAP_CHEVRON_SIZE) + 0.5,
    ];
    const [tail, tip, end] = CHEVRON_POINTS;
    const distance =
      Math.min(segmentDistance(pixel, tail, tip), segmentDistance(pixel, tip, end)) -
      CHEVRON_HALF_STROKE;
    return Math.round(255 * Math.min(1, Math.max(0, SDF_EDGE - distance / SDF_RANGE)));
  },
);

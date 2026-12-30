/** The searches of the scrub: the nearest entry of an ascending row, and the nearest place on the screen. */

/** The index of the value nearest to `target` in an ascending row, or -1 for an empty row. */
export const nearestSorted = (
  length: number,
  valueAt: (index: number) => number,
  target: number,
): number => {
  if (length === 0) {
    return -1;
  }
  let low = 0;
  let high = length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (valueAt(middle) < target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low > 0 && target - valueAt(low - 1) <= valueAt(low) - target ? low - 1 : low;
};

/**
 * The index of the place nearest to `x` and `y` and at most `reach` away, or
 * -1. `places` holds the x and the y of each place in turn.
 */
export const nearestPlace = (places: Float64Array, x: number, y: number, reach: number): number => {
  let nearest = -1;
  let best = reach * reach;
  for (let index = 0; index * 2 + 1 < places.length; index += 1) {
    const dx = (places[index * 2] ?? Number.NaN) - x;
    const dy = (places[index * 2 + 1] ?? Number.NaN) - y;
    const away = dx * dx + dy * dy;
    if (away < best || (nearest === -1 && away <= best)) {
      best = away;
      nearest = index;
    }
  }
  return nearest;
};

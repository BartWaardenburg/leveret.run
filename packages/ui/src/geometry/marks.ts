/** Which marks of a map show, for the drawn maps and the live maps. */
import * as Arr from "effect/Array";
import type { RoutePoint } from "./route.ts";

/**
 * The marks at least `gap` from each mark before them. Marks of a route with
 * laps lie on one place, and the first one keeps its label.
 */
export const clearMarks = <T extends RoutePoint>(
  marks: ReadonlyArray<T>,
  gap: number,
): ReadonlyArray<T> => {
  const kept: Array<T> = [];
  for (const mark of marks) {
    if (Arr.every(kept, (other) => Math.hypot(mark.x - other.x, mark.y - other.y) >= gap)) {
      kept.push(mark);
    }
  }
  return kept;
};

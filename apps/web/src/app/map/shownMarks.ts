/** The marks of a map that do not cover each other. */
import { clearMarks } from "@leveret/ui/geometry/marks";
import type { RoutePoint } from "@leveret/ui/geometry/route";
import * as Arr from "effect/Array";
import type { MapData } from "./mapData.ts";

/** The space between two marks, in pixels: the size of the largest mark. */
const PIN_GAP = 24;

/** The marks that show at a zoom: a distance pin on the start, the finish or an earlier pin does not. */
export const shownMarks = (
  marks: MapData["marks"],
  toPixels: (mark: MapData["marks"][number]) => RoutePoint,
): MapData["marks"] => {
  const [ends, pins] = [
    Arr.filter(marks, ({ kind }) => kind !== "distance"),
    Arr.filter(marks, ({ kind }) => kind === "distance"),
  ];
  // The first mark of a place stays, so the start and the finish come before the pins.
  const placed = Arr.map([...ends, ...pins], (mark) => {
    const { x, y } = toPixels(mark);
    return { mark, x, y };
  });
  const clear = Arr.map(clearMarks(placed, PIN_GAP), ({ mark }) => mark);
  return Arr.filter(marks, (mark) => mark.kind !== "distance" || Arr.contains(clear, mark));
};

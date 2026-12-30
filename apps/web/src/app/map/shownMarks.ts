/** The places of the marks of a map, so that they do not cover each other. */
import { clearMarks } from "@leveret/ui/geometry/marks";
import type { RoutePoint } from "@leveret/ui/geometry/route";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { MapData } from "./mapData.ts";
import type { MapOptions } from "./protocol.ts";

/** The diameter of the start and the finish mark, in pixels. */
export const END_MARK_SIZE = 20;

/** The space between two marks, in pixels: the size of the largest mark. */
const PIN_GAP = END_MARK_SIZE;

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

/**
 * How far the start and the finish move from their places so that the two do
 * not cover each other. On one place, as on a loop, the start goes to the
 * left and the finish to the right.
 */
export const endOffsets: MapOptions["endOffsets"] = (marks, toPixels) => {
  const start = Arr.findFirst(marks, ({ kind }) => kind === "start");
  const finish = Arr.findFirst(marks, ({ kind }) => kind === "finish");
  if (Option.isNone(start) || Option.isNone(finish)) {
    return [];
  }
  const from = toPixels(start.value);
  const to = toPixels(finish.value);
  const gap = Math.hypot(to.x - from.x, to.y - from.y);
  const shift = Math.max(0, END_MARK_SIZE - gap) / 2;
  const x = gap > 0.01 ? ((to.x - from.x) / gap) * shift : shift;
  const y = gap > 0.01 ? ((to.y - from.y) / gap) * shift : 0;
  return [
    { mark: start.value, x: -x, y: -y },
    { mark: finish.value, x, y },
  ];
};

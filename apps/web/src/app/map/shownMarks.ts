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

type ToPixels = Parameters<MapOptions["markPlaces"]>[1];

/**
 * How far the start and the finish move from their places so that the two do
 * not cover each other. On one place, as on a loop, the start goes to the
 * left and the finish to the right.
 */
const endShift = (marks: MapData["marks"], toPixels: ToPixels): RoutePoint => {
  const start = Arr.findFirst(marks, ({ kind }) => kind === "start");
  const finish = Arr.findFirst(marks, ({ kind }) => kind === "finish");
  if (Option.isNone(start) || Option.isNone(finish)) {
    return { x: 0, y: 0 };
  }
  const from = toPixels(start.value);
  const to = toPixels(finish.value);
  const gap = Math.hypot(to.x - from.x, to.y - from.y);
  const shift = Math.max(0, END_MARK_SIZE - gap) / 2;
  return gap > 0.01
    ? { x: ((to.x - from.x) / gap) * shift, y: ((to.y - from.y) / gap) * shift }
    : { x: shift, y: 0 };
};

/**
 * The marks that show at a zoom, each with the pixels that it moves from its
 * place. The start and the finish move apart first. A distance pin on one of
 * them or on an earlier pin does not show.
 */
export const markPlaces: MapOptions["markPlaces"] = (marks, toPixels) => {
  const shift = endShift(marks, toPixels);
  const placed = Arr.map(marks, (mark) => {
    const sign = mark.kind === "finish" ? 1 : mark.kind === "start" ? -1 : 0;
    const offset = { x: sign * shift.x, y: sign * shift.y };
    const { x, y } = toPixels(mark);
    return { mark, offset, x: x + offset.x, y: y + offset.y };
  });
  const ends = Arr.filter(placed, ({ mark }) => mark.kind !== "distance");
  const pins = Arr.filter(
    placed,
    (pin) =>
      pin.mark.kind === "distance" &&
      Arr.every(ends, (end) => Math.hypot(pin.x - end.x, pin.y - end.y) >= PIN_GAP),
  );
  const shown = [...ends, ...clearMarks(pins, PIN_GAP)];
  return Arr.filter(placed, (place) => Arr.contains(shown, place));
};

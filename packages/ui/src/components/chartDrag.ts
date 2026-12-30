/** The range drag of the time series chart: its state, and the model after each pointer step. */
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { clamp } from "../geometry/number.ts";

/** A selected time range of the chart, in seconds from the start. */
export const ChartRange = Schema.Struct({
  startSeconds: Schema.Finite,
  endSeconds: Schema.Finite,
});

/** A selected time range of the chart, in seconds from the start. */
export type ChartRange = typeof ChartRange.Type;

/** The place of the plot on the screen, in pixels of the viewport. */
export const PlotPlace = Schema.Struct({ left: Schema.Finite, width: Schema.Finite });

/**
 * The range drag. `pointerId` names the pointer that drags: the events of
 * another pointer do not move the range. `slot` is the pressed slot, which
 * captures the pointer. `start` is the place of the press in seconds, not
 * rounded, and `before` is the selection at the press. `selecting` tells if
 * the parent holds a range of this drag.
 */
export const Drag = UiSchema.TaggedEnum({
  Idle: {},
  Dragging: {
    pointerId: Schema.Int,
    slot: Schema.Int,
    start: Schema.Finite,
    before: Schema.NullOr(ChartRange),
    selecting: Schema.Boolean,
  },
});

export type Drag = typeof Drag.Type;

type Dragging = Extract<Drag, { readonly _tag: "Dragging" }>;

/** A pointer event of a slot: `press`, `move`, `release` or `cancel`, and the pointer at `x` in the viewport. */
export const PointerStep = Schema.Struct({
  phase: Schema.Literals(["press", "move", "release", "cancel"]),
  pointerId: Schema.Int,
  slot: Schema.Int,
  x: Schema.Finite,
});

export type PointerStep = typeof PointerStep.Type;

/** What the crosshair reads: a time slot under the pointer or the keys, or the exact second of a drag at `x`. */
export const Hover = UiSchema.TaggedEnum({
  Slot: { slot: Schema.Int },
  Second: { second: Schema.Finite, x: Schema.Finite },
});

/**
 * The pointer state: what the crosshair reads, or `null` while the pointer
 * is outside the plot, and the range drag.
 * `keyAnchor` is the fixed end of a keyboard range. The server render has no
 * pointer, so it draws no crosshair.
 */
export const ChartModel = Schema.Struct({
  hover: Schema.NullOr(Hover),
  drag: Drag,
  keyAnchor: Schema.NullOr(Schema.Int),
});

export type ChartModel = typeof ChartModel.Type;

/**
 * What the chart tells its parent: a drag over the plot selected a time
 * range, or Escape cleared it. `FinishedRange` follows the last range of a
 * drag when the pointer goes up. The parent owns the selection and gives it
 * back in the `selection` prop.
 */
export const ChartEvents = UiSchema.TaggedEnum({
  SelectedRange: { startSeconds: Schema.Finite, endSeconds: Schema.Finite },
  ClearedRange: {},
  FinishedRange: {},
});

/** One event of the chart to its parent. */
export type ChartEvents = typeof ChartEvents.Type;

/** The time at `x` in the viewport, in seconds. A point beside the plot gives the start or the end. */
const timeAtX = (place: typeof PlotPlace.Type, x: number, duration: number): number =>
  clamp(((x - place.left) / place.width) * duration, 0, duration);

/** The movement of a pointer that a press allows before it is a drag, in pixels. */
const DRAG_SLOP = 4;

/** The range of a drag to `x`, or `null` while the pointer is at its start. */
const dragRange = (
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): ChartRange | null => {
  const startX = place.left + (drag.start / duration) * place.width;
  if (Math.abs(x - startX) < DRAG_SLOP) {
    return null;
  }
  const from = Math.round(drag.start);
  const to = Math.round(timeAtX(place, x, duration));
  return from === to ? null : { startSeconds: Math.min(from, to), endSeconds: Math.max(from, to) };
};

/** The model after a pointer step, and what the parent hears of it. */
interface DragResult {
  readonly model: ChartModel;
  readonly events: ReadonlyArray<ChartEvents>;
}

/** The event that gives the parent the selection from before a drag, when it holds a range of that drag. */
const undoDrag = (drag: Dragging): ReadonlyArray<ChartEvents> => {
  if (!drag.selecting) {
    return [];
  }
  return [
    drag.before === null ? ChartEvents.ClearedRange() : ChartEvents.SelectedRange(drag.before),
  ];
};

/** The end of a drag that selects nothing: the parent gets the selection from before it. */
export const cancelDrag = (drag: Dragging): DragResult => ({
  model: { hover: null, drag: Drag.Idle(), keyAnchor: null },
  events: undoDrag(drag),
});

/** The drag with its pointer at `x`. */
const followDrag = (
  model: ChartModel,
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): DragResult => {
  const range = dragRange(drag, place, x, duration);
  return range === null
    ? {
        model: {
          ...model,
          hover: Hover.Slot({ slot: drag.slot }),
          drag: { ...drag, selecting: false },
        },
        events: undoDrag(drag),
      }
    : {
        model: {
          ...model,
          hover: Hover.Second({ second: Math.round(timeAtX(place, x, duration)), x }),
          drag: { ...drag, selecting: true },
        },
        events: [ChartEvents.SelectedRange(range)],
      };
};

/** A press on the plot without a drag of another pointer: a drag starts at `x`. */
const startDrag = (
  drag: Drag,
  step: PointerStep,
  place: typeof PlotPlace.Type,
  duration: number,
  selection: ChartRange | null,
): DragResult => {
  // A press of the pointer that drags means that the page did not get its release.
  const lost = drag._tag === "Dragging" && drag.selecting ? drag : null;
  return {
    model: {
      hover: Hover.Slot({ slot: step.slot }),
      drag: Drag.Dragging({
        pointerId: step.pointerId,
        slot: step.slot,
        start: timeAtX(place, step.x, duration),
        before: lost === null ? selection : lost.before,
        selecting: false,
      }),
      keyAnchor: null,
    },
    events: lost === null ? [] : undoDrag(lost),
  };
};

/** The end of a drag at `x`. A drag that selected a range tells the parent that the range is final. */
const releaseDrag = (
  model: ChartModel,
  drag: Dragging,
  place: typeof PlotPlace.Type,
  x: number,
  duration: number,
): DragResult => {
  const end = followDrag(model, drag, place, x, duration);
  const selected = end.model.hover?._tag === "Second";
  return {
    model: { ...end.model, drag: Drag.Idle() },
    events: selected ? [...end.events, ChartEvents.FinishedRange()] : end.events,
  };
};

/** The press of a pointer without a drag of another pointer. A chart without a measure reads the slot only. */
const pressPlot = (
  model: ChartModel,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
  selection: ChartRange | null,
): DragResult =>
  place === null
    ? {
        model: { hover: Hover.Slot({ slot: step.slot }), drag: Drag.Idle(), keyAnchor: null },
        events: model.drag._tag === "Dragging" ? undoDrag(model.drag) : [],
      }
    : startDrag(model.drag, step, place, duration, selection);

/** The move, the release or the cancel of the pointer that drags. */
const moveDrag = (
  model: ChartModel,
  drag: Dragging,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
): DragResult => {
  if (step.phase === "cancel" || place === null) {
    return cancelDrag(drag);
  }
  return step.phase === "move"
    ? followDrag(model, drag, place, step.x, duration)
    : releaseDrag(model, drag, place, step.x, duration);
};

/** Tells if the drag belongs to another pointer. */
export const isOtherDrag = (drag: Drag, pointerId: number): drag is Dragging =>
  drag._tag === "Dragging" && drag.pointerId !== pointerId;

/**
 * The model after a pointer step with the plot at `place`. During a drag the
 * press of another pointer cancels the drag, because two fingers zoom the
 * page. The chart ignores the other steps of that pointer.
 */
export const pointerStep = (
  model: ChartModel,
  step: PointerStep,
  place: typeof PlotPlace.Type | null,
  duration: number,
  selection: ChartRange | null,
): DragResult => {
  const drag = model.drag;
  if (isOtherDrag(drag, step.pointerId)) {
    return step.phase === "press" ? cancelDrag(drag) : { model, events: [] };
  }
  if (step.phase === "press") {
    return pressPlot(model, step, place, duration, selection);
  }
  return drag._tag === "Idle"
    ? { model, events: [] }
    : moveDrag(model, drag, step, place, duration);
};

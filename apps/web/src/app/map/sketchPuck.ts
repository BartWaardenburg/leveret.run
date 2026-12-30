/** The puck of the scrub on the sketch map, with its readout. */
import { mapReadout, scrubChannel } from "@leveret/ui/scrub/scrubChannel";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Mount } from "effect/ui";

const PuckArgs = {
  scrubKey: Schema.String,
  /** The pixels of each profile point from the centre of the sketch. */
  places: Schema.Array(Schema.Struct({ x: Schema.Finite, y: Schema.Finite })),
};

const child = (parent: HTMLElement, className: string): HTMLElement => {
  const node = document.createElement("div");
  node.className = className;
  parent.appendChild(node);
  return node;
};

const drawPuck = (
  layer: HTMLElement,
  scrubKey: string,
  initial: ReadonlyArray<{ readonly x: number; readonly y: number }>,
) => {
  const channel = scrubChannel(scrubKey);
  let places = initial;
  const puck = child(layer, "rr-map-puck");
  const readout = child(puck, "rr-map-readout");
  const head = child(readout, "rr-map-readout-head");
  const detail = child(readout, "rr-map-readout-detail");
  puck.dataset["side"] = "above";
  const draw = (): void => {
    const point = channel.current();
    const place = point === null ? undefined : places[point.index];
    puck.hidden = place === undefined;
    if (point !== null && place !== undefined) {
      const text = mapReadout(channel.describe(point.index));
      head.textContent = text.head;
      detail.textContent = text.detail;
      puck.style.left = `calc(50% + ${place.x}px)`;
      puck.style.top = `calc(50% + ${place.y}px)`;
    }
  };
  draw();
  const stop = channel.subscribe(draw);
  return {
    move: (next: typeof places): void => {
      places = next;
      draw();
    },
    stop,
  };
};

/** Follows the scrub channel with a puck on the sketch. */
export const SketchPuck = Mount.make(
  "SketchPuck",
  { args: PuckArgs },
  (layer: HTMLElement, { places, scrubKey }, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => drawPuck(layer, scrubKey, places)),
      (puck) => Stream.runForEach(changes, (next) => Effect.sync(() => puck.move(next.places))),
      (puck) => Effect.sync(puck.stop),
    ).pipe(Effect.as(Component.noop)),
);

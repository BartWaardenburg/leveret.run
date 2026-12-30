/**
 * The readout beside the map of a run: the values at the pointer. The Mount
 * fills it from the scrub channel, and its host has `data-pointer` while a
 * point is chosen, so the style shows the panel or the totals of the route.
 */
import { scrubChannel, type ScrubReadout } from "@leveret/ui/scrub/scrubChannel";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { Component, Mount } from "effect/ui";
import { runDescriber, RunSamples } from "../../map/scrubReadouts.ts";

/** The rows of the panel. A row without a value does not show. */
const ROWS: ReadonlyArray<readonly [Exclude<keyof ScrubReadout, "distance" | "step">, string]> = [
  ["time", "Time"],
  ["pace", "Pace"],
  ["power", "Power"],
  ["heartRate", "Heart rate"],
  ["elevation", "Elevation"],
  ["grade", "Grade"],
];

const child = (parent: HTMLElement, tag: string, className: string, text = ""): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.appendChild(node);
  return node;
};

const drawPanel = (panel: HTMLElement, scrubKey: string, samples: RunSamples) => {
  const channel = scrubChannel(scrubKey);
  let forget = channel.describeWith(runDescriber(samples));
  child(panel, "div", "rr-rv-micro", "At pointer");
  const distance = child(panel, "div", "rr-rv-pointer-distance");
  const value = child(distance, "b", "");
  const unit = child(distance, "small", "");
  const step = child(distance, "span", "rr-rv-pointer-step");
  const list = child(panel, "div", "rr-rv-pointer-rows");
  const rows = Arr.map(ROWS, ([key, name]) => {
    const row = child(list, "div", "");
    child(row, "span", "", name);
    return { key, row, text: child(row, "b", "") };
  });
  const draw = (): void => {
    const point = channel.current();
    const side = panel.parentElement;
    if (point === null) {
      side?.removeAttribute("data-pointer");
      return;
    }
    const readout = channel.describe(point.index);
    const [number, name] = Str.split(readout.distance ?? "-", " ");
    value.textContent = number;
    unit.textContent = name ?? "";
    step.textContent = readout.step ?? "";
    step.hidden = readout.step === null;
    for (const { key, row, text } of rows) {
      text.textContent = readout[key] ?? "";
      row.hidden = readout[key] === null;
    }
    side?.setAttribute("data-pointer", "");
  };
  const stop = channel.subscribe(draw);
  return {
    update: (next: RunSamples): void => {
      const before = forget;
      forget = channel.describeWith(runDescriber(next));
      before();
      draw();
    },
    stop: (): void => {
      stop();
      forget();
    },
  };
};

/** Gives the scrub channel of a run its texts, and shows the values at the pointer. */
export const PointerPanel = Mount.make(
  "PointerPanel",
  { args: { scrubKey: Schema.String, samples: RunSamples } },
  (panel: HTMLElement, { samples, scrubKey }, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => drawPanel(panel, scrubKey, samples)),
      (drawn) =>
        Stream.runForEach(changes, (next) => Effect.sync(() => drawn.update(next.samples))),
      (drawn) => Effect.sync(drawn.stop),
    ).pipe(Effect.as(Component.noop)),
);

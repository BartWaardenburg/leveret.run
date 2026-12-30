/**
 * The scrub cursor over a drawing: a line at the chosen point, and a dot and
 * a chip on each lane. The Mount draws it from the scrub channel and
 * publishes the point under the pointer, so a move does not render a view.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Mount } from "effect/ui";
import { slotAfterKey } from "../geometry/slotKeys.ts";
import { nearestSorted } from "./nearest.ts";
import {
  mapReadout,
  type ScrubReadout,
  scrubChannel,
  type ScrubPoint,
  stripReadout,
} from "./scrubChannel.ts";

const Lane = Schema.Struct({
  /** What the chip of the lane tells. */
  chip: Schema.Literals(["power", "heartRate", "pace", "elevation", "strip"]),
  /** The place of each point as a share of the height, or `null` without a value. */
  ys: Schema.Array(Schema.NullOr(Schema.Finite)),
});

const CursorArgs = Schema.Struct({
  scrubKey: Schema.String,
  source: Schema.Literals(["chart", "strip"]),
  /** The place of each point as a share of the width, from left to right. */
  xs: Schema.Array(Schema.Finite),
  /** The end of the line as a share of the height. */
  bottom: Schema.Finite,
  lanes: Schema.Array(Lane),
  /** Tells if the arrow keys on the drawing move the point. */
  keys: Schema.Boolean,
});
type CursorArgs = typeof CursorArgs.Type;

/** The share of the width after which the chips stand left of the line. */
const FLIP_AT = 0.85;

/** The number of steps that the arrow keys divide a drawing into. */
const KEY_STEPS = 160;

const percent = (share: number): string => `${share * 100}%`;

const chipText = (chip: CursorArgs["lanes"][number]["chip"], readout: ScrubReadout): string =>
  chip === "strip" ? stripReadout(readout) : (readout[chip] ?? "");

const element = (parent: HTMLElement, className: string): HTMLElement => {
  const node = document.createElement("div");
  node.className = className;
  parent.appendChild(node);
  return node;
};

interface LaneMarks {
  readonly dot: HTMLElement;
  readonly chip: HTMLElement;
}

/** The point after a key, or `undefined` for a key that the cursor does not take. */
const pointAfterKey = (
  key: string,
  current: ScrubPoint | null,
  length: number,
): ScrubPoint | null | undefined => {
  if (key === "Escape" || key === "Tab") {
    return undefined;
  }
  const steps = Math.min(KEY_STEPS, length);
  const last = Math.max(1, length - 1);
  const slot =
    current === null ? null : Math.round((current.index / last) * Math.max(0, steps - 1));
  const next = slotAfterKey(slot, key, steps);
  return next === null || next === slot
    ? undefined
    : { index: Math.round((next / Math.max(1, steps - 1)) * last), source: "keys" };
};

/** Starts a cursor in its element. The Mount below owns its life. */
export const drawCursor = (
  cursor: HTMLElement,
  initial: CursorArgs,
): { readonly update: (next: CursorArgs) => void; readonly stop: () => void } => {
  const drawing = cursor.parentElement ?? cursor;
  const channel = scrubChannel(initial.scrubKey);
  let args = initial;
  let marks: ReadonlyArray<LaneMarks> = [];
  const line = element(cursor, "rr-scrub-line");

  const build = (): void => {
    for (const { dot, chip } of marks) {
      dot.remove();
      chip.remove();
    }
    marks = Arr.map(args.lanes, () => ({
      dot: element(cursor, "rr-scrub-dot"),
      chip: element(cursor, "rr-scrub-chip"),
    }));
    line.style.height = percent(args.bottom);
  };

  const tellValue = (point: ScrubPoint | null, readout: ScrubReadout | null): void => {
    const slider = args.keys ? drawing : null;
    slider?.setAttribute("aria-valuenow", String(point?.index ?? 0));
    slider?.setAttribute(
      "aria-valuetext",
      readout === null
        ? "No point chosen"
        : `${mapReadout(readout).head}, ${Arr.join(
            Arr.map(args.lanes, ({ chip }) => chipText(chip, readout)),
            ", ",
          )}`,
    );
  };

  const draw = (point: ScrubPoint | null): void => {
    const share = point === null ? undefined : args.xs[point.index];
    if (point === null || share === undefined) {
      cursor.dataset["shown"] = "false";
      tellValue(null, null);
      return;
    }
    const readout = channel.describe(point.index);
    cursor.style.setProperty("--rr-scrub-x", percent(share));
    cursor.dataset["side"] = share > FLIP_AT ? "left" : "right";
    for (const [index, { dot, chip }] of marks.entries()) {
      const lane = args.lanes[index];
      const y = lane?.ys[point.index] ?? null;
      dot.hidden = y === null;
      chip.hidden = y === null;
      if (lane !== undefined && y !== null) {
        dot.style.top = percent(y);
        chip.style.top = percent(y);
        chip.textContent = chipText(lane.chip, readout);
      }
    }
    cursor.dataset["shown"] = "true";
    tellValue(point, readout);
  };

  const follow = (event: PointerEvent): void => {
    const { left, width } = drawing.getBoundingClientRect();
    if (width > 0) {
      const index = nearestSorted(
        args.xs.length,
        (at) => args.xs[at] ?? 0,
        (event.clientX - left) / width,
      );
      channel.publish(index < 0 ? null : { index, source: args.source });
    }
  };
  // A finger that lifts leaves the point, so the runner can read it.
  const leave = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") {
      channel.publish(null);
    }
  };
  const press = (event: KeyboardEvent): void => {
    const next = args.keys
      ? pointAfterKey(event.key, channel.current(), args.xs.length)
      : undefined;
    if (next !== undefined) {
      event.preventDefault();
      channel.publish(next);
    }
  };

  /** The point of the keys goes away with the focus, as the crosshair of the chart does. */
  const blur = (): void => {
    if (channel.current()?.source === "keys") {
      channel.publish(null);
    }
  };

  build();
  draw(null);
  drawing.addEventListener("focusout", blur);
  drawing.addEventListener("pointerdown", follow);
  drawing.addEventListener("pointermove", follow);
  drawing.addEventListener("pointerleave", leave);
  drawing.addEventListener("keydown", press);
  const unsubscribe = channel.subscribe(draw);
  return {
    update: (next: CursorArgs): void => {
      args = next;
      build();
      draw(channel.current());
    },
    stop: (): void => {
      unsubscribe();
      // A removed element sends no `pointerleave` and no `focusout`.
      const source = channel.current()?.source;
      if (source === "keys" || source === args.source) {
        channel.publish(null);
      }
      drawing.removeEventListener("focusout", blur);
      drawing.removeEventListener("pointerdown", follow);
      drawing.removeEventListener("pointermove", follow);
      drawing.removeEventListener("pointerleave", leave);
      drawing.removeEventListener("keydown", press);
    },
  };
};

/**
 * Draws the cursor in its element, which covers the drawing in its parent.
 * The parent takes the pointer and the keys. A change of the key needs a new
 * element.
 */
export const ScrubCursor = Mount.make(
  "ScrubCursor",
  { args: { args: CursorArgs } },
  (cursor: HTMLElement, { args }, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => drawCursor(cursor, args)),
      (drawn) => Stream.runForEach(changes, (next) => Effect.sync(() => drawn.update(next.args))),
      (drawn) => Effect.sync(drawn.stop),
    ).pipe(Effect.as(Component.noop)),
);

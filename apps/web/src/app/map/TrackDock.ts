/** The card at the foot of an expanded map: one lane of the run, its picker, and the values at the pointer. */
import { palette } from "@leveret/tokens/tokens";
import { ScrubCursor } from "@leveret/ui/scrub/ScrubCursor";
import { scrubChannel } from "@leveret/ui/scrub/scrubChannel";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { segments } from "./segments.ts";

const LaneKind = Schema.Literals(["power", "pace", "heartRate", "elevation"]);
type LaneKind = typeof LaneKind.Type;

const DockLane = Schema.Struct({
  kind: LaneKind,
  /** The value of each sample. A higher value stands higher in the lane, so a pace lane holds speeds. */
  values: Schema.Array(Schema.NullOr(Schema.Finite)),
});

/** One lane of the dock. */
export type DockLane = typeof DockLane.Type;

const NAMES: Readonly<Record<LaneKind, string>> = {
  power: "Power",
  pace: "Pace",
  heartRate: "Heart rate",
  elevation: "Elevation",
};

/** The drawing of the lane. The style stretches it to the width of the card. */
const FRAME = { width: 1000, height: 64, inset: 4 };

/** The most points of the drawn line. */
const MAX_POINTS = 1000;

/** The part of the lane that the lowest and the highest shares of the values may leave, against outliers. */
const TAIL = 0.01;

/** The place of each value as a share of the height, from the top. */
const heightShares = (values: DockLane["values"]): ReadonlyArray<number | null> => {
  const known = Arr.filter(values, (value) => value !== null);
  const sorted = Float64Array.from(known).toSorted();
  const last = sorted.length - 1;
  const low = sorted[Math.round(last * TAIL)] ?? 0;
  const high = sorted[Math.round(last * (1 - TAIL))] ?? 0;
  const inset = FRAME.inset / FRAME.height;
  return Arr.map(values, (value) => {
    if (value === null) {
      return null;
    }
    const share = high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0.5;
    return inset + (1 - share) * (1 - 2 * inset);
  });
};

/** The seconds without a value that make a gap in a lane with a value each second. */
const GAP_SECONDS = 10;

/** The longest time between two joined values. A sparse lane joins values that are further apart. */
const joinLimit = (seconds: ReadonlyArray<number>): number => {
  const steps = Float64Array.from(
    Arr.map(seconds.slice(1), (second, index) => second - (seconds[index] ?? second)),
  ).toSorted();
  return Math.max(GAP_SECONDS, 3 * (steps[steps.length >> 1] ?? 0));
};

/**
 * The line through the values. It thins the samples that have a value, so a
 * lane with a value at each second sample keeps its line. A long time
 * without a value makes a gap, and a value alone makes a dot.
 */
export const lanePath = (
  elapsedSec: ReadonlyArray<number>,
  xs: ReadonlyArray<number>,
  ys: ReadonlyArray<number | null>,
): string => {
  const known = Arr.flatMap(ys, (y, index) =>
    y === null ? [] : [{ x: xs[index] ?? 0, y, second: elapsedSec[index] ?? 0 }],
  );
  const limit = joinLimit(Arr.map(known, ({ second }) => second));
  const stride = Math.max(1, Math.ceil(known.length / MAX_POINTS));
  const startsAt = (index: number): boolean => {
    const before = known[index - 1];
    const here = known[index];
    return before === undefined || here === undefined || here.second - before.second > limit;
  };
  let path = "";
  for (const [index, { x, y }] of known.entries()) {
    const isStart = startsAt(index);
    const isEnd = startsAt(index + 1);
    if (isStart || isEnd || index % stride === 0) {
      path += `${isStart ? "M" : "L"}${(x * FRAME.width).toFixed(1)} ${(y * FRAME.height).toFixed(1)}`;
    }
    if (isStart && isEnd) {
      path += "h0";
    }
  }
  return path;
};

/** Writes the time, the value of the lane and the distance at the pointer. */
const DockReadout = Mount.make(
  "DockReadout",
  { args: { scrubKey: Schema.String, kind: LaneKind } },
  (host: HTMLElement, args, changes) =>
    Effect.suspend(() => {
      const channel = scrubChannel(args.scrubKey);
      let { kind } = args;
      const draw = (): void => {
        const point = channel.current();
        const readout = point === null ? null : channel.describe(point.index);
        const value = document.createElement("b");
        value.textContent = readout?.[kind] ?? "-";
        host.replaceChildren(
          ...(readout === null
            ? []
            : [
                `${readout.time ?? "-"} `,
                value,
                readout.distance === null ? "" : `, ${readout.distance}`,
              ]),
        );
      };
      const stop = channel.subscribe(draw);
      return Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          kind = next.kind;
          draw();
        }),
      ).pipe(Effect.ensuring(Effect.sync(stop)));
    }).pipe(Effect.as(Component.noop)),
);

const DockMessage = UiSchema.TaggedEnum({ ChoseLane: { kind: LaneKind } });

export const TrackDock = Html.component({
  name: "TrackDock",
  props: Schema.Struct({
    scrubKey: Schema.String,
    elapsedSec: Schema.Array(Schema.Finite),
    /** The lanes with a value, one or more. */
    lanes: Schema.Array(DockLane),
  }),
  model: Schema.Struct({ kind: Schema.NullOr(LaneKind) }),
  message: DockMessage,
}).make({
  init: () => ({ kind: null }),
  update: { ChoseLane: ($, { kind }) => $.evolve({ kind: () => kind }) },
  view: (h, model) => {
    const { elapsedSec, lanes, scrubKey } = h.props;
    const lane = Option.getOrUndefined(
      Option.orElse(
        Arr.findFirst(lanes, ({ kind }) => kind === model.kind),
        () => Arr.head(lanes),
      ),
    );
    if (lane === undefined) {
      return h.div();
    }
    const last = Math.max(1, elapsedSec[elapsedSec.length - 1] ?? 1);
    const xs = Arr.map(elapsedSec, (second) => second / last);
    const ys = heightShares(lane.values);
    return h.div.class("rr-dock").children(
      h.div.class("rr-dock-head").children(
        segments(h, {
          label: "Lane",
          options: Arr.map(lanes, ({ kind }) => ({ value: kind, name: NAMES[kind] })),
          chosen: lane.kind,
          message: (kind) => DockMessage.ChoseLane({ kind }),
        }),
        h.span
          .class("rr-dock-readout")
          .attr("aria-hidden", "true")
          .onMount(DockReadout({ scrubKey, kind: lane.kind })),
      ),
      h.div
        .class("rr-dock-lane")
        .attrs({
          role: "slider",
          tabindex: "0",
          "aria-label": `${NAMES[lane.kind]} over time`,
          "aria-valuemin": "0",
          "aria-valuemax": String(Math.max(0, elapsedSec.length - 1)),
          "aria-valuenow": "0",
          "aria-valuetext": "No point chosen",
        })
        .children(
          h.svg
            .attrs({
              viewBox: `0 0 ${FRAME.width} ${FRAME.height}`,
              preserveAspectRatio: "none",
              "aria-hidden": "true",
            })
            .children(
              h.path.attrs({
                d: lanePath(elapsedSec, xs, ys),
                fill: "none",
                stroke: palette.deepOlive,
                "stroke-width": "1.6",
                "stroke-linejoin": "round",
                "stroke-linecap": "round",
                "vector-effect": "non-scaling-stroke",
              }),
            ),
          h.div.class("rr-scrub").onMount(
            ScrubCursor({
              args: {
                scrubKey,
                source: "strip",
                xs,
                bottom: 1,
                lanes: [{ chip: lane.kind, ys }],
                keys: true,
              },
            }),
          ),
        ),
    );
  },
});

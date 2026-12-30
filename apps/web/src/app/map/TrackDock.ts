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

/** The line through the values. A missing value makes a gap. */
const lanePath = (xs: ReadonlyArray<number>, ys: ReadonlyArray<number | null>): string => {
  const stride = Math.max(1, Math.ceil(xs.length / MAX_POINTS));
  let isOpen = false;
  let path = "";
  for (let index = 0; index < xs.length; index += stride) {
    const y = ys[index] ?? null;
    if (y !== null) {
      const x = (xs[index] ?? 0) * FRAME.width;
      path += `${isOpen ? "L" : "M"}${x.toFixed(1)} ${(y * FRAME.height).toFixed(1)}`;
    }
    isOpen = y !== null;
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
                d: lanePath(xs, ys),
                fill: "none",
                stroke: palette.deepOlive,
                "stroke-width": "1.6",
                "stroke-linejoin": "round",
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

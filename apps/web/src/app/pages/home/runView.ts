/** The Run section of the homepage: the main number of the watch in its three states. */
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { sectionHead, specimen } from "./homeParts.ts";

/** One state of the main number: the power, its side of the target and the glyph of the state. */
interface TargetState {
  readonly tone: "in" | "over" | "under";
  readonly power: number;
  readonly name: string;
  readonly glyph: string;
}

const STATES: ReadonlyArray<TargetState> = [
  { tone: "in", power: 294, name: "In target", glyph: "M4 10.5 8.2 14.5 16 5.5" },
  { tone: "over", power: 303, name: "Over", glyph: "M5 12.5 10 7.5l5 5" },
  { tone: "under", power: 278, name: "Under", glyph: "M5 7.5l5 5 5-5" },
];

/** The powers that the lane spans, in watts. The target is 285 to 300 W. */
const LANE = { min: 267, max: 318 };

/** The place of a power on the lane, in percent. */
const lanePlace = (power: number): string =>
  `${(((power - LANE.min) / (LANE.max - LANE.min)) * 100).toFixed(2)}%`;

const stateView = <M>(h: Html.H<M>, state: TargetState) =>
  h.div
    .key(state.tone)
    .class("rr-home-state")
    .attr("data-tone", state.tone)
    .children(
      h.div
        .class("rr-home-state-value")
        .children(h.b(String(state.power)), h.small.children("Power ", h.i("W"))),
      h.div.class("rr-home-state-status").children(
        h.p.children(
          h.svg.attrs({ viewBox: "0 0 20 20", width: "22", height: "22" }).children(
            h.path.attrs({
              d: state.glyph,
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "2.6",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            }),
          ),
          h.b(state.name),
          h.span("285\u2013300 W"),
        ),
        h.div.class("rr-home-lane").children(h.i(), h.i.style({ left: lanePlace(state.power) })),
      ),
    );

export const runSection = <M>(h: Html.H<M>): View.Content<M> =>
  h.section
    .class("rr-home-run")
    .attr("aria-labelledby", "home-run")
    .children(
      sectionHead(h, {
        id: "home-run",
        eyebrow: "2 of 3, during the run",
        title: "Run",
        text: "One main number per step: the value of its target. Its colour is the state. The strip shows where you are in the workout, and the watch signals each new step.",
      }),
      specimen(
        h,
        "The power on the watch for a target of 285 to 300 watts: 294 is in target, 303 is over, 278 is under.",
        h.div.class("rr-home-states").children(Arr.map(STATES, (state) => stateView(h, state))),
      ),
    );

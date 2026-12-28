/** The goal race in one row of the plan page. The race page holds the goal, its prediction and the splits. */
import type { GoalRace } from "@leveret/contract/Plan";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { dateText } from "../../dateText.ts";
import { clockText, MISSING } from "../../format.ts";
import { goalSeconds } from "../../plan.ts";
import { type PredictionGap, predictionFor, rangeTextOf } from "../../prediction.ts";
import { AppRoute } from "../../routes.ts";
import { ariaFlag } from "../../view.ts";
import { daysLeftOf, daysText, type GoalView } from "./goalCard.ts";

/** The link to the race page. It takes the focus after the choice between two versions of the plan. */
export const RACE_LINK_REF = Html.ref("RaceLink", "a");

/** The text of a finish range without a prediction. */
const GAP_TEXTS: Readonly<Record<PredictionGap, string>> = {
  loading: MISSING,
  failed: "Not loaded",
  "no-cp": "No CP",
  "too-few-runs": "Needs 3 runs with power",
};

const finishRange = (race: GoalRace, { document, gap }: GoalView): string => {
  const prediction = predictionFor(document, race.distanceKm * 1000);
  return prediction !== null
    ? rangeTextOf(prediction)
    : gap === null
      ? "No prediction"
      : GAP_TEXTS[gap];
};

/** The days to go, the goal time and the range of the finish. A race in the past has no days to go. */
const raceFacts = <M>(h: Html.H<M>, race: GoalRace, view: GoalView) => {
  const daysLeft = daysLeftOf(race, view.today);
  const facts: ReadonlyArray<readonly [string, string]> = [
    ...(daysLeft === null ? [] : [["To go", daysText(daysLeft)] as const]),
    ["Goal", clockText(goalSeconds(race))],
    ["Finish range", finishRange(race, view)],
  ];
  return h.dl
    .class("rr-race-row-facts")
    .attr("aria-busy", view.gap === "loading" ? ariaFlag(true) : undefined)
    .children(Arr.map(facts, ([name, value]) => h.div.key(name).children(h.dt(name), h.dd(value))));
};

/** The row of the goal race, or of a runner without one. */
export const raceRow = <M>(h: Html.H<M>, view: GoalView): View.Content<M> => {
  const { race } = view;
  return h.section
    .key("race-row")
    .class("rr-card", "rr-race-row")
    .attr("aria-label", "A race")
    .children(
      h.div
        .class("rr-race-row-name")
        .children(
          race === null ? null : h.span.class("rr-plan-tag").children("A race"),
          h.h2(race === null ? "No goal" : race.name),
          race === null ? null : h.span.class("rr-race-row-date").children(dateText(race.date)),
        ),
      race === null ? null : raceFacts(h, race, view),
      h.a
        .ref(RACE_LINK_REF)
        .class("rr-button", "rr-button-quiet")
        .attr("href", AppRoute.Race.href())
        .children(race === null ? "Add goal" : "Race plan"),
    );
};

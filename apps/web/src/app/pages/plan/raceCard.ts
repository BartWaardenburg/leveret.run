/**
 * The race plan of the goal race: the facts of the race, the goal against the
 * model when the runner cannot hold it, the W' along the race, and the splits.
 */
import type { GoalRace } from "@leveret/contract/Plan";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { clockText, numberText, signedClock } from "../../format.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { type PredictionGap, rangeTextOf } from "../../prediction.ts";
import {
  type PacedRace,
  type RaceCourse,
  type RaceModel,
  type RacePlan,
  racePlanOf,
} from "../../racePlan.ts";
import { distanceNumber, paceNumber, type PowerDisplay } from "../../units.ts";
import { raceChart } from "./raceChart.ts";
import { cpShare, kilojoules, planDistance, splitTable } from "./splitTable.ts";

/** What the card shows. */
interface RaceView {
  readonly race: GoalRace;
  /** The model of the runner, or `null` when the prediction has a gap. */
  readonly model: RaceModel | null;
  /** Why there is no model, or `null`. */
  readonly gap: PredictionGap | null;
  /** Why the W' is not known yet, or `null`. The W' decides about the goal. */
  readonly balanceGap: "loading" | "failed" | null;
  readonly course: RaceCourse | null;
  readonly unit: DistanceUnit;
  readonly display: PowerDisplay;
}

/** The text of a card without a model. */
const GAP_TEXTS: Readonly<Record<Exclude<PredictionGap, "loading">, string>> = {
  failed: "Not loaded",
  "no-cp": "No CP",
  "too-few-runs": "Needs 3 runs with power",
};

/** What the model says about a goal that the runner cannot hold, in numbers. */
const goalNote = ({ verdict, goal }: RacePlan, model: RaceModel | null, unit: DistanceUnit) => {
  switch (verdict) {
    case "unknown":
    case "held":
      return null;
    case "empty":
      return `W' empty at ${distanceNumber(goal.emptyAtM, unit, 1)} ${unit}`;
    case "faster":
      return model === null
        ? null
        : `${signedClock(goal.seconds - model.prediction.lowSeconds)} from range`;
  }
};

/** One fact of the race: its name, its value, and a detail after the value. */
interface RaceFact {
  readonly name: string;
  readonly value: string;
  readonly detail: string | null;
  readonly tone?: "over";
}

const courseFact = (course: RaceCourse | null): ReadonlyArray<RaceFact> => {
  if (course === null) {
    return [];
  }
  const { route, climbs } = course;
  const climb = climbs === null ? null : Arr.reduce(climbs, 0, (sum, metres) => sum + metres);
  return [
    {
      name: "Course",
      value: route.name,
      detail: climb === null ? null : `+${numberText(climb)} m`,
    },
  ];
};

const goalFact = (plan: RacePlan, { model, unit }: RaceView): RaceFact => {
  const detail = goalNote(plan, model, unit);
  return {
    name: "Goal",
    value: clockText(plan.goal.seconds),
    detail,
    ...(detail === null ? {} : { tone: "over" }),
  };
};

const rangeFact = ({ model, gap }: RaceView): RaceFact => ({
  name: "Finish range",
  value:
    model !== null
      ? rangeTextOf(model.prediction)
      : gap === null || gap === "loading"
        ? "No prediction"
        : GAP_TEXTS[gap],
  detail: null,
});

const fuelFact = ({ goal }: RacePlan, unit: DistanceUnit): ReadonlyArray<RaceFact> => {
  const gels = Arr.map(
    Arr.flatMap(goal.splits, ({ fuelKm }) => fuelKm),
    (km) => `${planDistance(km, unit)} ${unit}`,
  );
  return gels.length === 0
    ? []
    : [
        {
          name: "Fuel plan",
          value: `${gels.length} ${gels.length === 1 ? "gel" : "gels"}`,
          detail: `at ${Arr.join(gels, ", ")}`,
        },
      ];
};

/** The facts of the race in one row: the course, the goal, the range of the finish and the gels. */
const raceFacts = <M>(h: Html.H<M>, view: RaceView, plan: RacePlan) =>
  h.dl
    .class("rr-race-facts")
    .children(
      Arr.map(
        [
          ...courseFact(view.course),
          goalFact(plan, view),
          rangeFact(view),
          ...fuelFact(plan, view.unit),
        ],
        ({ name, value, detail, tone }) =>
          h.div
            .key(name)
            .children(
              h.dt(name),
              h.dd
                .attr("data-tone", tone)
                .children(h.b(value), detail === null ? null : [" ", h.span(detail)]),
            ),
      ),
    );

/** The goal against the time of the model, for a goal that the runner cannot hold. */
const goalAgainstModel = <M>(
  h: Html.H<M>,
  { goal, target }: RacePlan,
  { race, model, unit, display }: RaceView,
) => {
  const row = (name: string, text: (paced: PacedRace) => string) => ({
    key: name,
    name,
    cells: [text(goal), text(target)],
  });
  const hasBalance = goal.leftJoules !== null;
  return h.div.class("rr-race-against").children(
    compareTable(h, {
      label: "Goal and model",
      columns: ["Measure", "Goal", "Model"],
      strong: [0, 1],
      rows: [
        row("Time", ({ seconds }) => clockText(seconds)),
        row(`Pace /${unit}`, ({ seconds }) => paceNumber(seconds / race.distanceKm, unit)),
        ...(display.unit === "W"
          ? [row("Mean power W", ({ meanWatts }) => numberText(meanWatts))]
          : []),
        row("Mean power % CP", ({ meanWatts }) =>
          numberText(cpShare(meanWatts, model?.cpWatts ?? null)),
        ),
        ...(hasBalance
          ? [
              row("W' at finish kJ", ({ leftJoules }) => kilojoules(leftJoules)),
              row(`W' empty at ${unit}`, ({ emptyAtM }) =>
                emptyAtM === null ? "" : distanceNumber(emptyAtM, unit, 1),
              ),
            ]
          : []),
      ],
    }),
  );
};

/**
 * The split targets with their time. A prediction or a W' that did not load
 * gives none, because the goal is not checked.
 */
const splitsPart = <M>(
  h: Html.H<M>,
  { model, gap, balanceGap, unit, display }: RaceView,
  { target }: RacePlan,
): ReadonlyArray<View.Content<M>> =>
  gap === "failed" || balanceGap === "failed"
    ? []
    : [
        h.h3
          .key("splits")
          .class("rr-race-splits-title")
          .children("Split targets ", h.span(`for ${clockText(target.seconds)}`)),
        splitTable(h, { race: target, unit, display, wPrimeJoules: model?.wPrimeJoules ?? null }),
      ];

/** The body of the card with a plan. */
const raceBody = <M>(
  h: Html.H<M>,
  view: RaceView,
  plan: RacePlan,
): ReadonlyArray<View.Content<M> | null> => {
  const { model, balanceGap, course, unit } = view;
  const isRefused = plan.verdict === "empty" || plan.verdict === "faster";
  return [
    balanceGap === "failed" ? OfflineBanner(h, { key: "balance", props: { loss: "list" } }) : null,
    raceFacts(h, view, plan),
    isRefused ? goalAgainstModel(h, plan, view) : null,
    model === null ? null : raceChart(h, { plan, model, route: course?.route ?? null, unit }),
    ...splitsPart(h, view, plan),
  ];
};

/**
 * The race plan. The splits are at the goal time only when the model says that
 * the runner can hold it, or when there is no model. A race over another
 * length than a race distance has no plan.
 */
export const raceCard = <M>(h: Html.H<M>, view: RaceView): View.Content<M> | null => {
  const plan = racePlanOf(view.race, view.model, view.course?.climbs ?? null);
  const isLoading = view.gap === "loading" || view.balanceGap === "loading";
  return plan === null
    ? null
    : h.section
        .class("rr-card", "rr-plan-splits")
        .attrs({
          "aria-label": "Race power plan",
          "aria-busy": isLoading ? "true" : undefined,
        })
        .children(
          h.div.class("rr-plan-splits-head").children(h.h2("Race plan")),
          isLoading
            ? h.div
                .class("rr-plan-gap", "rr-race-loading")
                .children(h.i.class("rr-skeleton"), h.i.class("rr-skeleton"))
            : raceBody(h, view, plan),
        );
};

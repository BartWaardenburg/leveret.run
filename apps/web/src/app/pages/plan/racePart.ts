/** The race plan of the goal race, from the reads that only the race page needs. */
import type { GoalRace } from "@leveret/contract/Plan";
import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { RouteListDocument } from "@leveret/contract/Routes";
import type { FitnessReportDocument } from "@leveret/contract/Runs";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import type { UserSettings } from "@leveret/contract/Settings";
import { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { finite } from "../../format.ts";
import { shownValue } from "../../leveret.ts";
import { predictionFor } from "../../prediction.ts";
import { type RaceCourse, raceCourse, type RaceModel } from "../../racePlan.ts";
import { powerDisplayOf } from "../../units.ts";
import type { GoalView } from "./goalCard.ts";
import { raceCard } from "./raceCard.ts";

/**
 * What the model knows about the runner in a race, or `null` without a CP or a
 * prediction. The W' belongs to the fitted CP. A manual CP can be on the scale
 * of another power source, so it has no W', as on the phone.
 */
const raceModelOf = (
  race: GoalRace,
  document: PredictionDocument | null,
  fitness: FitnessReportDocument | null,
): RaceModel | null => {
  const prediction = predictionFor(document, race.distanceKm * 1000);
  const cpWatts = document?.cpWatts ?? null;
  return prediction === null || cpWatts === null
    ? null
    : {
        cpWatts,
        prediction,
        wPrimeJoules: isFitted(document) ? finite(fitness?.latestWPrimeJoules) : null,
      };
};

/** Tells if the CP of a prediction comes from the fit, which also gives the W'. */
const isFitted = (document: PredictionDocument | null): boolean => document?.cpSource === "fitted";

/**
 * Why the W' of the race plan is not there yet, or `null` when it is known,
 * when the fit gives none, and when the CP has none.
 */
const balanceGap = (
  document: PredictionDocument | null,
  fitness: RaceReads["fitness"],
): "loading" | "failed" | null => {
  if (!isFitted(document) || shownValue(fitness) !== null) {
    return null;
  }
  return AsyncResult.isFailure(fitness) ? "failed" : "loading";
};

/** The reads that only the race plan uses. */
interface RaceReads {
  readonly fitness: AsyncResult.AsyncResult<FitnessReportDocument, unknown>;
  readonly raceDay: AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;
  readonly routes: AsyncResult.AsyncResult<RouteListDocument, unknown>;
}

/** The course of the race, or `null` while a list has not loaded. */
const courseOf = (race: GoalRace, { raceDay, routes }: RaceReads): RaceCourse | null => {
  const day = shownValue(raceDay);
  const saved = shownValue(routes);
  return day === null || saved === null ? null : raceCourse(race, day.runs, saved.routes);
};

/** The race plan of the goal race. */
export const racePart = <M>(
  h: Html.H<M>,
  race: GoalRace,
  { document, gap, unit }: Pick<GoalView, "document" | "gap" | "unit">,
  settings: UserSettings | null,
  reads: RaceReads,
): View.Content<M> | null =>
  raceCard(h, {
    race,
    model: raceModelOf(race, document, shownValue(reads.fitness)),
    gap,
    balanceGap: balanceGap(document, reads.fitness),
    course: courseOf(race, reads),
    unit,
    display: powerDisplayOf(settings, document?.cpWatts ?? null),
  });

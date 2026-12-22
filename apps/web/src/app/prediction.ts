/**
 * The race predictions of `GET /prediction` as the pages show them. The
 * server computes each value; the pages only choose the race and the text.
 */
import type { GoalRace } from "@leveret/contract/Plan";
import type {
  PredictionDocument,
  PredictionTarget,
  RacePrediction,
} from "@leveret/contract/Prediction";
import * as Arr from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { clockText } from "./format.ts";
import { shownValue } from "./leveret.ts";
import { isSameDistance, RACE_METRES, RACE_NAMES, raceDistanceOf } from "./plan.ts";
import { distanceText } from "./units.ts";
import type { DistanceUnit } from "@leveret/ui/geometry/units";

/** The name of a race length: the race distance, or the length in the unit of the runner. */
export const raceName = (metres: number, unit: DistanceUnit): string => {
  const distance = raceDistanceOf(metres);
  return distance === null ? distanceText(metres, unit, 1) : RACE_NAMES[distance];
};

/** The prediction of a race over a length in metres, or `null` when the document has none. */
export const predictionFor = (
  document: PredictionDocument | null,
  metres: number,
): RacePrediction | null =>
  document === null
    ? null
    : Option.getOrNull(
        Arr.findFirst(
          [...(document.goal === undefined ? [] : [document.goal]), ...document.standard],
          (prediction) => isSameDistance(metres, prediction.distanceM),
        ),
      );

/** What a goal race needs, or `null` when the document has the target of another goal. */
export const targetFor = (
  document: PredictionDocument | null,
  race: GoalRace,
): PredictionTarget | null =>
  document !== null && Equal.equals(document.goalRace, race) ? (document.target ?? null) : null;

/** The speed in metres per second that the runner gets from one watt at the pace of a race. */
export const speedPerWatt = (prediction: RacePrediction | null): number | null =>
  prediction === null ? null : prediction.distanceM / prediction.seconds / prediction.powerWatts;

/** The prediction that stands for the runner without a goal race: the half marathon. */
export const mainPrediction = (document: PredictionDocument | null): RacePrediction | null =>
  document === null ? null : (document.goal ?? predictionFor(document, RACE_METRES.half));

/** The range of a prediction, such as `1:27:40 to 1:31:10`. */
export const rangeTextOf = ({
  lowSeconds,
  highSeconds,
}: Pick<RacePrediction, "lowSeconds" | "highSeconds">): string =>
  `${clockText(lowSeconds)} to ${clockText(highSeconds)}`;

/** Why a page shows no prediction, or `null` when the document has one. */
export type PredictionGap = "loading" | "failed" | "no-cp" | "too-few-runs";

/** The state of the prediction of a read. */
export const predictionGap = (
  result: AsyncResult.AsyncResult<PredictionDocument, unknown>,
): PredictionGap | null => {
  const document = shownValue(result);
  if (document !== null) {
    return document.refusal ?? null;
  }
  return AsyncResult.isFailure(result) ? "failed" : "loading";
};

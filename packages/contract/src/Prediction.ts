/**
 * Race predictions from the critical power of the runner, with their range,
 * their history and the back-test on the runner's own races
 * (docs/architecture/decisions/0010-models.md).
 *
 * An absent value is an absent key and never `null`, as in `Workouts.ts`.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { GoalRace } from "./Plan.ts";
import { EpochMillis } from "./Time.ts";
import { IsoDate } from "./Workouts.ts";

/** Version of the prediction document. */
export const PREDICTION_DOCUMENT_VERSION = 1;

const Version = Schema.Literal(PREDICTION_DOCUMENT_VERSION).check(Schema.isInt());

const Positive = Schema.Finite.check(Schema.isGreaterThan(0));

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** The predicted time of a race over one distance. */
export const RacePrediction = Schema.Struct({
  distanceM: Positive,
  seconds: Positive,
  /** The fast end of the range. */
  lowSeconds: Positive,
  /** The slow end of the range. */
  highSeconds: Positive,
  powerWatts: Positive,
  /** `own-races` when the errors on the runner's own races set the range. */
  rangeSource: Schema.Literals(["own-races", "published"]),
  /** The reference by Riegel. Absent without a usable best effort. */
  riegelSeconds: Schema.optionalKey(Positive),
  /** The reference by Daniels. Absent without a usable best effort. */
  danielsSeconds: Schema.optionalKey(Positive),
}).annotate({ identifier: "RacePrediction" });

export type RacePrediction = typeof RacePrediction.Type;

/** What the goal of the runner needs. */
export const PredictionTarget = Schema.Struct({
  /** The middle of the goal range. */
  targetSeconds: Positive,
  requiredCpWatts: Positive,
  /** The required critical power minus the current one. Negative when the runner is ahead. */
  gapWatts: Schema.Finite,
  /** The target time is inside the range of the prediction. */
  insideRange: Schema.Boolean,
}).annotate({ identifier: "PredictionTarget" });

export type PredictionTarget = typeof PredictionTarget.Type;

/** A stored prediction after one run, or after a change of the critical power setting. */
export const PredictionPoint = Schema.Struct({
  date: IsoDate,
  distanceM: Positive,
  seconds: Positive,
  lowSeconds: Positive,
  highSeconds: Positive,
  /** Absent for a point after a change of the critical power setting. */
  runId: Schema.optionalKey(Schema.NonEmptyString),
}).annotate({ identifier: "PredictionPoint" });

export type PredictionPoint = typeof PredictionPoint.Type;

/** One race of the back-test, predicted from the data before its day. */
export const PredictionBacktestRow = Schema.Struct({
  date: IsoDate,
  runId: Schema.NonEmptyString,
  distanceM: Positive,
  actualSeconds: Positive,
  predictedSeconds: Positive,
  lowSeconds: Positive,
  highSeconds: Positive,
  /** The actual time against the predicted time. Above 0 the race was slower. */
  errorPct: Schema.Finite,
  /** The range held the actual time. */
  held: Schema.Boolean,
}).annotate({ identifier: "PredictionBacktestRow" });

/** The errors of the prediction and of the two references on the runner's own races. */
export const PredictionBacktest = Schema.Struct({
  raceCount: Count,
  heldCount: Count,
  /** Absent without a race. */
  medianAbsErrorPct: Schema.optionalKey(Schema.Finite),
  /** Absent when no race has this reference. */
  riegelMedianAbsErrorPct: Schema.optionalKey(Schema.Finite),
  /** Absent when no race has this reference. */
  danielsMedianAbsErrorPct: Schema.optionalKey(Schema.Finite),
  rows: Schema.Array(PredictionBacktestRow),
}).annotate({ identifier: "PredictionBacktest" });

export type PredictionBacktest = typeof PredictionBacktest.Type;

/** Why a runner has no prediction. */
export const PredictionRefusal = Schema.Literals(["no-cp", "too-few-runs"]).annotate({
  identifier: "PredictionRefusal",
});

/** Response returned by `GET /prediction`. */
export const PredictionDocument = Schema.Struct({
  version: Version,
  modelVersion: Schema.NonEmptyString,
  /** The time of the last computation. A read without new data does not compute. */
  computedAt: EpochMillis,
  cpWatts: Schema.optionalKey(Positive),
  /** Present together with `cpWatts`. */
  cpSource: Schema.optionalKey(Schema.Literals(["manual", "fitted"])),
  /** Why `goal` is absent and `standard` is empty. Absent when the runner has predictions. */
  refusal: Schema.optionalKey(PredictionRefusal),
  goalRace: Schema.optionalKey(GoalRace),
  /** The prediction for the goal distance. Absent for a distance outside the model. */
  goal: Schema.optionalKey(RacePrediction),
  target: Schema.optionalKey(PredictionTarget),
  /** 5 km, 10 km, the half marathon and the marathon. */
  standard: Schema.Array(RacePrediction),
  /** The last 180 days for the goal distance, or for the half marathon without a goal, oldest first. */
  history: Schema.Array(PredictionPoint),
  backtest: PredictionBacktest,
  /**
   * The days with a critical power setting that the server could not read. The
   * prediction then uses the setting before that day.
   */
  unreadableCpDates: UnreadableIds,
}).annotate({ identifier: "PredictionDocument" });

export type PredictionDocument = typeof PredictionDocument.Type;

/** The change of the predicted time that came with one run. */
export const PredictionEffect = Schema.Struct({
  distanceM: Positive,
  beforeSeconds: Positive,
  afterSeconds: Positive,
}).annotate({ identifier: "PredictionEffect" });

export type PredictionEffect = typeof PredictionEffect.Type;

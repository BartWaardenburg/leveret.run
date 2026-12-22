/** The contract documents of a stored prediction. An absent value is an absent key. */
import {
  PREDICTION_DOCUMENT_VERSION,
  type PredictionBacktest,
  type PredictionDocument,
  type PredictionPoint,
  type RacePrediction,
} from "@leveret/contract/Prediction";
import * as Arr from "effect/Array";
import { idsKey } from "../http/documents.ts";
import type { PredictionSource, StoredPrediction } from "../userStore/schema.ts";

const toRacePrediction = (row: StoredPrediction): RacePrediction => ({
  distanceM: row.distanceM,
  seconds: row.seconds,
  lowSeconds: row.lowSeconds,
  highSeconds: row.highSeconds,
  powerWatts: row.powerWatts,
  rangeSource: row.rangeSource,
  ...(row.riegelSeconds === null ? {} : { riegelSeconds: row.riegelSeconds }),
  ...(row.danielsSeconds === null ? {} : { danielsSeconds: row.danielsSeconds }),
});

/** A stored prediction as one point of a history. */
const toPredictionPoint = (row: StoredPrediction): PredictionPoint => ({
  date: row.date,
  distanceM: row.distanceM,
  seconds: row.seconds,
  lowSeconds: row.lowSeconds,
  highSeconds: row.highSeconds,
  ...(row.runId === null ? {} : { runId: row.runId }),
});

const toBacktest = (report: PredictionSource["backtest"]): PredictionBacktest => ({
  raceCount: report.raceCount,
  heldCount: report.heldCount,
  ...(report.medianAbsErrorPct === null ? {} : { medianAbsErrorPct: report.medianAbsErrorPct }),
  ...(report.riegelMedianAbsErrorPct === null
    ? {}
    : { riegelMedianAbsErrorPct: report.riegelMedianAbsErrorPct }),
  ...(report.danielsMedianAbsErrorPct === null
    ? {}
    : { danielsMedianAbsErrorPct: report.danielsMedianAbsErrorPct }),
  rows: report.rows,
});

/** The document of `GET /prediction` and of the MCP tool `get_prediction`. */
export const toPredictionDocument = (source: PredictionSource): PredictionDocument => ({
  version: PREDICTION_DOCUMENT_VERSION,
  modelVersion: source.modelVersion,
  computedAt: source.computedAt,
  ...(source.cp === null ? {} : { cpWatts: source.cp.watts, cpSource: source.cp.source }),
  ...(source.refusal === null ? {} : { refusal: source.refusal }),
  ...(source.goalRace === null ? {} : { goalRace: source.goalRace }),
  ...(source.goal === null ? {} : { goal: toRacePrediction(source.goal) }),
  ...(source.target === null ? {} : { target: source.target }),
  standard: Arr.map(source.standard, toRacePrediction),
  history: Arr.map(source.history, toPredictionPoint),
  backtest: toBacktest(source.backtest),
  ...idsKey("unreadableCpDates", source.unreadableCpDates),
});

/**
 * Pure training models for Leveret.
 * Zero external imports and zero I/O (docs/architecture/decisions/0010-models.md).
 */

export {
  BACKTEST_MODEL_VERSION,
  compareCriticalPowerSeries,
  type CriticalPowerBacktestResult,
  type CriticalPowerDelta,
  type DatedCriticalPower,
} from "./Backtest.ts";

export {
  CRITICAL_POWER_MAX_DURATION_SECONDS,
  CRITICAL_POWER_MAX_STANDARD_ERROR_PCT,
  CRITICAL_POWER_MIN_DURATION_SECONDS,
  CRITICAL_POWER_MIN_EFFORTS,
  CRITICAL_POWER_MODEL_VERSION,
  CRITICAL_POWER_WINDOW_DAYS,
  fitCriticalPower,
  fitCriticalPowerFromWindow,
  type CriticalPowerFitted,
  type CriticalPowerInsufficient,
  type CriticalPowerRefusalReason,
  type CriticalPowerResult,
  type DatedPowerCurve,
} from "./CriticalPower.ts";

export {
  chooseLoadBasis,
  isOnActiveScale,
  type LoadBasis,
  type LoadCandidates,
  type MeasuredPowerSource,
  type PowerSourceMode,
  type RunPowerSource,
} from "./PowerSource.ts";

export {
  computeFitnessSeries,
  decayFactor,
  FATIGUE_DAYS,
  FITNESS_DAYS,
  FITNESS_MODEL_VERSION,
  nextAverage,
  type DailyFitnessPoint,
  type DailyLoadInput,
  type InitialFitnessState,
} from "./Fitness.ts";

export {
  computeAerobicDecoupling,
  computeDecouplingFromHalves,
  computeEfficiency,
  computeRunLoad,
  DEFAULT_LOAD_CURVE_EXPONENT,
  LOAD_MODEL_VERSION,
  type AerobicDecouplingResult,
  type HalfAerobicMetrics,
  type RunLoadResult,
} from "./Load.ts";

export {
  buildLogSpacedDurations,
  computePowerCurve,
  DEFAULT_POWER_CURVE_DURATION_COUNT,
  POWER_CURVE_MODEL_VERSION,
  STANDARD_POWER_DURATIONS,
  type PowerCurvePoint,
  type PowerCurveResult,
} from "./PowerCurve.ts";

export {
  CLIMB_THRESHOLD_M,
  cumulativeDistancesM,
  decodePolyline,
  directRoute,
  EARTH_RADIUS_M,
  elevationGainM,
  elevationLossM,
  elevationSamples,
  elevationsAlong,
  encodePolyline,
  haversineM,
  isEncodedPolyline,
  nearestSegment,
  offsetPoint,
  pathDistanceM,
  resampleProfile,
  routeShape,
  simplifyPolyline,
  simplifyToLimit,
  syntheticElevationM,
  WATCH_TOLERANCE_M,
  type DirectRouteResult,
  type ElevatedPoint,
  type ElevationColumns,
  type GeoPoint,
  type NearestSegment,
  type ProfileSample,
  type RouteLegSpan,
  type RouteShapeKind,
} from "./Route.ts";

export {
  computeRunSignature,
  SIGNATURE_MODEL_VERSION,
  SIGNATURE_POINT_COUNT,
  type RunSignature,
  type RunSignatureInput,
  type RunSignaturePoint,
} from "./Signature.ts";

export {
  isInsideTrim,
  lineEnds,
  STRETCH_END_RADIUS_M,
  STRETCH_MIN_LINE_M,
  STRETCH_MISS_SHARE,
  STRETCH_NEAR_M,
  type StretchColumns,
  type StretchEffort,
  stretchEffort,
  stretchEfforts,
  stretchLine,
  stretchPasses,
  type StretchRange,
  type StretchTrack,
  stretchTrack,
  type TrackBox,
  trackBox,
} from "./Stretch.ts";
export {
  type ProfileColumns,
  stretchProfile,
  type StretchTerrain,
  stretchTerrain,
  TERRAIN_GRADE_PCT,
} from "./StretchProfile.ts";

export {
  BEST_EFFORTS_ALL_TIME_LIMIT,
  BEST_EFFORTS_MODEL_VERSION,
  BEST_EFFORTS_PER_YEAR_LIMIT,
  computeBestEfforts,
  extractRunBestEfforts,
  rankBestEfforts,
  STANDARD_EFFORT_DISTANCES_M,
  type BestEffortEntry,
  type BestEffortRunInput,
  type BestEffortsReport,
  type DistanceBestEfforts,
} from "./bestEfforts.ts";

export {
  computeCpProvenance,
  CP_PROVENANCE_MODEL_VERSION,
  type CpEffortRole,
  type CpEligibilityFlags,
  type CpMode,
  type CpProvenanceEffort,
  type CpProvenanceOptions,
  type CpProvenanceResult,
  type DatedRunPowerCurve,
} from "./cpProvenance.ts";

export {
  computeNormalizedEfficiency,
  computeSteadyEfficiency,
  EFFICIENCY_MODEL_VERSION,
  MIN_STEADY_DURATION_SECONDS,
  type SteadyEfficiencyResult,
} from "./efficiency.ts";

export {
  MIN_TRIM_DURATION_SEC,
  sliceSampleColumns,
  summarizeRunColumns,
  TRIM_MODEL_VERSION,
  trimRunSamples,
  validateTrimRange,
  type RunTrimRange,
  type RunTrimSampleColumns,
  type RunTrimValidationResult,
  type TrimmedBestPower,
  type TrimmedRunMetrics,
  type TrimmedRunSignature64,
} from "./Trim.ts";

export {
  classifyPowerZone,
  computePowerZones,
  computeTimeInZones,
  POWER_ZONES_MODEL_VERSION,
  type PowerZoneBoundary,
  type PowerZoneId,
  type TimeInZoneEntry,
  type TimeInZonesResult,
} from "./zones.ts";

export {
  predictRace,
  PREDICTION_MODEL,
  PREDICTION_MODEL_VERSION,
  requiredCpWatts,
  type Prediction,
  type PredictionCalibration,
  type PredictionInput,
  type PredictionModel,
  type PredictionRefusal,
} from "./Prediction.ts";

export {
  backtest,
  backtestReport,
  predictionHistory,
  type BacktestReport,
  type CpChoice,
  type HistoryRun,
  type PredictionHistory,
  type PredictionHistoryInput,
} from "./PredictionHistory.ts";

export { RACE_POWER_TABLE, tenKmPowerShare } from "./RacePowerTable.ts";

export {
  heldRaceSeconds,
  type PacedSplit,
  paceRace,
  type RaceBalance,
  raceBalance,
  type RacePart,
  type RaceRunner,
} from "./RaceBalance.ts";

export { climbPerPart } from "./RouteClimb.ts";

export {
  bytesToHex,
  decodeRoutePack,
  encodeRoutePack,
  hexToBytes8,
  ringAreaM2,
  ROUTE_PACK_CLASS_CODE,
  ROUTE_PACK_COORD_SCALE,
  ROUTE_PACK_FLAG_DROPPED_CLASSES,
  ROUTE_PACK_FORMAT_VERSION,
  ROUTE_PACK_MAGIC,
  ROUTE_PACK_MAX_FEATURES,
  ROUTE_PACK_MAX_POINTS,
  routePackBoundsE5,
  simplifyRing,
  type RoutePack,
  type RoutePackBoundsE5,
  type RoutePackClass,
  type RoutePackGeometry,
  type RoutePackLayer,
  type RoutePackLineLayer,
  type RoutePackLod,
  type RoutePackPolygonLayer,
} from "./RoutePack.ts";

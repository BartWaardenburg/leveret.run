/**
 * Version 2 of the prepared runs: the runs of the next days with their
 * routes (docs/architecture/decisions/0006-sync-and-offline.md).
 *
 * `openapi.json` leaves the objects of `OPEN_DOCUMENT_SCHEMAS` open, so an
 * installed watch build ignores a field that it does not know. A prepared
 * step stays closed, because version 1 shares it.
 *
 * An absent value is an absent key and never `null`: the Swift generator
 * skips a property with a `null` type, so the watch would never see it.
 */
import * as Schema from "effect/Schema";
import { UnreadableIds } from "./Lists.ts";
import { PreparedStep } from "./PreparedRun.ts";
import { PowerSource } from "./Recording.ts";
import { DistanceUnit, PowerDisplay } from "./Settings.ts";
import { EpochMillis } from "./Time.ts";
import { WorkoutFamily } from "./Workout.ts";
import { EntityId, IsoDate } from "./Workouts.ts";

/** The version of the prepared run set. */
export const PREPARED_RUN_SET_VERSION = 2;

/** The largest number of points in the line of a watch route. */
export const MAX_WATCH_ROUTE_POINTS = 1500;

/** The component names that `openapi.json` leaves open for unknown fields. */
export const OPEN_DOCUMENT_SCHEMAS: ReadonlySet<string> = new Set([
  "PreparedRunSet",
  "PreparedRunV2",
  "WatchRoute",
  "WatchDisplaySettings",
]);

/** The first 16 hexadecimal characters of the SHA-256 of the watch line. */
const RouteHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/u));

/** One scheduled run compiled for the watch. */
export const PreparedRunV2 = Schema.Struct({
  /** `sr.<scheduledRunId>.<revision>`. The recording header repeats it, so the ingest links the run. */
  id: Schema.NonEmptyString,
  scheduledRunId: EntityId,
  name: Schema.NonEmptyString,
  date: IsoDate,
  family: Schema.optionalKey(WorkoutFamily),
  steps: Schema.Array(PreparedStep),
  /**
   * `true` when the workout has targets in percent of critical power and the
   * runner has no critical power. These steps then come without a target.
   */
  powerTargetsOff: Schema.optionalKey(Schema.Boolean),
  /** The route of the run. Absent without a route. */
  routeId: Schema.optionalKey(EntityId),
  /** The hash of the route file that the watch needs for this run. Present together with `routeId`. */
  routeHash: Schema.optionalKey(RouteHash),
  /** Absent when a step ends on the button, or on a distance without a known speed. */
  plannedSeconds: Schema.optionalKey(Schema.Finite),
  /** Absent when a step ends on time and the speed of the runner is not known. */
  plannedDistanceM: Schema.optionalKey(Schema.Finite),
}).annotate({ identifier: "PreparedRunV2" });

export type PreparedRunV2 = typeof PreparedRunV2.Type;

/** A route in the form that the watch draws. */
export const WatchRoute = Schema.Struct({
  id: EntityId,
  hash: RouteHash,
  name: Schema.NonEmptyString,
  distanceM: Schema.Finite,
  /** The encoded line with five decimals and at most `MAX_WATCH_ROUTE_POINTS` points. */
  polyline: Schema.String,
}).annotate({ identifier: "WatchRoute" });

export type WatchRoute = typeof WatchRoute.Type;

/** The account settings that change the numbers on the watch. */
export const WatchDisplaySettings = Schema.Struct({
  /** The `changeSeq` of the settings. The phone also sends the settings, and the higher number wins. */
  changeSeq: Schema.Int,
  distanceUnit: DistanceUnit,
  powerDisplay: PowerDisplay,
}).annotate({ identifier: "WatchDisplaySettings" });

export type WatchDisplaySettings = typeof WatchDisplaySettings.Type;

/** The answer of `GET /prepared-runs`. */
export const PreparedRunSet = Schema.Struct({
  version: Schema.Literal(PREPARED_RUN_SET_VERSION).check(Schema.isInt()),
  generatedAt: EpochMillis,
  /** The day of the request in the time zone of the runner. */
  today: IsoDate,
  /** The critical power of the targets. Absent when the runner has none. */
  cpWatts: Schema.optionalKey(Schema.Finite),
  /**
   * The power source that `cpWatts` and each power target belong to. Absent
   * when the server does not know it. It is in this document and not in the
   * settings, so the watch never compares a source with older targets.
   */
  cpSource: Schema.optionalKey(PowerSource),
  /** Absent in an answer of an older server. */
  display: Schema.optionalKey(WatchDisplaySettings),
  /**
   * The goal time of the goal race when that race is a half marathon of today
   * or later. Absent without such a goal.
   */
  halfMarathonGoalSec: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  runs: Schema.Array(PreparedRunV2),
  /** Each route that a run of `runs` names, one time. */
  routes: Schema.Array(WatchRoute),
  /** The `scheduledRunId` of each run from today to 6 days later that the server could not read. */
  unreadableIds: UnreadableIds,
}).annotate({ identifier: "PreparedRunSet" });

export type PreparedRunSet = typeof PreparedRunSet.Type;

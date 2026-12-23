/**
 * The prepared runs of the next days: the read path of the watch. Version 1
 * serves the installed watch builds, and version 2 adds the routes
 * (docs/architecture/decisions/0006-sync-and-offline.md).
 */
import type { InternalError } from "@leveret/contract/Errors";
import {
  PREPARED_RUN_VERSION,
  type PreparedRun,
  type PreparedRuns,
} from "@leveret/contract/PreparedRun";
import {
  MAX_WATCH_ROUTE_POINTS,
  PREPARED_RUN_SET_VERSION,
  type PreparedRunSet,
  type PreparedRunV2,
  type WatchRoute,
} from "@leveret/contract/PreparedRunV2";
import type { StoredScheduledRun } from "@leveret/contract/ScheduledRuns";
import { decodePolyline, encodePolyline, simplifyToLimit } from "@leveret/models/Route";
import { plannedTotals } from "@leveret/workouts/Totals";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { sha256HexString } from "../auth/crypto.ts";
import { orInternal } from "../errors/internalError.ts";
import { preparedRunIdOf } from "../userStore/runLink.ts";
import type { PlanContext, PlannedRouteLine, PreparedSource } from "../userStore/schema.ts";
import { compileForRunner, needsCp, withoutPowerTargets } from "./compile.ts";

/** The number of hexadecimal characters of a route hash. */
const HASH_LENGTH = 16;

/** The length of a half marathon in metres, and how far a goal race can be from it, as a share. */
const HALF_MARATHON_M = 21_097.5;
const SAME_DISTANCE = 0.01;

interface CompiledRun {
  readonly stored: StoredScheduledRun;
  readonly run: PreparedRun;
  /** `true` when the run lost its power targets, because the runner has no critical power. */
  readonly powerTargetsOff: boolean;
}

/** Compiles one run, or gives `null` without its critical power or with a compile failure. */
const compileRun = (
  stored: StoredScheduledRun,
  cpWatts: number | null,
  powerTargetsOff: boolean,
): Effect.Effect<CompiledRun | null> =>
  compileForRunner(powerTargetsOff ? withoutPowerTargets(stored.workout) : stored.workout, {
    cpWatts,
    runId: preparedRunIdOf(stored.id, stored.revision),
    date: stored.date,
  }).pipe(
    Effect.map((run) => (run === null ? null : { stored, run, powerTargetsOff })),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("A scheduled run does not compile", {
          scheduledRunId: stored.id,
          code: error.code,
        }),
        null,
      ),
    ),
  );

/** With `withoutCp`, a run that needs a missing critical power stays, without its power targets. */
const compileRuns = (
  { context: { cpWatts }, runs }: PreparedSource,
  withoutCp: "leave-out" | "targets-off",
): Effect.Effect<ReadonlyArray<CompiledRun>> =>
  Effect.map(
    Effect.forEach(runs, (stored) =>
      compileRun(
        stored,
        cpWatts,
        withoutCp === "targets-off" && cpWatts === null && needsCp(stored.workout),
      ),
    ),
    (compiled) => Arr.filter(compiled, (item) => item !== null),
  );

/**
 * The answer of `GET /runs/next`. It does not name the runs that the server
 * could not read: an installed client refuses this document with a new key. It
 * leaves out a run that needs a missing critical power, because it cannot tell
 * that the targets are off.
 */
export const preparedRunsV1 = (source: PreparedSource): Effect.Effect<PreparedRuns> =>
  Effect.map(compileRuns(source, "leave-out"), (compiled) => ({
    version: PREPARED_RUN_VERSION,
    runs: Arr.map(compiled, (item) => item.run),
  }));

/**
 * The line that the watch draws, or `null` for a route without a line. The
 * stored watch line serves when it is inside the limit. Else the line comes
 * from the full route, so the tolerance holds for each point of the route.
 */
const watchLineOf = (route: PlannedRouteLine): string | null => {
  const watchPoints = decodePolyline(route.watchPolyline);
  if (watchPoints.length > 1 && watchPoints.length <= MAX_WATCH_ROUTE_POINTS) {
    return route.watchPolyline;
  }
  const fullPoints = decodePolyline(route.polyline);
  const points = fullPoints.length > 1 ? fullPoints : watchPoints;
  return points.length > 1
    ? encodePolyline(simplifyToLimit(points, MAX_WATCH_ROUTE_POINTS).points)
    : null;
};

const toWatchRoute = (route: PlannedRouteLine): Effect.Effect<WatchRoute | null, InternalError> => {
  const polyline = watchLineOf(route);
  return polyline === null
    ? Effect.succeed(null)
    : sha256HexString(polyline).pipe(
        orInternal("plan.watchRoute"),
        Effect.map((hash) => ({
          id: route.id,
          hash: Str.slice(0, HASH_LENGTH)(hash),
          name: route.name,
          distanceM: route.distanceM,
          polyline,
        })),
      );
};

const toRunV2 = (
  { powerTargetsOff, run, stored }: CompiledRun,
  route: WatchRoute | undefined,
  context: PlanContext,
): PreparedRunV2 => {
  const totals = plannedTotals(stored.workout, context.cpWatts, context.speedMps);
  return {
    id: run.id,
    scheduledRunId: stored.id,
    name: run.name,
    date: stored.date,
    family: stored.workout.family,
    steps: run.steps,
    ...(powerTargetsOff ? { powerTargetsOff } : {}),
    ...(route === undefined ? {} : { routeId: route.id, routeHash: route.hash }),
    ...(totals.seconds === undefined ? {} : { plannedSeconds: totals.seconds }),
    ...(totals.distanceM === undefined ? {} : { plannedDistanceM: totals.distanceM }),
  };
};

/** The goal time of a half marathon that is not over yet, or `null` for another goal. */
const halfMarathonGoalSec = ({ context, goalRace }: PreparedSource): number | null =>
  goalRace !== null &&
  goalRace.date >= context.today &&
  Math.abs(goalRace.distanceKm * 1000 - HALF_MARATHON_M) <= HALF_MARATHON_M * SAME_DISTANCE
    ? Math.round((goalRace.targetMinSec + goalRace.targetMaxSec) / 2)
    : null;

/** The answer of `GET /prepared-runs`. A route without a line gives no route reference. */
export const preparedRunSet = (
  source: PreparedSource,
  nowMs: number,
): Effect.Effect<PreparedRunSet, InternalError> =>
  Effect.gen(function* () {
    const { context } = source;
    const compiled = yield* compileRuns(source, "targets-off");
    const goalSec = halfMarathonGoalSec(source);
    const lines = yield* Effect.forEach(source.routes, toWatchRoute);
    const routes = Arr.filter(
      lines,
      (line): line is WatchRoute =>
        line !== null && Arr.some(compiled, (item) => item.stored.routeId === line.id),
    );
    const routeById = new Map(Arr.map(routes, (route) => [route.id, route] as const));
    return {
      version: PREPARED_RUN_SET_VERSION,
      generatedAt: nowMs,
      today: context.today,
      ...(context.cpWatts === null ? {} : { cpWatts: context.cpWatts }),
      ...(context.cpSource === null ? {} : { cpSource: context.cpSource }),
      display: source.display,
      ...(goalSec === null ? {} : { halfMarathonGoalSec: goalSec }),
      runs: Arr.map(compiled, (item) =>
        toRunV2(item, routeById.get(item.stored.routeId ?? ""), context),
      ),
      routes,
      ...(source.unreadableIds.length === 0 ? {} : { unreadableIds: source.unreadableIds }),
    };
  });

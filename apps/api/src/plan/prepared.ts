/**
 * The prepared runs of the next days: the read path of the watch. Version 1
 * serves the installed watch builds, and version 2 adds the routes
 * (docs/architecture/decisions/0006-sync-and-offline.md).
 */
import { InternalError } from "@leveret/contract/Errors";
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
import { preparedRunIdOf } from "../userStore/runLink.ts";
import type { PlanContext, PlannedRouteLine, PreparedSource } from "../userStore/schema.ts";
import { compileForRunner } from "./compile.ts";

/** The number of hexadecimal characters of a route hash. */
const HASH_LENGTH = 16;

interface CompiledRun {
  readonly stored: StoredScheduledRun;
  readonly run: PreparedRun;
}

/** Compiles one run, or gives `null` without its critical power or with a compile failure. */
const compileRun = (
  stored: StoredScheduledRun,
  cpWatts: number | null,
): Effect.Effect<CompiledRun | null> =>
  compileForRunner(stored.workout, {
    cpWatts,
    runId: preparedRunIdOf(stored.id, stored.revision),
    date: stored.date,
  }).pipe(
    Effect.map((run) => (run === null ? null : { stored, run })),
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

const compileRuns = (source: PreparedSource): Effect.Effect<ReadonlyArray<CompiledRun>> =>
  Effect.map(
    Effect.forEach(source.runs, (stored) => compileRun(stored, source.context.cpWatts)),
    (compiled) => Arr.filter(compiled, (item) => item !== null),
  );

/**
 * The answer of `GET /runs/next`. It does not name the runs that the server
 * could not read: an installed client refuses this document with a new key.
 */
export const preparedRunsV1 = (source: PreparedSource): Effect.Effect<PreparedRuns> =>
  Effect.map(compileRuns(source), (compiled) => ({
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
        Effect.mapError((error) => new InternalError({ message: error.message })),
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
  { run, stored }: CompiledRun,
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
    ...(route === undefined ? {} : { routeId: route.id, routeHash: route.hash }),
    ...(totals.seconds === undefined ? {} : { plannedSeconds: totals.seconds }),
    ...(totals.distanceM === undefined ? {} : { plannedDistanceM: totals.distanceM }),
  };
};

/** The answer of `GET /prepared-runs`. A route without a line gives no route reference. */
export const preparedRunSet = (
  source: PreparedSource,
  nowMs: number,
): Effect.Effect<PreparedRunSet, InternalError> =>
  Effect.gen(function* () {
    const { context } = source;
    const compiled = yield* compileRuns(source);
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
      runs: Arr.map(compiled, (item) =>
        toRunV2(item, routeById.get(item.stored.routeId ?? ""), context),
      ),
      routes,
      ...(source.unreadableIds.length === 0 ? {} : { unreadableIds: source.unreadableIds }),
    };
  });

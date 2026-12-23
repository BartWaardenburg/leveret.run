/** The estimated time of a route, and how a workout compares with a route. The functions are pure. */
import type { RouteListDocument, SavedRoute } from "@leveret/contract/Routes";
import type { Workout } from "@leveret/contract/Workout";
import { plannedTotals } from "@leveret/workouts";
import type { AsyncResult } from "effect/reactivity";
import { finite } from "./format.ts";
import { shownValue } from "./leveret.ts";

/** A distance in metres and a time in seconds. A value that nothing tells is `null`. */
interface Extent {
  readonly metres: number | null;
  readonly seconds: number | null;
}

/** The average speed of the runner in metres per second, or `null` without one. */
export const speedOf = (
  routes: AsyncResult.AsyncResult<RouteListDocument, unknown>,
): number | null => finite(shownValue(routes)?.averageSpeedMps);

/** The time of a distance at the average speed of the runner, or `null` without a speed. */
export const secondsAt = (metres: number, speedMps: number | null): number | null =>
  speedMps === null || !(speedMps > 0) ? null : metres / speedMps;

const difference = (from: number | null, to: number | null): number | null =>
  from === null || to === null ? null : to - from;

/** A workout, a route, and how much longer the route is. */
interface RouteFit {
  readonly workout: Extent;
  /** `true` for a distance or a time of the workout that comes from the speed of the runner. */
  readonly estimated: { readonly metres: boolean; readonly seconds: boolean };
  readonly route: Extent | null;
  readonly difference: Extent | null;
}

/** The comparison of a workout with a route at the average speed of the runner. */
export const routeFit = (
  workout: Workout,
  route: Pick<SavedRoute, "distanceM"> | null,
  speedMps: number | null,
): RouteFit => {
  const totals = plannedTotals(workout, null, speedMps);
  const exact = plannedTotals(workout, null, null);
  const estimated = {
    metres: exact.distanceM === undefined,
    seconds: exact.seconds === undefined,
  };
  const planned = { metres: finite(totals.distanceM), seconds: finite(totals.seconds) };
  if (route === null) {
    return { workout: planned, estimated, route: null, difference: null };
  }
  const whole = { metres: route.distanceM, seconds: secondsAt(route.distanceM, speedMps) };
  return {
    workout: planned,
    estimated,
    route: whole,
    difference: {
      metres: difference(planned.metres, whole.metres),
      seconds: difference(planned.seconds, whole.seconds),
    },
  };
};

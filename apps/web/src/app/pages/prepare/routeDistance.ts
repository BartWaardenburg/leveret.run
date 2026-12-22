/** The rule for the shortest route that the web application saves, for a drawn and for an imported route. */

/** The shortest route that saves, in metres. Points on one place give a shorter one. */
const MIN_ROUTE_M = 10;

/** Tells if a route is too short to run, such as the line between points on one place. */
export const hasNoDistance = (route: { readonly distanceM: number }): boolean =>
  route.distanceM < MIN_ROUTE_M;

/** The reason that a route without distance does not save. */
export const NO_DISTANCE = "Route has no distance";

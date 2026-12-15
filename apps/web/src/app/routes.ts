import { Route } from "effect/ui";

/** The routes of the web application. `/*` is the catch-all. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  NotFound: Route.make("/*"),
});

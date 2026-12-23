import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/** The tabs of the prepare page. */
export const PrepareTab = Schema.Literals(["routes", "stretches", "workouts"]);

export type PrepareTab = typeof PrepareTab.Type;

/** The routes of the web application. `/*` is the catch-all. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  /** `deleted` says that the runner comes from a run that is now deleted. */
  Runs: Route.make("/runs", { search: { deleted: Schema.optional(Schema.String) } }),
  RunReview: Route.make("/runs/:runId", { params: { runId: Schema.NonEmptyString } }),
  Import: Route.make("/import"),
  Fitness: Route.make("/fitness"),
  /** `tab` is the tab that a link opens, and `saved` names a route that the builder just saved. */
  Prepare: Route.make("/prepare", {
    search: { tab: Schema.optional(PrepareTab), saved: Schema.optional(Schema.String) },
  }),
  RouteBuilder: Route.make("/prepare/routes/new"),
  RouteEditor: Route.make("/prepare/routes/:routeId/edit", {
    params: { routeId: Schema.NonEmptyString },
  }),
  /** `route` is the route of a new run: the page opens the sheet with it. */
  Plan: Route.make("/plan", { search: { route: Schema.optional(Schema.String) } }),
  Settings: Route.make("/settings"),
  Watch: Route.make("/watch"),
  SignIn: Route.make("/signin"),
  NotFound: Route.make("/*"),
});

/** A route of the web application. */
export type AppRoute = typeof AppRoute.Type;

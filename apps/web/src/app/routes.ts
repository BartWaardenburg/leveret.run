import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/** The tabs of the prepare page. */
export const PrepareTab = Schema.Literals(["routes", "stretches", "workouts"]);

export type PrepareTab = typeof PrepareTab.Type;

/** The routes of the web application. `/*` is the catch-all. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  /**
   * `deleted` is the run that the runner just deleted, and `change` is the
   * change number of that delete: the page offers its restore.
   */
  Runs: Route.make("/runs", {
    search: {
      deleted: Schema.optional(Schema.String),
      change: Schema.optional(Schema.FiniteFromString.check(Schema.isInt())),
    },
  }),
  Trash: Route.make("/runs/trash"),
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
  /** `route` and `workout` are the route and the template of a new run: the page opens the sheet with them. */
  Plan: Route.make("/plan", {
    search: { route: Schema.optional(Schema.String), workout: Schema.optional(Schema.String) },
  }),
  /** The goal race of the plan, with its prediction and its splits. */
  Race: Route.make("/plan/race"),
  Settings: Route.make("/settings"),
  Watch: Route.make("/watch"),
  SignIn: Route.make("/signin"),
  NotFound: Route.make("/*"),
});

/** A route of the web application. */
export type AppRoute = typeof AppRoute.Type;

import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/** The routes of the web application. `/*` is the catch-all. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  RunReview: Route.make("/runs/:runId", { params: { runId: Schema.NonEmptyString } }),
  Import: Route.make("/import"),
  Fitness: Route.make("/fitness"),
  Watch: Route.make("/watch"),
  SignIn: Route.make("/signin"),
  NotFound: Route.make("/*"),
});

/** A route of the web application. */
export type AppRoute = typeof AppRoute.Type;

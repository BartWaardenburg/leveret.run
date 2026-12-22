/**
 * The queries that each page watches, with those of its ribbon. The App reads
 * them again when a page comes back into sight. A hidden page has its own
 * list, so it reads nothing until the runner opens it.
 */
import type { Query } from "effect/ui";
import {
  GetAccountDeletion,
  GetFitness,
  GetPlan,
  GetRecords,
  GetRouterStatus,
  GetRun,
  GetSettings,
  ListAccountSessions,
  ListExportArchives,
  ListMcpTokens,
  ListRoutes,
  ListRuns,
  ListScheduledRuns,
  ListShoes,
  ListStretches,
  ListWorkouts,
} from "./leveret.ts";
import type { AppRoute } from "./routes.ts";

/** The queries of the telemetry ribbon. */
const RIBBON = [ListRuns, GetFitness, GetSettings];

/** The queries of the page of each route. */
export const PAGE_READS: Readonly<Record<AppRoute["_tag"], ReadonlyArray<Query.Target>>> = {
  Home: [...RIBBON, ListShoes],
  Runs: [...RIBBON, ListShoes],
  RunReview: [GetRun, ListRuns, GetSettings, ListShoes],
  Import: RIBBON,
  Fitness: [...RIBBON, GetRecords],
  Prepare: [...RIBBON, ListRoutes, ListStretches, ListWorkouts, ListScheduledRuns],
  RouteBuilder: [GetRouterStatus, GetSettings],
  Plan: [...RIBBON, GetPlan, ListScheduledRuns, ListWorkouts, ListRoutes],
  Settings: [
    ...RIBBON,
    ListShoes,
    ListAccountSessions,
    GetAccountDeletion,
    ListExportArchives,
    ListMcpTokens,
  ],
  Watch: RIBBON,
  SignIn: [],
  NotFound: [],
};

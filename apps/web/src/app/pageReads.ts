/**
 * The queries that each page watches, with those of its ribbon. The App reads
 * them again when a page comes back into sight. A hidden page has its own
 * list, so it reads nothing until the runner opens it.
 */
import type { Query } from "effect/ui";
import {
  GetAccountDeletion,
  GetDeleteEffect,
  GetFitness,
  GetPlan,
  GetPrediction,
  GetRecords,
  GetRouterStatus,
  GetRun,
  GetRunComparison,
  GetSettings,
  GetTodaySuggestion,
  ListAccountSessions,
  ListExportArchives,
  ListMcpTokens,
  ListPasskeys,
  ListRoutes,
  ListRuns,
  ListRunTrash,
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
  Trash: [...RIBBON, ListRunTrash],
  RunReview: [
    GetRun,
    GetRunComparison,
    GetDeleteEffect,
    ListRuns,
    GetSettings,
    GetFitness,
    ListShoes,
  ],
  Import: RIBBON,
  Fitness: [...RIBBON, GetRecords, GetPrediction],
  Prepare: [...RIBBON, GetPrediction, ListRoutes, ListStretches, ListWorkouts, ListScheduledRuns],
  RouteBuilder: [GetRouterStatus, GetSettings, ListRoutes, ListRuns, GetRun],
  RouteEditor: [GetRouterStatus, GetSettings, ListRoutes, ListRuns, GetRun],
  Plan: [
    ...RIBBON,
    GetPlan,
    GetPrediction,
    GetTodaySuggestion,
    GetRun,
    ListScheduledRuns,
    ListWorkouts,
    ListRoutes,
  ],
  Settings: [
    ...RIBBON,
    ListShoes,
    ListAccountSessions,
    GetAccountDeletion,
    ListExportArchives,
    ListMcpTokens,
    ListPasskeys,
  ],
  Watch: RIBBON,
  SignIn: [],
  NotFound: [],
};

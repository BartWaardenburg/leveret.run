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
  ListUpcomingRuns,
  ListWorkouts,
} from "./leveret.ts";
import type { AppRoute } from "./routes.ts";

/** The queries of the telemetry ribbon. */
const RIBBON = [ListRuns, GetFitness, GetSettings];

/** The queries of the runs list. The first steps of a new runner read the sessions and the upcoming runs. */
const RUNS_LIST = [...RIBBON, ListShoes, ListAccountSessions, ListUpcomingRuns];

/** The queries of the page of each route. */
export const PAGE_READS: Readonly<Record<AppRoute["_tag"], ReadonlyArray<Query.Target>>> = {
  Home: RUNS_LIST,
  Runs: RUNS_LIST,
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
  Fitness: [...RIBBON, GetRecords, GetPrediction, ListUpcomingRuns],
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
  Race: [...RIBBON, GetPlan, GetPrediction, ListScheduledRuns, ListRoutes],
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

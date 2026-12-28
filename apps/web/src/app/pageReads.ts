/**
 * The queries that each page watches, with those of its header. The App reads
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

/** The queries of the workspace header. */
const HEADER = [ListRuns, GetFitness, GetSettings];

/** The queries of the runs list. The first steps of a new runner read the sessions and the upcoming runs. */
const RUNS_LIST = [...HEADER, ListShoes, ListAccountSessions, ListUpcomingRuns];

/** The queries of the page of each route. */
export const PAGE_READS: Readonly<Record<AppRoute["_tag"], ReadonlyArray<Query.Target>>> = {
  Home: RUNS_LIST,
  Runs: RUNS_LIST,
  Trash: [...HEADER, ListRunTrash],
  RunReview: [
    GetRun,
    GetRunComparison,
    GetDeleteEffect,
    ListRuns,
    GetSettings,
    GetFitness,
    ListShoes,
  ],
  Import: HEADER,
  Fitness: [...HEADER, GetRecords, GetPrediction, ListUpcomingRuns],
  Prepare: [...HEADER, GetPrediction, ListRoutes, ListStretches, ListWorkouts, ListScheduledRuns],
  RouteBuilder: [GetRouterStatus, GetSettings, ListRoutes, ListRuns, GetRun],
  RouteEditor: [GetRouterStatus, GetSettings, ListRoutes, ListRuns, GetRun],
  Plan: [
    ...HEADER,
    GetPlan,
    GetPrediction,
    GetTodaySuggestion,
    GetRun,
    ListScheduledRuns,
    ListWorkouts,
    ListRoutes,
  ],
  Race: [...HEADER, GetPlan, GetPrediction, ListScheduledRuns, ListRoutes],
  Settings: [
    ...HEADER,
    ListShoes,
    ListAccountSessions,
    GetAccountDeletion,
    ListExportArchives,
    ListMcpTokens,
    ListPasskeys,
  ],
  Watch: HEADER,
  SignIn: [],
  NotFound: [],
};

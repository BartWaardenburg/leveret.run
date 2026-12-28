/** The workspace header of each route. */
import type * as HttpClient from "effect/http/HttpClient";
import type { AtomRegistry } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { isProtected } from "./pageOwner.ts";
import { RunHeader } from "./pages/review/RunHeader.ts";
import { PlanHeader } from "./PlanHeader.ts";
import type { AppRoute } from "./routes.ts";
import { TrainingHeader } from "./TrainingHeader.ts";
import { placeOf, workspaceHeader } from "./workspaceHeader.ts";

/** The routes of the prepare page. */
const PREPARE_ROUTES: ReadonlySet<AppRoute["_tag"]> = new Set([
  "Prepare",
  "RouteBuilder",
  "RouteEditor",
]);

/**
 * The header above the page of a route. Without a shown user it names the page
 * and has no readouts, and so does the header of the settings, whose page
 * shows the CP. The prepare page and the route builder render their own
 * header, because it follows the chosen tab and the draft, so the result is
 * `null` for them.
 */
export const headerFor = <M>(
  h: Html.H<M>,
  userId: string | null,
  route: AppRoute,
): View.Content<M, AtomRegistry.AtomRegistry | HttpClient.HttpClient> | null => {
  const place = placeOf(route);
  if (userId === null || !isProtected(route)) {
    return workspaceHeader(h, { label: "Page", place, readouts: [] });
  }
  if (PREPARE_ROUTES.has(route._tag)) {
    return null;
  }
  switch (route._tag) {
    case "Settings":
    case "Watch":
      return workspaceHeader(h, { label: "Page", place, readouts: [] });
    case "Plan":
    case "Race":
      return PlanHeader(h, { key: `plan-header-${userId}`, props: { userId, place } });
    case "RunReview":
      return RunHeader(h, {
        key: `header-${userId}-${route.params.runId}`,
        props: { userId, runId: route.params.runId, place },
      });
    case "Fitness":
      return TrainingHeader(h, {
        key: `header-${userId}`,
        props: { userId, place, variant: "fitness" },
      });
    default:
      return TrainingHeader(h, { key: `header-${userId}`, props: { userId, place } });
  }
};

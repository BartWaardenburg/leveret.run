/** The links of the icon rail, and the rail link and the title of each route. */
import type { RailIconName } from "@leveret/ui/components/icons";
import { AppRoute } from "./routes.ts";

/** One link of the icon rail. */
interface RailLink {
  readonly href: string;
  readonly label: string;
  readonly icon: RailIconName;
}

/** The links at the top of the icon rail, in the order of the Paper design. */
export const NAV_LINKS: ReadonlyArray<RailLink> = [
  { href: AppRoute.Plan.href(), label: "Plan", icon: "plan" },
  { href: AppRoute.Prepare.href(), label: "Prepare", icon: "routes" },
  { href: AppRoute.Runs.href(), label: "Runs", icon: "runs" },
  { href: AppRoute.Fitness.href(), label: "Fitness", icon: "fitness" },
];

/** The link at the foot of the rail: the watch glyph opens the settings, as in the Paper design. */
export const FOOT_LINKS: ReadonlyArray<RailLink> = [
  { href: AppRoute.Settings.href(), label: "Settings", icon: "watch" },
];

/**
 * The rail link that a route highlights. A run review and the FIT import
 * belong to the runs. The race belongs to the plan. The watch pairing belongs to the settings.
 */
export const currentLink = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => AppRoute.Runs.href(),
    Runs: () => AppRoute.Runs.href(),
    Trash: () => AppRoute.Runs.href(),
    RunReview: () => AppRoute.Runs.href(),
    Import: () => AppRoute.Runs.href(),
    Fitness: () => AppRoute.Fitness.href(),
    Prepare: () => AppRoute.Prepare.href(),
    RouteBuilder: () => AppRoute.Prepare.href(),
    RouteEditor: () => AppRoute.Prepare.href(),
    Plan: () => AppRoute.Plan.href(),
    Race: () => AppRoute.Plan.href(),
    Settings: () => AppRoute.Settings.href(),
    Watch: () => AppRoute.Settings.href(),
    SignIn: () => AppRoute.SignIn.href(),
    NotFound: () => "",
  });

/** The title of each page. A run review replaces it with the name of the run. */
export const pageTitle = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => "Runs",
    Runs: () => "Runs",
    Trash: () => "Trash",
    RunReview: () => "Run",
    Import: () => "Import",
    Fitness: () => "Fitness",
    Prepare: () => "Prepare",
    RouteBuilder: () => "New route",
    RouteEditor: () => "Edit route",
    Plan: () => "Plan",
    Race: () => "Race",
    Settings: () => "Settings",
    Watch: () => "Watch",
    SignIn: () => "Sign in",
    NotFound: () => "Not found",
  });

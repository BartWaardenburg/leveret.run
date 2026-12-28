import type { SavedRoute } from "@leveret/contract/Routes";
import type { RunSummary } from "@leveret/contract/Runs";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { TEMPLATES } from "@leveret/workouts";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { newestRun, runClock } from "../../days.ts";
import { MISSING, numberText, shortDayText } from "../../format.ts";
import {
  GetFitness,
  GetPrediction,
  GetSettings,
  ListRoutes,
  ListRuns,
  ListStretches,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { AppRoute } from "../../routes.ts";
import { distanceText, unitOf } from "../../units.ts";
import { type HeaderReadout, readSync, workspaceHeader } from "../../workspaceHeader.ts";
import { type RunnerPhysiology, runnerPhysiology } from "./physiology.ts";

/** The tab of the prepare page that the header describes. */
const HeaderTab = Schema.Literals(["routes", "stretches", "workouts"]);

type HeaderTab = typeof HeaderTab.Type;

/** The section of the prepare page. */
const SECTION = "Prepare";

/** The name of each tab. */
const TAB_LABELS: Readonly<Record<HeaderTab, string>> = {
  routes: "Routes",
  stretches: "Stretches",
  workouts: "Workouts",
};

/** What the header of the route builder shows. */
interface BuilderHeaderView {
  readonly name: string;
  readonly waypoints: number;
  /** The share of the distance on snapped legs in percent, or `null` without a route. */
  readonly snappedPct: number | null;
  readonly serviceDown: boolean;
}

/**
 * The workspace header of the route builder: the link to the prepare page,
 * the name of the draft, the waypoint count, the snapped share, and the
 * route service when it does not answer.
 */
export const builderHeader = <M>(
  h: Html.H<M>,
  view: BuilderHeaderView,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  workspaceHeader(h, {
    label: "Route draft",
    place: { section: SECTION, href: AppRoute.Prepare.href(), page: view.name },
    readouts: [
      ...(view.serviceDown ? [{ key: "service", label: "Route service", value: "Down" }] : []),
      { key: "waypoints", label: "Waypoints", value: String(view.waypoints) },
      {
        key: "snapped",
        label: "Snapped",
        value: view.snappedPct === null ? MISSING : `${view.snappedPct}%`,
      },
    ],
  });

/** The day of the newest CP test run as `3 Dec`, or `-` without one. */
const lastCpTest = (runs: ReadonlyArray<RunSummary>): string => {
  const newest = newestRun(Arr.filter(runs, (run) => run.family === "test"));
  return newest === null
    ? MISSING
    : Arr.join(Arr.take(Str.split(shortDayText(runClock(newest)), " "), 2), " ");
};

/** The readouts of the routes tab: the number of saved routes and their mapped distance. */
const routeReadouts = (
  routes: ReadonlyArray<SavedRoute>,
  unit: DistanceUnit,
): ReadonlyArray<HeaderReadout> => [
  { key: "saved", label: "Saved", value: String(routes.length) },
  {
    key: "mapped",
    label: "Mapped",
    value: distanceText(
      Arr.reduce(routes, 0, (sum, route) => sum + route.distanceM),
      unit,
      1,
    ),
  },
];

/** The readouts of the workouts tab: the CP, the fitted W', the last CP test and the catalogue size. */
const workoutReadouts = ({
  cp,
  fittedWPrimeJ,
  runs,
}: RunnerPhysiology): ReadonlyArray<HeaderReadout> => [
  { key: "cp", label: "CP", value: cp === null ? MISSING : `${numberText(cp.watts)} W` },
  {
    key: "wPrime",
    label: "W\u2032",
    value: fittedWPrimeJ === null ? MISSING : `${numberText(fittedWPrimeJ / 1000, 1)} kJ`,
  },
  { key: "lastTest", label: "Last CP test", value: runs === null ? MISSING : lastCpTest(runs) },
  { key: "catalogue", label: "Catalogue", value: String(TEMPLATES.length) },
];

/**
 * The workspace header of the prepare page. Its readouts follow the tab: the
 * saved routes and their mapped distance, the Personal Stretches, or the CP,
 * the W', the day of the last CP test and the workout catalogue.
 */
export const PrepareHeader = Html.component({
  name: "PrepareHeader",
  props: Schema.Struct({ userId: Schema.String, tab: HeaderTab }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    routes: { query: ListRoutes, args: userQueryArgs },
    stretches: { query: ListStretches, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    prediction: { query: GetPrediction, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const { routes, stretches, runs, fitness, prediction, settings } = h.queries;
      const saved = shownValue(routes);
      const personal = shownValue(stretches);
      const tabs = {
        routes: {
          source: routes,
          readouts: saved === null ? [] : routeReadouts(saved.routes, unitOf(settings)),
        },
        stretches: {
          source: stretches,
          readouts:
            personal === null
              ? []
              : [{ key: "personal", label: "Personal", value: String(personal.stretches.length) }],
        },
        workouts: {
          source: runs,
          readouts: workoutReadouts(runnerPhysiology(runs, fitness, prediction, settings)),
        },
      };
      const { source, readouts } = tabs[h.props.tab];
      return workspaceHeader(h, {
        label: "Training status",
        place: { section: SECTION, href: null, page: TAB_LABELS[h.props.tab] },
        readouts,
        sync: readSync(source),
      });
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListRoutes.layer,
        ListStretches.layer,
        ListRuns.layer,
        GetFitness.layer,
        GetPrediction.layer,
        GetSettings.layer,
      ),
    ),
  );

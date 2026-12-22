import type { SavedRoute } from "@leveret/contract/Routes";
import type { RunSummary } from "@leveret/contract/Runs";
import type { PersonalStretch } from "@leveret/contract/Stretches";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { numberText, shortDayText } from "../../format.ts";
import {
  GetFitness,
  GetSettings,
  ListRoutes,
  ListRuns,
  ListStretches,
  userQueryArgs,
} from "../../leveret.ts";
import { distanceText, unitOf } from "../../units.ts";
import { STARTER_CATALOGUE } from "../../workoutCatalogue.ts";
import { type RunnerPhysiology, runnerPhysiology } from "./physiology.ts";

/** The tab of the prepare page that the ribbon describes. */
const RibbonTab = Schema.Literals(["routes", "stretches", "workouts"]);

/** The name of the first cell of each tab, next to the live dot. */
const TAB_LABELS: Readonly<Record<typeof RibbonTab.Type, string>> = {
  routes: "Routes",
  stretches: "Stretches",
  workouts: "Workouts",
};

/** The text of a value that is not loaded yet. */
const MISSING = "-";

/** The state of the data of a tab, as the live dot shows it. */
type LiveState = "synced" | "waiting" | "offline";

/** The name of each live state for assistive technology. */
const LIVE_TEXT: Readonly<Record<LiveState, string>> = {
  synced: "Synced",
  waiting: "Syncing",
  offline: "Offline",
};

/** The live state of one query result. */
const liveState = (result: AsyncResult.AsyncResult<unknown, unknown>): LiveState =>
  AsyncResult.isSuccess(result) ? "synced" : AsyncResult.isFailure(result) ? "offline" : "waiting";

/**
 * One cell of the ribbon: an uppercase micro label and the value in ink.
 * With `valueFirst`, CSS shows the value before the label, as the count of
 * the stretches ribbon in the design.
 */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string, valueFirst = false) =>
  h.div
    .key(key)
    .class("rr-ribbon-cell")
    .attrs({ "data-cell": key, "data-order": valueFirst ? "value" : undefined })
    .children(h.dt(label), h.dd(value));

/** What the ribbon of the route builder shows. */
interface BuilderRibbonView {
  readonly name: string;
  readonly waypoints: number;
  /** The share of the distance on snapped legs in percent, or `null` without a route. */
  readonly snappedPct: number | null;
  readonly serviceDown: boolean;
}

/**
 * The ribbon of the route builder, as Paper W4-02 draws it: the name of the
 * draft, the waypoint count, the snapped share, and the route service when
 * it does not answer.
 */
export const builderRibbon = <M>(
  h: Html.H<M>,
  view: BuilderRibbonView,
): Html.Element<M, never, Html.Events, HTMLDivElement, "div"> =>
  h.div
    .class("rr-ribbon")
    .attrs({ role: "region", "aria-label": "Route draft", tabindex: "0" })
    .children(
      h.dl(
        cell(h, "draft", "Draft", view.name),
        cell(h, "waypoints", "Waypoints", String(view.waypoints)),
        cell(h, "snapped", "Snapped", view.snappedPct === null ? MISSING : `${view.snappedPct}%`),
        view.serviceDown ? cell(h, "service", "Route service", "Down") : null,
      ),
    );

/** The day of the newest CP test run as `3 Dec`, or `null` without one. */
const lastCpTest = (runs: ReadonlyArray<RunSummary>): string | null => {
  const tests = Arr.filter(runs, (run) => run.family === "test");
  if (tests.length === 0) {
    return null;
  }
  const newest = Arr.reduce(tests, Number.NEGATIVE_INFINITY, (latest, run) =>
    Math.max(latest, run.startedAt),
  );
  return Arr.join(Arr.take(Str.split(shortDayText(newest), " "), 2), " ");
};

/** The cells of the routes tab: the number of saved routes and their mapped distance. */
const routeCells = <M>(
  h: Html.H<M>,
  routes: ReadonlyArray<SavedRoute> | null,
  unit: DistanceUnit,
) => {
  const metres =
    routes === null ? null : Arr.reduce(routes, 0, (sum, route) => sum + route.distanceM);
  return [
    cell(h, "saved", "Saved", routes === null ? MISSING : String(routes.length)),
    cell(h, "mapped", "Mapped", metres === null ? MISSING : distanceText(metres, unit, 1)),
  ];
};

/** The cell of the stretches tab: the number of Personal Stretches. */
const stretchCells = <M>(h: Html.H<M>, stretches: ReadonlyArray<PersonalStretch> | null) => [
  cell(h, "personal", "Personal", stretches === null ? MISSING : String(stretches.length), true),
];

/** The cells of the workouts tab: the catalogue size, the CP, the fitted W' and the last CP test. */
const workoutCells = <M>(h: Html.H<M>, physiology: RunnerPhysiology) => {
  const test = physiology.runs === null ? null : lastCpTest(physiology.runs);
  return [
    cell(h, "catalogue", "Catalogue", String(STARTER_CATALOGUE.length)),
    cell(h, "cp", "CP", physiology.cp === null ? MISSING : `${numberText(physiology.cp.watts)} W`),
    physiology.fittedWPrimeJ === null
      ? null
      : cell(h, "wPrime", "W\u2032", `${numberText(physiology.fittedWPrimeJ / 1000, 1)} kJ`),
    test === null ? null : cell(h, "lastTest", "Last CP test", test),
  ];
};

/**
 * The telemetry ribbon of the prepare page, with the cells of the Paper
 * design for each tab: the saved routes and their mapped distance, the
 * Personal Stretches, or the workout catalogue with the CP, the W' and the
 * day of the last CP test. The dot of the first cell shows the state of the
 * data of the tab.
 */
export const PrepareRibbon = Html.component({
  name: "PrepareRibbon",
  props: Schema.Struct({ userId: Schema.String, tab: RibbonTab }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    routes: { query: ListRoutes, args: userQueryArgs },
    stretches: { query: ListStretches, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const tab = h.props.tab;
      const { routes, stretches, runs, fitness, settings } = h.queries;
      const cells =
        tab === "routes"
          ? routeCells(
              h,
              AsyncResult.isSuccess(routes) ? routes.value.routes : null,
              unitOf(settings),
            )
          : tab === "stretches"
            ? stretchCells(h, AsyncResult.isSuccess(stretches) ? stretches.value.stretches : null)
            : workoutCells(h, runnerPhysiology(runs, fitness, settings));
      const live = liveState(tab === "routes" ? routes : tab === "stretches" ? stretches : runs);
      return h.div
        .class("rr-ribbon")
        .attrs({ role: "region", "aria-label": "Training telemetry", tabindex: "0" })
        .children(
          h.dl(
            h.div
              .key("tab")
              .class("rr-ribbon-cell")
              .attr("data-cell", "tab")
              .children(
                h.dt(
                  h.span
                    .class("rr-live")
                    .attrs({ role: "img", "aria-label": LIVE_TEXT[live], "data-state": live }),
                  TAB_LABELS[tab],
                ),
              ),
            ...cells,
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListRoutes.layer,
        ListStretches.layer,
        ListRuns.layer,
        GetFitness.layer,
        GetSettings.layer,
      ),
    ),
  );

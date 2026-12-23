import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { restFitness } from "@leveret/models/Fitness";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "./criticalPower.ts";
import { newestRun, runClock, timeZoneOf, wallClock } from "./days.ts";
import { finite, numberText, rowDayText, shortDayText } from "./format.ts";
import {
  GetFitness,
  GetSettings,
  ListRuns,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "./leveret.ts";
import { clockSubscription } from "./clock.ts";
import { newestCpChange } from "./pages/fitness/data.ts";
import { hoursText, isEstimatedLoad } from "./runStats.ts";
import { distanceText } from "./units.ts";
import { type ValueText, valueText } from "./view.ts";

/** The state of the sync of the runs, as the dot of the sync cell shows it. */
type SyncState = "synced" | "waiting" | "offline";

/** The text of each sync state. */
const SYNC_TEXT: Readonly<Record<SyncState, string>> = {
  synced: "Synced",
  waiting: "Syncing",
  offline: "Offline",
};

/** The text of a value that is not loaded yet. */
const MISSING = "-";

/** One cell of the ribbon: an uppercase micro label and the value in ink. */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string | ValueText) =>
  h.div
    .key(key)
    .class("rr-ribbon-cell")
    .attr("data-cell", key)
    .children(h.dt(label), h.dd(typeof value === "string" ? value : valueText(h, value)));

/** The text of each readout of the ribbon. A value that is not loaded yet is `-`. */
interface Readouts {
  readonly weekDistance: string;
  readonly weekTime: string;
  readonly cp: string;
  readonly weekRuns: string;
  readonly weekLoad: ValueText;
  readonly form: string;
  readonly lastRun: string | null;
}

/** The readouts that only the ribbon of the Fitness page shows. */
interface FitnessReadouts {
  /** The change of a fitted CP against the CP before it, such as `+4 W`, or `null`. */
  readonly cpChange: string | null;
  /** The day of the newest test run as `Thu 3 Dec`, or `-`. */
  readonly lastTest: string;
}

/** The length of the window of the first ribbon cells, in milliseconds. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** A whole number with a true minus sign, such as `−7`, as the ribbon prints it. */
const wholeText = (value: number | null): string =>
  value === null
    ? MISSING
    : Math.round(value) < 0
      ? `\u2212${Math.abs(Math.round(value))}`
      : numberText(value);

/** The length of one day, in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The form of today, or `null`. The newest point of the series is the day of
 * the newest run, so the form decays through the rest days up to `now` in
 * the time zone of the settings.
 */
const todayForm = (
  fitness: FitnessReportDocument,
  now: number | null,
  timeZone: string,
): number | null =>
  Option.match(Arr.last(fitness.series), {
    onNone: () => null,
    onSome: (point) => {
      const pointDay = Date.parse(`${point.date}T00:00:00Z`) / DAY_MS;
      const today = now === null ? null : Math.floor(wallClock(now, timeZone) / DAY_MS);
      return today === null || !Number.isFinite(pointDay) || today <= pointDay
        ? finite(point.form)
        : finite(restFitness(point, today - pointDay).form);
    },
  });

/** A change of the CP as `+4 W` or `\u22123 W`, or `null` for no change. */
const cpChangeText = (change: number | null): string | null => {
  const whole = change === null ? 0 : Math.round(change);
  return whole === 0 ? null : `${whole > 0 ? "+" : "\u2212"}${Math.abs(whole)} W`;
};

/** The day of the newest test run as `Thu 3 Dec`, or `-` without one. */
const lastTestText = (runs: ReadonlyArray<RunSummary>): string => {
  const newest = newestRun(Arr.filter(runs, (run) => run.family === "test"));
  return newest === null ? MISSING : rowDayText(runClock(newest));
};

/** The day of the newest run as `16 Dec 2026`, or `null` without runs. */
const lastRunText = (runs: ReadonlyArray<RunSummary>): string | null => {
  const newest = newestRun(runs);
  return newest === null ? null : shortDayText(runClock(newest));
};

/** The sum of the loads of the recent runs, with the mark of an estimate. */
const recentLoad = (recent: ReadonlyArray<RunSummary> | null): ValueText =>
  recent === null
    ? { text: MISSING, estimated: false }
    : {
        text: numberText(Arr.reduce(recent, 0, (sum, run) => sum + (finite(run.load) ?? 0))),
        estimated: Arr.some(recent, isEstimatedLoad),
      };

/**
 * The readouts of the loaded runs, fitness report, and settings. The first
 * cells sum the runs of the last seven days before `now`, which is `null`
 * until the browser has read the clock. CP uses the shared effective CP rule
 * so manual CP matches the other pages.
 */
export const ribbonReadouts = (
  runs: ReadonlyArray<RunSummary> | null,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
  now: number | null,
): Readouts => {
  const recent =
    runs === null || now === null
      ? null
      : Arr.filter(runs, (run) => run.startedAt <= now && run.startedAt > now - WINDOW_MS);
  const metres =
    recent === null
      ? null
      : Arr.reduce(recent, 0, (sum, run) => sum + (finite(run.distanceM) ?? 0));
  const seconds =
    recent === null
      ? null
      : Arr.reduce(recent, 0, (sum, run) => sum + Math.max(0, run.durationSec));
  const fittedCp = fitness === null ? null : finite(fitness.latestCpWatts);
  const activeCp = effectiveCp(settings, fittedCp);
  return {
    weekDistance:
      metres === null ? MISSING : distanceText(metres, settings?.distanceUnit ?? "km", 1),
    weekTime: seconds === null ? MISSING : hoursText(seconds),
    cp:
      activeCp === null
        ? fitness === null
          ? MISSING
          : "Not fitted"
        : `${numberText(activeCp.watts)} W`,
    weekRuns: recent === null ? MISSING : String(recent.length),
    weekLoad: recentLoad(recent),
    form: fitness === null ? MISSING : wholeText(todayForm(fitness, now, timeZoneOf(settings))),
    lastRun: runs === null ? null : lastRunText(runs),
  };
};

/**
 * The readouts of the ribbon of the Fitness page: the change of a fitted CP,
 * which a manual CP does not have, and the day of the newest test run.
 */
const fitnessReadouts = (
  runs: ReadonlyArray<RunSummary> | null,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
): FitnessReadouts => {
  const fitted = fitness === null ? null : effectiveCp(settings, finite(fitness.latestCpWatts));
  return {
    cpChange:
      fitness === null || fitted?.source !== "fitted"
        ? null
        : cpChangeText(newestCpChange(fitness.cpHistory)),
    lastTest: runs === null ? MISSING : lastTestText(runs),
  };
};

const RibbonMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
});

/** Reads the clock of the browser, for the window of the last seven days. */
const ReadClock = Command.make("leveret/RibbonReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => RibbonMessage.ReadClock({ now }))),
);

/** The cells of a ribbon: the default cells, or the cells of the Fitness page. */
const RibbonVariant = Schema.Literals(["default", "fitness"]);

/** The live dot of the first cell: the sync state of the runs. */
const liveDot = <M>(h: Html.H<M>, sync: SyncState) =>
  h.span.class("rr-live").attrs({ role: "img", "aria-label": SYNC_TEXT[sync], "data-state": sync });

/**
 * The cells of the ribbon of the Fitness page, as in the Paper design: the
 * critical power with its change, the distance and the runs of the last
 * seven days, and the day of the newest test.
 */
const fitnessCells = <M>(
  h: Html.H<M>,
  values: Readouts,
  fitnessValues: FitnessReadouts,
  sync: SyncState,
) => [
  h.div
    .key("cp")
    .class("rr-ribbon-cell")
    .attr("data-cell", "cp")
    .children(
      h.dt(liveDot(h, sync), "CP"),
      h.dd(
        values.cp,
        fitnessValues.cpChange === null
          ? null
          : h.span
              .class("rr-ribbon-change")
              .attr("data-tone", Str.startsWith("+")(fitnessValues.cpChange) ? "up" : "down")
              .children(` ${fitnessValues.cpChange}`),
      ),
    ),
  cell(h, "weekDistance", "Last 7 days", values.weekDistance),
  cell(h, "runs", "Runs", values.weekRuns),
  cell(h, "lastTest", "Last test", fitnessValues.lastTest),
];

/**
 * The telemetry ribbon above each signed-in page, as in the Paper design:
 * the distance, the time, the number of runs and the load of the last seven
 * days, the critical power and the form, with the day of the newest run at
 * the end. The dot of the first cell shows the sync state of the runs. The
 * Fitness page has its own cells and no day of the newest run.
 */
export const TelemetryRibbon = Html.component({
  name: "TelemetryRibbon",
  props: Schema.Struct({ userId: Schema.String, variant: Schema.optionalKey(RibbonVariant) }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: RibbonMessage,
  queries: {
    runs: { query: ListRuns, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: ($) => $.set({ now: null }).run(ReadClock.make({})),
    update: {
      ReadClock: ($, { now }) => $.set({ now }),
    },
    subscriptions: () => [clockSubscription((now) => RibbonMessage.ReadClock({ now }))],
    view: (h, model) => {
      const runs = shownRuns(h.queries.runs);
      const fitness = shownValue(h.queries.fitness);
      const settings = shownSettings(h.queries.settings);
      const values = ribbonReadouts(runs, fitness, settings, model.now);
      const sync: SyncState = AsyncResult.isSuccess(h.queries.runs)
        ? "synced"
        : AsyncResult.isFailure(h.queries.runs)
          ? "offline"
          : "waiting";
      return h.div
        .class("rr-ribbon")
        .attrs({ role: "region", "aria-label": "Training telemetry", tabindex: "0" })
        .children(
          h.props.variant === "fitness"
            ? h.dl(fitnessCells(h, values, fitnessReadouts(runs, fitness, settings), sync))
            : h.dl(
                h.div
                  .key("weekDistance")
                  .class("rr-ribbon-cell")
                  .attr("data-cell", "weekDistance")
                  .children(
                    h.dt(
                      h.span
                        .class("rr-live")
                        .attrs({ role: "img", "aria-label": SYNC_TEXT[sync], "data-state": sync }),
                      "Last 7 days",
                    ),
                    h.dd(values.weekDistance),
                  ),
                cell(h, "time", "Time", values.weekTime),
                cell(h, "cp", "CP", values.cp),
                cell(h, "runs", "Runs", values.weekRuns),
                cell(h, "load", "Load", values.weekLoad),
                cell(h, "form", "Form", values.form),
              ),
          values.lastRun === null || h.props.variant === "fitness"
            ? null
            : h.dl.class("rr-ribbon-end").children(cell(h, "lastRun", "Last run", values.lastRun)),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer, GetSettings.layer)));

import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import { seriesThrough } from "@leveret/models/Fitness";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "./criticalPower.ts";
import { dayIn, newestRun, runClock, timeZoneOf } from "./days.ts";
import { finite, numberText, rowDayText, MISSING } from "./format.ts";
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
import { runLoads, sumLoads } from "./runStats.ts";
import { distanceText } from "./units.ts";
import type { ValueText } from "./view.ts";
import { HeaderPlace, readSync, workspaceHeader } from "./workspaceHeader.ts";

/** The text of each readout of the header. A missing value is `-`, which the header does not show. */
interface Readouts {
  readonly weekDistance: string;
  readonly weekLoad: ValueText;
  readonly cp: string;
  readonly form: string;
}

/** The readouts that only the header of the Fitness page shows. */
interface FitnessReadouts {
  /** The change of a fitted CP against the CP before it, such as `+4 W`, or `null`. */
  readonly cpChange: string | null;
  /** The day of the newest test run as `Thu 3 Dec`, or `-`. */
  readonly lastTest: string;
}

/** The length of the window of the distance and the load, in milliseconds. */
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** A whole number with a true minus sign, such as `−7`, as the header prints it. */
const wholeText = (value: number | null): string =>
  value === null
    ? MISSING
    : Math.round(value) < 0
      ? `\u2212${Math.abs(Math.round(value))}`
      : numberText(value);

/** The form of today, or `null` without a run. Before the clock is read, it is the form of the newest run. */
const todayForm = (
  fitness: FitnessReportDocument,
  now: number | null,
  timeZone: string,
): number | null => {
  const today = now === null ? null : dayIn(now, timeZone);
  const days = today === null ? fitness.series : seriesThrough(fitness.series, today);
  return Option.match(Arr.last(days), { onNone: () => null, onSome: ({ form }) => finite(form) });
};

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

/**
 * The sum of the known loads of the recent runs, with the mark of an estimate.
 * `runs` holds all runs, because the runs of one day share the load of that
 * day. A week without runs has the load 0. A week in which no run has a known
 * load has no value.
 */
const recentLoad = (
  runs: ReadonlyArray<RunSummary>,
  recent: ReadonlyArray<RunSummary>,
  fitness: FitnessReportDocument | null,
): ValueText => {
  if (recent.length === 0) {
    return { text: "0", estimated: false };
  }
  const loads = runLoads(runs, fitness?.series ?? []);
  const sum = sumLoads(Arr.map(recent, (run) => loads.get(run.id)));
  return sum === null
    ? { text: MISSING, estimated: false }
    : { text: numberText(sum.value), estimated: sum.estimated };
};

/**
 * The readouts of the loaded runs, fitness report, and settings. The first
 * readouts sum the runs of the last seven days before `now`, which is `null`
 * until the browser has read the clock. CP uses the shared effective CP rule
 * so manual CP matches the other pages.
 */
export const trainingReadouts = (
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
  const fittedCp = fitness === null ? null : finite(fitness.latestCpWatts);
  const activeCp = effectiveCp(settings, fittedCp);
  return {
    weekDistance:
      metres === null ? MISSING : distanceText(metres, settings?.distanceUnit ?? "km", 1),
    weekLoad:
      runs === null || recent === null
        ? { text: MISSING, estimated: false }
        : recentLoad(runs, recent, fitness),
    cp: activeCp === null ? MISSING : `${numberText(activeCp.watts)} W`,
    form: fitness === null ? MISSING : wholeText(todayForm(fitness, now, timeZoneOf(settings))),
  };
};

/**
 * The readouts of the header of the Fitness page: the change of a fitted CP,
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

const HeaderMessage = UiSchema.TaggedEnum({
  ReadClock: { now: Schema.Finite },
});

/** Reads the clock of the browser, for the window of the last seven days. */
const ReadClock = Command.make("leveret/HeaderReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => HeaderMessage.ReadClock({ now }))),
);

/** The readouts of a header: the default ones, or those of the Fitness page. */
const HeaderVariant = Schema.Literals(["default", "fitness"]);

/**
 * The workspace header of a signed-in page about the training as a whole: the
 * distance and the load of the last seven days, the critical power and the
 * form. The Fitness page shows the critical power first with its change, and
 * the day of the newest test in place of the form, which its cards show.
 */
export const TrainingHeader = Html.component({
  name: "TrainingHeader",
  props: Schema.Struct({
    userId: Schema.String,
    place: HeaderPlace,
    variant: Schema.optionalKey(HeaderVariant),
  }),
  model: Schema.Struct({ now: Schema.NullOr(Schema.Finite) }),
  message: HeaderMessage,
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
    subscriptions: () => [clockSubscription((now) => HeaderMessage.ReadClock({ now }))],
    view: (h, model) => {
      const runs = shownRuns(h.queries.runs);
      const fitness = shownValue(h.queries.fitness);
      const settings = shownSettings(h.queries.settings);
      const values = trainingReadouts(runs, fitness, settings, model.now);
      const { cpChange, lastTest } = fitnessReadouts(runs, fitness, settings);
      const week = [
        { key: "weekDistance", label: "7-day distance", value: values.weekDistance },
        { key: "load", label: "7-day load", value: values.weekLoad },
      ];
      return workspaceHeader(h, {
        label: "Training status",
        place: h.props.place,
        readouts:
          h.props.variant === "fitness"
            ? [
                { key: "cp", label: "CP", value: values.cp, change: cpChange },
                ...week,
                { key: "lastTest", label: "Last test", value: lastTest },
              ]
            : [
                ...week,
                { key: "cp", label: "CP", value: values.cp },
                { key: "form", label: "Form", value: values.form },
              ],
        sync: readSync(h.queries.runs),
      });
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer, GetSettings.layer)));

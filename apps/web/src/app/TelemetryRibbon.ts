import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { finite, numberText, shortDayText } from "./format.ts";
import { GetFitness, ListRuns } from "./leveret.ts";
import { criticalPowerFit } from "./runStats.ts";

/** The state of the sync of the runs, as the dot of the sync cell shows it. */
type SyncState = "synced" | "waiting" | "offline";

/** The text of each sync state. */
const SYNC_TEXT: Readonly<Record<SyncState, string>> = {
  synced: "Synced",
  waiting: "Syncing",
  offline: "Offline",
};

/** One cell of the ribbon: a quiet name and the value with its unit. */
const cell = <M>(h: Html.H<M>, key: string, label: string, value: string, unit: string) =>
  h.div
    .key(key)
    .class("rr-ribbon-cell")
    .attr("data-cell", key)
    .children(h.dt(label), h.dd(value, unit === "" || value === "-" ? null : h.small(` ${unit}`)));

/** The text of each readout of the ribbon. A value that is not loaded yet is `-`. */
interface Readouts {
  readonly cp: string;
  readonly cpFitted: boolean;
  readonly wPrime: string;
  readonly form: string;
  readonly runs: string;
  readonly lastRun: string | null;
}

/** The form of the newest day of a fitness report, or `null`. */
const latestForm = (fitness: FitnessReportDocument): number | null =>
  Option.match(Arr.last(fitness.series), {
    onNone: () => null,
    onSome: (point) => finite(point.form),
  });

/** The day of the newest run as `16 Dec 2026`, or `null` without runs. */
const lastRunText = (runs: ReadonlyArray<RunSummary>): string | null =>
  runs.length === 0
    ? null
    : shortDayText(
        Arr.reduce(runs, Number.NEGATIVE_INFINITY, (latest, run) =>
          Math.max(latest, run.startedAt),
        ),
      );

/** The readouts of the loaded runs, before the fitness report is in. */
const NO_READOUTS: Readouts = {
  cp: "-",
  cpFitted: false,
  wPrime: "-",
  form: "-",
  runs: "-",
  lastRun: null,
};

/**
 * The readouts of the loaded runs and fitness report. W′ comes from a fit
 * over the efforts of the runs, and shows only next to a fitted CP.
 */
const readouts = (
  runs: ReadonlyArray<RunSummary> | null,
  fitness: FitnessReportDocument | null,
): Readouts => {
  const runCells = runs === null ? {} : { runs: String(runs.length), lastRun: lastRunText(runs) };
  if (fitness === null) {
    return { ...NO_READOUTS, ...runCells };
  }
  const cp = finite(fitness.latestCpWatts);
  const form = latestForm(fitness);
  const fit = runs === null || cp === null ? null : criticalPowerFit(runs);
  return {
    ...NO_READOUTS,
    ...runCells,
    cp: cp === null ? "Not fitted" : numberText(cp),
    cpFitted: cp !== null,
    wPrime: fit === null ? "-" : numberText(fit.wPrimeKj, 1),
    form: form === null ? "-" : numberText(form, 0),
  };
};

/**
 * The quiet telemetry ribbon above each signed-in page: the critical power,
 * W′ from the efforts of the loaded runs, the form, the number of runs, and
 * the sync state of the runs with the day of the newest run.
 */
export const TelemetryRibbon = Html.component({
  name: "TelemetryRibbon",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) },
    fitness: { query: GetFitness, args: ({ props }) => ({ userId: props.userId }) },
  },
})
  .make({
    init: () => null,
    update: ($) => $.model,
    view: (h) => {
      const runs = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : null;
      const fitness = AsyncResult.isSuccess(h.queries.fitness) ? h.queries.fitness.value : null;
      const values = readouts(runs, fitness);
      const sync: SyncState = AsyncResult.isSuccess(h.queries.runs)
        ? "synced"
        : AsyncResult.isFailure(h.queries.runs)
          ? "offline"
          : "waiting";
      return h.div
        .class("rr-ribbon")
        .attrs({ role: "region", "aria-label": "Telemetry" })
        .children(
          h.dl(
            h.div
              .key("cp")
              .class("rr-ribbon-cell")
              .children(
                h.dt(h.span.class("rr-live").attr("aria-hidden", "true"), "CP"),
                h.dd(values.cp, values.cpFitted ? h.small(" W") : null),
              ),
            cell(h, "wPrime", "W′", values.wPrime, "kJ"),
            cell(h, "form", "Form", values.form, ""),
            cell(h, "runs", "Runs", values.runs, ""),
          ),
          h.dl
            .class("rr-ribbon-sync")
            .children(
              h.div
                .class("rr-ribbon-cell")
                .children(
                  h.dt.class("rr-visually-hidden").children("Sync"),
                  h.dd
                    .attr("data-sync", sync)
                    .children(
                      h.span.class("rr-live").attrs({ "aria-hidden": "true", "data-state": sync }),
                      SYNC_TEXT[sync],
                    ),
                ),
              values.lastRun === null ? null : cell(h, "lastRun", "Last run", values.lastRun, ""),
            ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer)));

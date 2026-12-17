import type { CpHistoryEntry, FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { effortMeter, heartRateMicroBar, resultPill } from "@leveret/ui/components/EffortView";
import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import { effortLevel, heartRateBar } from "@leveret/ui/geometry/effort";
import * as Arr from "effect/Array";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  clockText,
  finite,
  isoText,
  kilometres,
  numberText,
  paceSecPerKm,
  rowDayText,
  runTitle,
  signatureBars,
  timeText,
} from "../format.ts";
import { GetFitness, ListRuns } from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  type BestEffort,
  bestEfforts,
  FAMILY_NAMES,
  groupByWeek,
  hoursText,
  matchesFilter,
  personalBest,
  type RunFilter,
  type RunLoad,
  runLoads,
  type RunWeek,
} from "../runStats.ts";
import { familyBadge, loading, pageHeading, readFailure } from "../view.ts";

/** The size of the run signature in a row, in pixels. */
const SIGNATURE = { width: 176, height: 34 };

/** The value of the family filter that shows every family. */
const ALL_FAMILIES = "all";

/** The family filter: one family, or all of them. */
const FamilyFilter = Schema.Union([WorkoutFamily, Schema.Literal(ALL_FAMILIES)]);

const RunsMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { text: Schema.String },
  ChoseFamily: { value: Schema.String },
  ToggledBests: { on: Schema.Boolean },
  ClearedFilters: {},
});

type RunsMessage = typeof RunsMessage.Type;

/** The family of a filter choice, or all families for a value that is not a family. */
const familyChoice = (value: string): typeof FamilyFilter.Type =>
  Schema.is(WorkoutFamily)(value) ? value : ALL_FAMILIES;

/** The text of a missing value. */
const MISSING = "-";

/** The derived values of the runs list that each row reads. */
interface ListContext {
  readonly loads: ReadonlyMap<string, RunLoad | null>;
  readonly bests: ReadonlyArray<BestEffort>;
  readonly cpByRun: ReadonlyMap<string, CpHistoryEntry>;
  readonly highestHeartRate: number | null;
}

/** The highest heart rate of the loaded runs: the top of the heart rate micro-bar. */
const highestHeartRate = (runs: ReadonlyArray<RunSummary>): number | null => {
  const values = Arr.flatMap(runs, (run) =>
    Arr.filter(
      [finite(run.maxHeartRateBpm), finite(run.averageHeartRateBpm)],
      (value): value is number => value !== null && value > 0,
    ),
  );
  return values.length === 0 ? null : Math.max(...values);
};

/** The context of the rows from the runs and the fitness report, when it has loaded. */
const listContext = (
  runs: ReadonlyArray<RunSummary>,
  fitness: FitnessReportDocument | null,
): ListContext => ({
  loads: runLoads(runs, fitness === null ? [] : fitness.series),
  bests: bestEfforts(runs),
  cpByRun: new Map(
    Arr.map(
      fitness === null ? [] : fitness.cpHistory,
      (entry): readonly [string, CpHistoryEntry] => [entry.runId, entry],
    ),
  ),
  highestHeartRate: highestHeartRate(runs),
});

/**
 * The result pill of a run: the critical power of a test run, else the
 * longest standard duration at which the run holds the best power.
 */
const resultOf = <M>(h: Html.H<M>, run: RunSummary, context: ListContext) => {
  const cp = context.cpByRun.get(run.id);
  const cpWatts = cp === undefined ? null : finite(cp.leveretCpWatts);
  if (run.family === "test" && cpWatts !== null) {
    return resultPill(h, "cp", `${numberText(cpWatts)} W`, "CP");
  }
  const best = personalBest(run, context.bests);
  return best === null || best.watts === null
    ? h.span.class("rr-none").children(MISSING)
    : resultPill(h, "pr", `${best.watts} W`, `${best.name} PR`);
};

/** A number cell with a visually hidden name and unit for assistive technology. */
const numberCell = <M>(
  h: Html.H<M>,
  column: string,
  name: string,
  value: string,
  unit: string,
  strong = false,
) =>
  h.div
    .class("rr-cell", "rr-cell-num")
    .attr("data-col", column)
    .style(strong ? { fontWeight: "600" } : {})
    .children(
      h.span.class("rr-visually-hidden").children(`${name} `),
      value,
      unit === "" ? null : h.span.class("rr-visually-hidden").children(` ${unit}`),
    );

/**
 * One readout of a row on a narrow screen: the number with its unit below.
 * Assistive technology reads the name before the number.
 */
const narrowStat = <M>(h: Html.H<M>, key: string, name: string, value: string, unit: string) =>
  h.span
    .key(key)
    .children(
      h.span.class("rr-visually-hidden").children(`${name} `),
      value,
      unit === "" ? null : h.small(unit),
    );

/**
 * The text of a load. An estimated load starts with `~`, and assistive
 * technology reads "estimated" before it.
 */
const loadText = <M>(h: Html.H<M>, load: RunLoad | null) =>
  load === null
    ? [MISSING]
    : load.estimated
      ? [h.span.class("rr-visually-hidden").children("estimated "), `~${numberText(load.value)}`]
      : [numberText(load.value)];

/**
 * One run as a row of a week card: the day, the title, the family, the run
 * signature, the distance, the time, the pace, the power, the heart rate
 * with its micro-bar, the result pill, and the load with its 4-pip meter.
 * The whole row links to the review.
 */
const runRow = <M>(h: Html.H<M>, run: RunSummary, context: ListContext) => {
  const bars = signatureBars(run.signature64);
  const load = context.loads.get(run.id) ?? null;
  const level = effortLevel(load === null ? null : load.value);
  const heartRate = heartRateBar(run.averageHeartRateBpm, context.highestHeartRate);
  const distance = numberText(kilometres(run.distanceM), 2);
  const duration = clockText(run.durationSec);
  const pace = clockText(paceSecPerKm(run.averageSpeedMps));
  const power = numberText(run.averagePowerW);
  const bpm = numberText(run.averageHeartRateBpm);
  const title = runTitle(run);
  return h.li
    .key(run.id)
    .class("rr-run-row", "rr-runs-grid")
    .attr("data-family", run.family ?? "none")
    .children(
      h.div
        .class("rr-cell", "rr-cell-date")
        .attr("data-col", "date")
        .children(
          h.b(rowDayText(run.startedAt)),
          h.time
            .attr("datetime", isoText(run.startedAt) ?? undefined)
            .children(timeText(run.startedAt)),
        ),
      h.div
        .class("rr-cell")
        .attr("data-col", "run")
        .children(
          h.h3.class("rr-run-name").children(
            h.a
              .attrs({
                href: AppRoute.RunReview.href({ params: { runId: run.id } }),
                title,
              })
              .children(title),
          ),
        ),
      h.div
        .class("rr-cell")
        .attr("data-col", "family")
        .children(
          run.family === undefined
            ? h.span.class("rr-none").children(MISSING)
            : familyBadge(h, run.family),
        ),
      h.div
        .class("rr-cell")
        .attr("data-col", "signature")
        .children(
          RunSignatureView(h, {
            key: run.id,
            props: { pace: bars.pace, heartRate: bars.heartRate, ...SIGNATURE },
          }),
        ),
      numberCell(h, "km", "Distance", distance, "km", true),
      numberCell(h, "time", "Time", duration, ""),
      numberCell(h, "pace", "Pace", pace, "per km"),
      numberCell(h, "power", "Power", power, "W"),
      h.div
        .class("rr-cell", "rr-cell-num", "rr-cell-hr")
        .attr("data-col", "hr")
        .children(
          h.span(h.span.class("rr-visually-hidden").children("Heart rate "), bpm),
          heartRate === null ? null : heartRateMicroBar(h, heartRate),
        ),
      h.div
        .class("rr-cell", "rr-cell-result")
        .attr("data-col", "result")
        .children(resultOf(h, run, context)),
      h.div
        .class("rr-cell", "rr-cell-load")
        .attr("data-col", "load")
        .children(
          h.span(h.span.class("rr-visually-hidden").children("Load "), ...loadText(h, load)),
          effortMeter(h, level),
        ),
      h.div
        .class("rr-run-stats")
        .children(
          narrowStat(h, "km", "Distance", distance, "km"),
          narrowStat(h, "time", "Time", duration, ""),
          narrowStat(h, "pace", "Pace", pace, "/km"),
          narrowStat(h, "power", "Power", power, "W"),
          narrowStat(h, "hr", "Heart rate", bpm, "bpm"),
        ),
    );
};

/** The column heads that the week cards share. Assistive technology reads the names in each cell. */
const COLUMN_HEADS: ReadonlyArray<readonly [string, string, boolean]> = [
  ["date", "Date", false],
  ["run", "Run", false],
  ["family", "Family", false],
  ["signature", "Signature", false],
  ["km", "km", true],
  ["time", "Time", true],
  ["pace", "Pace /km", true],
  ["power", "Power W", true],
  ["hr", "HR bpm", true],
  ["result", "Result", false],
  ["load", "Load", true],
];

const columnHead = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-runs-head", "rr-runs-grid")
    .attr("aria-hidden", "true")
    .children(
      Arr.map(COLUMN_HEADS, ([column, label, numeric]) =>
        h.span
          .key(column)
          .attr("data-col", column)
          .style(
            numeric ? { textAlign: "right" } : column === "result" ? { textAlign: "center" } : {},
          )
          .children(label),
      ),
    );

/** The quiet head bar of a week: its name, its days, and the totals of its runs. */
const weekHead = <M>(h: Html.H<M>, week: RunWeek, context: ListContext) => {
  const count = week.runs.length;
  const distance = Arr.reduce(week.runs, 0, (sum, run) => sum + (finite(run.distanceM) ?? 0));
  const seconds = Arr.reduce(week.runs, 0, (sum, run) => sum + Math.max(0, run.durationSec));
  const loads = Arr.filter(
    Arr.map(week.runs, (run) => context.loads.get(run.id) ?? null),
    (value): value is RunLoad => value !== null,
  );
  const load = loads.length === 0 ? null : Arr.reduce(loads, 0, (sum, value) => sum + value.value);
  return h.div.class("rr-week-head").children(
    h.h2.attr("id", `week-${week.key}`).children(week.name, " ", h.span(week.range)),
    h.p
      .class("rr-week-sum")
      .style({ margin: "0" })
      .children(
        h.span(`${count} ${count === 1 ? "run" : "runs"}`),
        h.span(h.b(numberText(kilometres(distance), 1)), " km"),
        h.span(h.b(hoursText(seconds))),
        load === null ? null : h.span("Load ", h.b(numberText(load))),
      ),
  );
};

/** One week of runs: the head bar above a card with a row per run. */
const weekCard = <M>(h: Html.H<M>, week: RunWeek, context: ListContext) =>
  h.section
    .key(week.key)
    .class("rr-week")
    .attr("aria-labelledby", `week-${week.key}`)
    .children(
      weekHead(h, week, context),
      h.ul
        .class("rr-card", "rr-week-card")
        .children(Arr.map(week.runs, (run) => runRow(h, run, context))),
    );

/** The search field, the family filter and the PR switch of the runs list. */
const toolbar = (h: Html.H<RunsMessage>, filter: RunFilter) =>
  h.div
    .class("rr-toolbar")
    .attrs({ role: "search", "aria-label": "Filter runs" })
    .children(
      h.label.class("rr-search").children(
        icon(h, "search", 15),
        h.span.class("rr-visually-hidden").children("Search runs"),
        h.input
          .class("rr-input")
          .attrs({ type: "search", placeholder: "Search runs", autocomplete: "off" })
          .value(filter.query)
          .on("input", ({ value }) => RunsMessage.UpdatedQuery({ text: value })),
      ),
      h.select
        .class("rr-select")
        .attr("aria-label", "Family")
        .on("change", ({ value }) => RunsMessage.ChoseFamily({ value }))
        .children(
          h.option
            .key(ALL_FAMILIES)
            .attr("value", ALL_FAMILIES)
            .selected(filter.family === ALL_FAMILIES)
            .children("All families"),
          Arr.map(WorkoutFamily.literals, (family) =>
            h.option
              .key(family)
              .attr("value", family)
              .selected(filter.family === family)
              .children(FAMILY_NAMES[family]),
          ),
        ),
      h.label.class("rr-toggle").children(
        h.input
          .attrs({ type: "checkbox", role: "switch" })
          .checked(filter.bestsOnly)
          .on("change", ({ checked }) => RunsMessage.ToggledBests({ on: checked })),
        "PR only",
      ),
    );

/** `true` when any filter narrows the runs list. */
const hasActiveFilter = (filter: RunFilter): boolean =>
  Str.trim(filter.query) !== "" || filter.family !== ALL_FAMILIES || filter.bestsOnly;

/** The count text of the runs header, showing filtered count when a filter is active. */
const countLabel = (total: number, shown: number, filtered: boolean): string => {
  const unit = total === 1 ? "run" : "runs";
  return filtered ? `${shown} of ${total} ${unit}` : `${total} ${unit}`;
};

/** The head of the runs page: the title, the number of runs and the import link. */
const runsHead = <M>(h: Html.H<M>, total: number | null, shown: number | null, filtered: boolean) =>
  h.div.class("rr-page-head").children(
    h.div
      .style({ display: "flex", alignItems: "baseline", gap: "12px" })
      .children(
        pageHeading(h, "Runs"),
        total === null || total === 0
          ? null
          : h.span.class("rr-page-count").children(countLabel(total, shown ?? total, filtered)),
      ),
    total === null || total === 0
      ? null
      : h.a
          .class("rr-button", "rr-button-quiet")
          .attr("href", AppRoute.Import.href())
          .children(icon(h, "import", 16), "Import"),
  );

/** One step of the getting-started list. */
const checkStep = <M>(h: Html.H<M>, index: number, title: string, detail: string) =>
  h.li
    .key(String(index))
    .children(
      h.span.attr("aria-hidden", "true").children(String(index)),
      h.b(title),
      h.small(detail),
    );

/** The state of the runs page when the user has no run yet: the next steps in three lines. */
const emptyState = <M>(h: Html.H<M>) =>
  h.div
    .class("rr-card", "rr-empty")
    .attr("data-state", "empty")
    .children(
      h.div.class("rr-empty-lead").children(
        h.span.style({ color: "var(--color-deep-olive)" }).children(leveretMark(h, 44)),
        h.h2("No runs yet"),
        h.p(
          "Import your .fit files to see your past runs here, or pair your Watch for the next one.",
        ),
        h.div.class("rr-actions").children(
          h.a
            .class("rr-button")
            .attr("href", AppRoute.Import.href())
            .children(icon(h, "import", 18), "Import FIT files"),
          h.a
            .class("rr-button", "rr-button-quiet")
            .attr("href", AppRoute.Watch.href())
            .children(icon(h, "watch", 18), "Pair Watch"),
        ),
      ),
      h.ol
        .class("rr-checklist")
        .attr("aria-label", "Getting started")
        .children(
          checkStep(h, 1, "Import your runs", ".fit files, up to 12 MB each"),
          checkStep(h, 2, "Pair your Watch", "Six-character code, about a minute"),
          checkStep(h, 3, "Run your first workout", "The Watch sends it here on its own"),
        ),
    );

/** The runs list: the toolbar, the shared column heads and a card per week. */
const runsList = (
  h: Html.H<RunsMessage>,
  shown: ReadonlyArray<RunSummary>,
  context: ListContext,
  filter: RunFilter,
) =>
  h.div.class("rr-runs").children(
    toolbar(h, filter),
    shown.length === 0
      ? h.div
          .class("rr-card", "rr-card-pad")
          .attr("data-state", "no-match")
          .children(
            h.p.class("rr-muted").style({ margin: "0 0 12px" }).children("No matching runs."),
            h.button
              .attr("type", "button")
              .class("rr-button", "rr-button-quiet", "rr-button-sm")
              .on("click", RunsMessage.ClearedFilters())
              .children("Clear filters"),
          )
      : h.div
          .class("rr-runs")
          .attr("aria-label", "Runs")
          .attr("role", "group")
          .children(
            columnHead(h),
            Arr.map(groupByWeek(shown), (week) => weekCard(h, week, context)),
          ),
  );

/**
 * The runs of the user, newest first, in a card per week with one shared
 * column head. A search field, a family filter and a PR switch filter the
 * loaded runs in the browser.
 */
export const RunsPage = Html.component({
  name: "RunsPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    query: Schema.String,
    family: FamilyFilter,
    bestsOnly: Schema.Boolean,
  }),
  message: RunsMessage,
  queries: {
    runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) },
    fitness: { query: GetFitness, args: ({ props }) => ({ userId: props.userId }) },
  },
})
  .make({
    init: () => ({ query: "", family: ALL_FAMILIES, bestsOnly: false }),
    update: {
      UpdatedQuery: ($, { text }) => $.evolve({ query: text }),
      ChoseFamily: ($, { value }) => $.evolve({ family: familyChoice(value) }),
      ToggledBests: ($, { on }) => $.evolve({ bestsOnly: on }),
      ClearedFilters: ($) => $.set({ query: "", family: ALL_FAMILIES, bestsOnly: false }),
    },
    head: () => [Head.title("Runs")],
    view: (h, model) => {
      const fitness = AsyncResult.isSuccess(h.queries.fitness) ? h.queries.fitness.value : null;
      const loaded = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : null;
      const context = loaded === null ? null : listContext(loaded, fitness);
      const shown =
        loaded === null || context === null
          ? null
          : Arr.filter(loaded, (run) => matchesFilter(run, model, context.bests));
      return h.section.class("rr-page").children(
        runsHead(
          h,
          loaded === null ? null : loaded.length,
          shown === null ? null : shown.length,
          hasActiveFilter(model),
        ),
        AsyncResult.match(h.queries.runs, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            value.runs.length === 0 || context === null || shown === null
              ? emptyState(h)
              : runsList(h, shown, context, model),
        }),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListRuns.layer, GetFitness.layer)));

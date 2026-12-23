import {
  type CpHistoryEntry,
  type FitnessReportDocument,
  type RunListDocument,
  type RunSummary,
  RunSurface,
} from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { Shoe } from "@leveret/contract/Shoes";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { effortMeter, heartRateMicroBar, resultPill } from "@leveret/ui/components/EffortView";
import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import { RunSignatureView } from "@leveret/ui/components/RunSignatureView";
import { effortLevel, heartRateBar } from "@leveret/ui/geometry/effort";
import type { PowerUnit } from "@leveret/ui/geometry/timeSeries";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  clockText,
  finite,
  isoText,
  numberText,
  runPace,
  rowDayText,
  runTitle,
  signatureBars,
  timeText,
  MISSING,
} from "../format.ts";
import { clockSubscription } from "../clock.ts";
import { effectiveCp, runPowerDisplay } from "../criticalPower.ts";
import { runClock, timeZoneOf } from "../days.ts";
import {
  GetFitness,
  GetSettings,
  keptResult,
  isNotLoaded,
  ListRuns,
  ListShoes,
  shownSettings,
  shownValue,
} from "../leveret.ts";
import { OfflineBanner } from "../OfflineBanner.ts";
import { AppRoute } from "../routes.ts";
import {
  keptNotice,
  focusAfterRestore,
  restoreRun,
  restoreRunLayer,
  TrashNotice,
  DeletedRun,
  undoNotice,
} from "../runTrash.ts";
import {
  type BestEffort,
  bestEfforts,
  FAMILY_NAMES,
  groupByWeek,
  hoursText,
  matchesFilter,
  personalBest,
  relativeWeekName,
  type RunFilter,
  type RunLoad,
  runLoads,
  sumLoads,
  type RunWeek,
  SURFACE_NAMES,
  shoeName,
  onActiveScale,
} from "../runStats.ts";
import {
  distanceNumber,
  paceNumber,
  type PowerDisplay,
  powerNumber,
  UNIT_HEADS,
  withPowerUnit,
} from "../units.ts";
import {
  ariaFlag,
  familyBadge,
  raceBadge,
  loading,
  oldBanner,
  pageHeading,
  readFailure,
  unreadableNotice,
  valueText,
} from "../view.ts";
import { StartSteps } from "./runs/StartSteps.ts";

/** The size and the number of bars of the run signature in a row, as in the run row of the Paper design. */
const SIGNATURE = { width: 176, height: 34, bars: 44 };

/** The value of a filter that lets every run pass. */
const ALL = "all";

/** The family filter: one family, or all of them. */
const FamilyFilter = Schema.Union([WorkoutFamily, Schema.Literal(ALL)]);

/** The surface filter: one surface, or all of them. */
const SurfaceFilter = Schema.Union([RunSurface, Schema.Literal(ALL)]);

const AppNavigation = Router.navigable(AppRoute);

const RunsMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { text: Schema.String },
  ChoseFamily: { value: Schema.String },
  ChoseShoe: { value: Schema.String },
  ChoseSurface: { value: Schema.String },
  ToggledBests: { on: Schema.Boolean },
  ClearedFilters: {},
  ShowedDeleted: { run: DeletedRun },
  ClickedUndo: { run: DeletedRun },
  AnsweredUndo: { notice: TrashNotice },
  ReadClock: { now: Schema.Finite },
});

type RunsMessage = typeof RunsMessage.Type;

/** Reads the clock of the browser, to name this week and last week. */
const ReadClock = Command.make("leveret/RunsReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => RunsMessage.ReadClock({ now }))),
);

/** The family of a filter choice, or all families for a value that is not a family. */
const familyChoice = (value: string): typeof FamilyFilter.Type =>
  Schema.is(WorkoutFamily)(value) ? value : ALL;

/** The surface of a filter choice, or all surfaces for a value that is not a surface. */
const surfaceChoice = (value: string): typeof SurfaceFilter.Type =>
  Schema.is(RunSurface)(value) ? value : ALL;

/** The filters of the runs list that no choice narrows. */
const NO_FILTER: RunFilter = { query: "", family: ALL, shoe: ALL, surface: ALL, bestsOnly: false };

/** The derived values of the runs list that each row reads. */
interface ListContext {
  /** The runs with a stored part that the server could not read. */
  readonly incompleteIds: ReadonlyArray<string>;
  readonly loads: ReadonlyMap<string, RunLoad | null>;
  readonly bests: ReadonlyArray<BestEffort>;
  readonly cpByRun: ReadonlyMap<string, CpHistoryEntry>;
  readonly highestHeartRate: number | null;
  readonly unit: DistanceUnit;
  /** The unit of the power column. A run without a CP shows watts with their unit. */
  readonly powerUnit: PowerUnit;
  readonly display: (run: RunSummary) => PowerDisplay;
  readonly timeZone: string;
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

/** The context of the rows from the list and the fitness report, or `null` before the list has loaded. */
const listContext = (
  document: Pick<RunListDocument, "runs" | "incompleteIds"> | null,
  fitness: FitnessReportDocument | null,
  settings: UserSettings | null,
  timeZone: string,
): ListContext | null => {
  const display = (run: RunSummary): PowerDisplay => runPowerDisplay(run, settings);
  return document === null
    ? null
    : {
        incompleteIds: document.incompleteIds ?? [],
        loads: runLoads(document.runs, fitness === null ? [] : fitness.series),
        bests: bestEfforts(onActiveScale(document.runs, fitness?.powerSource)),
        cpByRun: new Map(
          Arr.map(
            fitness === null ? [] : fitness.cpHistory,
            (entry): readonly [string, CpHistoryEntry] => [entry.runId, entry],
          ),
        ),
        highestHeartRate: highestHeartRate(document.runs),
        unit: settings?.distanceUnit ?? "km",
        powerUnit: Arr.some(document.runs, (run) => display(run).unit === "% CP") ? "% CP" : "W",
        display,
        timeZone,
      };
};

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
  const display = context.display(run);
  return best === null || best.watts === null
    ? h.span.class("rr-none").children(MISSING)
    : resultPill(
        h,
        "pr",
        withPowerUnit(powerNumber(best.watts, display), display.unit),
        `${best.name} PR`,
      );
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

/** The power of a row. A power in another unit than the head has its unit beside it. */
const powerCell = <M>(h: Html.H<M>, run: RunSummary, { display, powerUnit }: ListContext) => {
  const shown = display(run);
  const power = powerNumber(run.averagePowerW, shown);
  return shown.unit === powerUnit || run.averagePowerW === null
    ? numberCell(h, "power", "Power", power, powerUnit)
    : numberCell(h, "power", "Power", withPowerUnit(power, shown.unit), "");
};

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

/** The text of a load, with the mark of an estimate. */
const loadText = <M>(h: Html.H<M>, load: RunLoad | null) =>
  load === null
    ? [MISSING]
    : valueText(h, { text: numberText(load.value), estimated: load.estimated });

/** The lowest and the highest usable value of a series, or `null` without one. */
const seriesRange = (
  values: ReadonlyArray<number | null>,
): { readonly low: number; readonly high: number } | null => {
  const usable = Arr.filter(
    Arr.map(values, finite),
    (value): value is number => value !== null && value > 0,
  );
  return usable.length === 0 ? null : { low: Math.min(...usable), high: Math.max(...usable) };
};

/** The name of a run signature: the ranges that the bars draw. */
const signatureLabel = ({ signature64 }: RunSummary, unit: DistanceUnit): string => {
  const pace = seriesRange(signature64.paceSecPerKm);
  const heartRate = seriesRange(signature64.heartRateBpm);
  const paceText =
    pace === null
      ? "no pace"
      : `pace ${paceNumber(pace.low, unit)} to ${paceNumber(pace.high, unit)} per ${unit}`;
  const heartRateText =
    heartRate === null
      ? "no heart rate"
      : `heart rate ${numberText(heartRate.low)} to ${numberText(heartRate.high)} bpm`;
  return `Signature: ${paceText}, ${heartRateText}`;
};

/**
 * One run as a row of a week card: the day, the title, the family, the run
 * signature, the distance, the time, the pace, the power, the heart rate
 * with its micro-bar, the result pill, and the load with its 4-pip meter.
 * The whole row links to the review.
 */
const runRow = <M>(h: Html.H<M>, run: RunSummary, context: ListContext) => {
  const { unit } = context;
  const bars = signatureBars(run.signature64);
  const load = context.loads.get(run.id) ?? null;
  const level = effortLevel(load === null ? null : load.value);
  const heartRate = heartRateBar(run.averageHeartRateBpm, context.highestHeartRate);
  const distance = distanceNumber(run.distanceM, unit);
  const duration = clockText(run.durationSec);
  const pace = paceNumber(runPace(run), unit);
  const display = context.display(run);
  const power = powerNumber(run.averagePowerW, display);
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
          h.b(rowDayText(runClock(run))),
          h.time
            .attr("datetime", isoText(run.startedAt) ?? undefined)
            .children(timeText(runClock(run))),
        ),
      h.div
        .class("rr-cell")
        .attr("data-col", "run")
        .children(
          h.div.class("rr-run-title").children(
            h.h3.class("rr-run-name").children(
              h.a
                .attrs({
                  href: AppRoute.RunReview.href({ params: { runId: run.id } }),
                  title,
                })
                .children(title),
            ),
            run.isRace === true ? raceBadge(h) : null,
          ),
          Arr.contains(context.incompleteIds, run.id)
            ? h.span.class("rr-micro").children("Incomplete")
            : null,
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
            props: {
              pace: bars.pace,
              heartRate: bars.heartRate,
              label: signatureLabel(run, unit),
              ...SIGNATURE,
            },
          }),
        ),
      numberCell(h, "distance", "Distance", distance, unit, true),
      numberCell(h, "time", "Time", duration, ""),
      numberCell(h, "pace", "Pace", pace, `per ${unit}`),
      powerCell(h, run, context),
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
          narrowStat(h, "distance", "Distance", distance, unit),
          narrowStat(h, "time", "Time", duration, ""),
          narrowStat(h, "pace", "Pace", pace, `/${unit}`),
          narrowStat(h, "power", "Power", power, display.unit),
          narrowStat(h, "hr", "Heart rate", bpm, "bpm"),
        ),
    );
};

/** The column heads that the week cards share. Assistive technology reads the names in each cell. */
const columnHeads = ({
  unit,
  powerUnit,
}: ListContext): ReadonlyArray<readonly [string, string, boolean]> => [
  ["date", "Date", false],
  ["run", "Run", false],
  ["family", "Family", false],
  ["signature", "Signature", false],
  ["distance", UNIT_HEADS[unit], true],
  ["time", "Time", true],
  ["pace", `Pace /${unit}`, true],
  ["power", `Power ${powerUnit}`, true],
  ["hr", "HR bpm", true],
  ["result", "Result", false],
  ["load", "Load", true],
];

const columnHead = <M>(h: Html.H<M>, context: ListContext) =>
  h.div
    .class("rr-runs-head", "rr-runs-grid")
    .attr("aria-hidden", "true")
    .children(
      Arr.map(columnHeads(context), ([column, label, numeric]) =>
        h.span
          .key(column)
          .attr("data-col", column)
          .style(
            numeric ? { textAlign: "right" } : column === "result" ? { textAlign: "center" } : {},
          )
          .children(label),
      ),
    );

/**
 * The head bar of a week: its name and its days in uppercase, the number of
 * runs, and the distance, the time and the load in the columns of its runs.
 * The unit shows on a narrow screen, which has no column heads.
 */
const weekHead = <M>(h: Html.H<M>, week: RunWeek, context: ListContext, now: number | null) => {
  const count = week.runs.length;
  const distance = Arr.reduce(week.runs, 0, (sum, run) => sum + (finite(run.distanceM) ?? 0));
  const seconds = Arr.reduce(week.runs, 0, (sum, run) => sum + Math.max(0, run.durationSec));
  const load = sumLoads(Arr.map(week.runs, (run) => context.loads.get(run.id)));
  return h.div
    .class("rr-week-head", "rr-runs-grid")
    .children(
      h.h2
        .attr("id", `week-${week.key}`)
        .children(relativeWeekName(week, now, context.timeZone), " ", h.span(week.range)),
      h.p
        .class("rr-week-sum")
        .children(
          h.span.attr("data-col", "runs").children(`${count} ${count === 1 ? "run" : "runs"}`),
          " ",
          h.span
            .attr("data-col", "distance")
            .children(
              h.b(distanceNumber(distance, context.unit)),
              h.span.class("rr-week-unit").children(` ${context.unit}`),
            ),
          " ",
          h.span.attr("data-col", "time").children(h.b(hoursText(seconds))),
          " ",
          h.span
            .attr("data-col", "load")
            .children(h.span.class("rr-week-unit").children("Load "), loadText(h, load)),
        ),
    );
};

/** One week of runs: the head bar above a card with a row per run. */
const weekCard = <M>(h: Html.H<M>, week: RunWeek, context: ListContext, now: number | null) =>
  h.section
    .key(week.key)
    .class("rr-week")
    .attr("aria-labelledby", `week-${week.key}`)
    .children(
      weekHead(h, week, context, now),
      h.ul
        .class("rr-card", "rr-week-card")
        .children(Arr.map(week.runs, (run) => runRow(h, run, context))),
    );

/** The choices of the filters of the runs list that the loaded runs can narrow. */
interface FilterChoices {
  readonly shoes: ReadonlyArray<readonly [string, string]>;
  readonly surfaces: ReadonlyArray<RunSurface>;
}

/**
 * The shoes and the surfaces of the loaded runs. A shoe needs its name from
 * the shoe list. A filter without a choice is not shown.
 */
const filterChoices = (
  runs: ReadonlyArray<RunSummary>,
  shoes: ReadonlyArray<Shoe>,
): FilterChoices => {
  const used = new Set(Arr.map(runs, (run) => run.shoeId));
  const surfaces = new Set(Arr.map(runs, (run) => run.surface));
  return {
    shoes: Arr.map(
      Arr.filter(shoes, (shoe) => used.has(shoe.id)),
      (shoe): readonly [string, string] => [shoe.id, shoeName(shoe)],
    ),
    surfaces: Arr.filter(RunSurface.literals, (surface) => surfaces.has(surface)),
  };
};

/** A select of the filter bar: the quiet name, then the choice in ink, with `Any` first. */
const filterSelect = (
  h: Html.H<RunsMessage>,
  name: string,
  value: string,
  options: ReadonlyArray<readonly [string, string]>,
  choose: (value: string) => RunsMessage,
) =>
  h.label.class("rr-select-field").children(
    h.span(name),
    h.select
      .class("rr-select")
      .on("change", ({ value: chosen }) => choose(chosen))
      .children(
        h.option
          .key(ALL)
          .attr("value", ALL)
          .selected(value === ALL)
          .children("Any"),
        Arr.map(options, ([key, label]) =>
          h.option
            .key(key)
            .attr("value", key)
            .selected(value === key)
            .children(label),
        ),
      ),
  );

/** The choices of the family segmented control: all families, then each family. */
const FAMILY_CHOICES: ReadonlyArray<typeof FamilyFilter.Type> = [ALL, ...WorkoutFamily.literals];

/** The segmented control of the run families, at the right of the page title. */
const familyTabs = (h: Html.H<RunsMessage>, family: typeof FamilyFilter.Type) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "group", "aria-label": "Family" })
    .children(
      Arr.map(FAMILY_CHOICES, (choice) =>
        h.button
          .key(choice)
          .attrs({ type: "button", "aria-pressed": ariaFlag(family === choice) })
          .class("rr-tab")
          .on("click", RunsMessage.ChoseFamily({ value: choice }))
          .children(choice === ALL ? "All" : FAMILY_NAMES[choice]),
      ),
    );

/** The link to the deleted runs. */
const trashLink = <M>(h: Html.H<M>) =>
  h.a
    .class("rr-button", "rr-button-quiet")
    .attr("href", AppRoute.Trash.href())
    .children(icon(h, "trash", 14), "Trash");

/** The filter bar of the runs list: the search field, the shoe and surface selects, and the PR switch. */
const toolbar = (h: Html.H<RunsMessage>, filter: RunFilter, choices: FilterChoices) =>
  h.div
    .class("rr-toolbar")
    .attrs({ role: "search", "aria-label": "Filter runs" })
    .children(
      h.label.class("rr-search").children(
        icon(h, "search", 14),
        h.span.class("rr-visually-hidden").children("Search runs"),
        h.input
          .attrs({ type: "search", placeholder: "Search runs...", autocomplete: "off" })
          .value(filter.query)
          .on("input", ({ value }) => RunsMessage.UpdatedQuery({ text: value })),
      ),
      choices.shoes.length === 0
        ? null
        : filterSelect(h, "Shoe", filter.shoe, choices.shoes, (value) =>
            RunsMessage.ChoseShoe({ value }),
          ),
      choices.surfaces.length === 0
        ? null
        : filterSelect(
            h,
            "Surface",
            filter.surface,
            Arr.map(choices.surfaces, (surface): readonly [string, string] => [
              surface,
              SURFACE_NAMES[surface],
            ]),
            (value) => RunsMessage.ChoseSurface({ value }),
          ),
      h.label.class("rr-toggle").children(
        h.input
          .attrs({ type: "checkbox", role: "switch" })
          .checked(filter.bestsOnly)
          .on("change", ({ checked }) => RunsMessage.ToggledBests({ on: checked })),
        "PR only",
      ),
      h.a
        .class("rr-button", "rr-button-quiet")
        .attr("href", AppRoute.Import.href())
        .children(icon(h, "import", 14), "Import"),
      trashLink(h),
    );

/** The runs that match the filter, or `null` before the list has loaded. */
const matchingRuns = (
  runs: ReadonlyArray<RunSummary> | null,
  context: ListContext | null,
  filter: RunFilter,
): ReadonlyArray<RunSummary> | null =>
  runs === null || context === null
    ? null
    : Arr.filter(runs, (run) => matchesFilter(run, filter, context.bests));

/** `true` when any filter narrows the runs list. */
const hasActiveFilter = (filter: RunFilter): boolean =>
  Str.trim(filter.query) !== "" ||
  filter.family !== ALL ||
  filter.shoe !== ALL ||
  filter.surface !== ALL ||
  filter.bestsOnly;

/** The count text of the runs list, showing the filtered count when a filter is active. */
const countLabel = (total: number, shown: number, filtered: boolean): string => {
  const unit = total === 1 ? "run" : "runs";
  return filtered ? `${shown} of ${total} ${unit}` : `${total} ${unit}`;
};

/**
 * The head of the runs page: the title, and the family segmented control
 * when the user has runs. The number of shown runs is a status for
 * assistive technology.
 */
const runsHead = (
  h: Html.H<RunsMessage>,
  total: number | null,
  shown: number | null,
  filter: RunFilter,
) =>
  h.div.class("rr-page-head").children(
    pageHeading(h, "Runs"),
    total === null || total === 0 ? null : familyTabs(h, filter.family),
    total === null || total === 0
      ? null
      : h.p
          .class("rr-visually-hidden", "rr-page-count")
          .attr("role", "status")
          .children(countLabel(total, shown ?? total, hasActiveFilter(filter))),
  );

/** The state of the runs page when the user has no run yet: the first steps. */
const emptyState = (h: Html.H<RunsMessage>, userId: string, now: number | null) =>
  h.div
    .class("rr-card", "rr-empty")
    .attr("data-state", "empty")
    .children(
      h.div
        .class("rr-empty-lead")
        .children(
          h.span.style({ color: "var(--color-deep-olive)" }).children(leveretMark(h, 44)),
          h.h2("No runs yet"),
          trashLink(h),
        ),
      startSteps(h, userId, false, now),
    );

/** The first steps. One key keeps them the same component after the first run. */
const startSteps = (h: Html.H<RunsMessage>, userId: string, hasRuns: boolean, now: number | null) =>
  StartSteps(h, { key: "start", props: { userId, hasRuns, now } });

/** Tells if the reads show that the runner has no critical power at all. */
const hasNoCp = (fitness: FitnessReportDocument | null, settings: UserSettings | null): boolean =>
  fitness !== null &&
  settings !== null &&
  effectiveCp(settings, finite(fitness.latestCpWatts)) === null;

/** The runs list: the toolbar, the shared column heads and a card per week. */
const runsList = (
  h: Html.H<RunsMessage>,
  shown: ReadonlyArray<RunSummary>,
  context: ListContext,
  filter: RunFilter,
  choices: FilterChoices,
  now: number | null,
) =>
  h.div.class("rr-runs").children(
    toolbar(h, filter, choices),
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
          .class("rr-runs-table")
          .attr("aria-label", "Runs")
          .attr("role", "group")
          .children(
            columnHead(h, context),
            Arr.map(groupByWeek(shown), (week) => weekCard(h, week, context, now)),
          ),
  );

/**
 * The runs of the user, newest first, in a card per week with one shared
 * column head, as in the Paper design. A family segmented control, a search
 * field, shoe and surface selects and a PR switch filter the loaded runs in
 * the browser.
 */
export const RunsPage = Html.component({
  name: "RunsPage",
  props: Schema.Struct({
    userId: Schema.String,
    shown: Schema.Boolean,
    /** The run that the runner just deleted, or `null`. */
    deleted: Schema.NullOr(DeletedRun),
  }),
  model: Schema.Struct({
    query: Schema.String,
    family: FamilyFilter,
    shoe: Schema.String,
    surface: SurfaceFilter,
    bestsOnly: Schema.Boolean,
    now: Schema.NullOr(Schema.Finite),
    /** The run that the runner just deleted. The URL no longer names it. */
    notice: TrashNotice,
  }),
  message: RunsMessage,
  restore: (model) => ({ ...model, notice: keptNotice(model.notice) }),
  queries: {
    runs: { query: ListRuns, args: ({ props }) => ({ userId: props.userId }) },
    fitness: { query: GetFitness, args: ({ props }) => ({ userId: props.userId }) },
    shoes: { query: ListShoes, args: ({ props }) => ({ userId: props.userId }) },
    settings: { query: GetSettings, args: ({ props }) => ({ userId: props.userId }) },
  },
})
  .make({
    init: ($) =>
      $.set({ ...NO_FILTER, now: null, notice: TrashNotice.None() }).run(ReadClock.make({})),
    update: {
      UpdatedQuery: ($, { text }) => $.evolve({ query: text }),
      ChoseFamily: ($, { value }) => $.evolve({ family: familyChoice(value) }),
      ChoseShoe: ($, { value }) => $.evolve({ shoe: value }),
      ChoseSurface: ($, { value }) => $.evolve({ surface: surfaceChoice(value) }),
      ToggledBests: ($, { on }) => $.evolve({ bestsOnly: on }),
      ClearedFilters: ($) => $.evolve(NO_FILTER),
      ReadClock: ($, { now }) => $.evolve({ now }),
      // Without `deleted` in the URL, a reload or Back does not show the message again.
      ShowedDeleted: ($, { run }) =>
        $.evolve({ notice: () => TrashNotice.Deleted({ run }) }).run(
          AppNavigation.Runs.replace().pipe(Command.asNoop),
        ),
      ClickedUndo: ($, { run }) =>
        $.model.notice._tag === "Restoring"
          ? $.evolve({})
          : $.evolve({ notice: () => TrashNotice.Restoring({ run }) }).run(
              restoreRun($.props.userId, run, (notice) => RunsMessage.AnsweredUndo({ notice })),
            ),
      AnsweredUndo: ($, { notice }) =>
        $.evolve({ notice: () => notice }).run(focusAfterRestore(notice)),
    },
    subscriptions: ({ props: { shown, deleted } }) => [
      shown && clockSubscription((now) => RunsMessage.ReadClock({ now })),
      shown &&
        deleted !== null &&
        Subscription.make(
          `showed-deleted-${deleted.runId}-${deleted.changeSeq}`,
          Stream.sync(() => RunsMessage.ShowedDeleted({ run: deleted })),
        ),
    ],
    head: () => [Head.title("Runs")],
    view: (h, model) => {
      const fitness = shownValue(h.queries.fitness);
      const shoes = shownValue(h.queries.shoes)?.shoes ?? [];
      const document = shownValue(h.queries.runs);
      const loaded = document?.runs ?? null;
      const context = listContext(
        document,
        fitness,
        shownSettings(h.queries.settings),
        timeZoneOf(shownSettings(h.queries.settings)),
      );
      const shown = matchingRuns(loaded, context, model);
      return h.section.class("rr-page").children(
        runsHead(
          h,
          loaded === null ? null : loaded.length,
          shown === null ? null : shown.length,
          model,
        ),
        undoNotice(
          h,
          h.props.deleted === null ? model.notice : TrashNotice.Deleted({ run: h.props.deleted }),
          (run) => RunsMessage.ClickedUndo({ run }),
        ),
        oldBanner(h, [h.queries.runs, h.queries.fitness, h.queries.shoes, h.queries.settings]),
        unreadableNotice(h, "run", document?.unreadableIds),
        AsyncResult.match(keptResult(h.queries.runs), {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            value.runs.length === 0 || context === null || shown === null
              ? emptyState(h, h.props.userId, model.now)
              : [
                  // Without these reads it is not known if the runner needs the first steps.
                  Arr.some([h.queries.fitness, h.queries.settings], isNotLoaded)
                    ? OfflineBanner(h, { key: "not-loaded", props: { loss: "list" } })
                    : null,
                  hasNoCp(fitness, shownSettings(h.queries.settings))
                    ? startSteps(h, h.props.userId, true, model.now)
                    : null,
                  runsList(h, shown, context, model, filterChoices(value.runs, shoes), model.now),
                ],
        }),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListRuns.layer,
        GetFitness.layer,
        ListShoes.layer,
        GetSettings.layer,
        restoreRunLayer,
      ),
    ),
  );

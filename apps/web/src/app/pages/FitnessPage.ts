import type { PredictionDocument } from "@leveret/contract/Prediction";
import type { DistanceRecords, RecordsDocument } from "@leveret/contract/Records";
import type { PowerSource } from "@leveret/contract/Recording";
import type { FitnessDailyPoint, FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { UserSettings } from "@leveret/contract/Settings";
import type { DistanceUnit } from "@leveret/ui/geometry/units";
import { seriesThrough } from "@leveret/models/Fitness";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";
import { Command, Component, Head, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "../clock.ts";
import { compareTable } from "../compareTable.ts";
import { effectiveCp } from "../criticalPower.ts";
import { dayIn, runDay, timeZoneOf } from "../days.ts";
import { clockText, finite, numberText, standardDistance } from "../format.ts";
import {
  GetFitness,
  GetPrediction,
  GetRecords,
  GetSettings,
  keptResult,
  ListRuns,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../leveret.ts";
import { mainPrediction, predictionGap, raceName } from "../prediction.ts";
import { AppRoute } from "../routes.ts";
import {
  effortEligibility,
  isEstimatedLoad,
  onActiveScale,
  POWER_SOURCE_NAMES,
} from "../runStats.ts";
import { todayOf as scheduleToday } from "../scheduled.ts";
import {
  ariaFlag,
  loading,
  oldBanner,
  pageHeading,
  readFailure,
  rowHead,
  unreadableNotice,
  valueText,
} from "../view.ts";
import { cpHistoryCard, type PowerDuration, powerDurationCard } from "./fitness/cpCards.ts";
import {
  CHART_RANGES,
  ChartRange,
  type CpRow,
  changeText,
  cpDetailText,
  newestEfforts,
  newestFitted,
  cpByDay,
  cpSparkPoints,
  dayMonthText,
  isoDayMs,
  reportCpRows,
  type SparkPoint,
  sevenDayChange,
  SPARK,
  sparkPoints,
  testDays,
  weekdayText,
  wholeText,
  windowDays,
} from "./fitness/data.ts";
import { StartCpCard } from "./fitness/StartCpCard.ts";
import { gapView } from "./plan/goalCard.ts";
import { loadChart } from "./fitness/loadChart.ts";

/** The record list that the Best Efforts strip shows. */
const RecordScope = Schema.Literals(["allTime", "currentYear"]);

type RecordScope = typeof RecordScope.Type;

const FitnessMessage = UiSchema.TaggedEnum({
  ChoseScope: { scope: RecordScope },
  ChoseRange: { range: ChartRange },
  ReadClock: { now: Schema.Finite },
});

type FitnessMessage = typeof FitnessMessage.Type;

/** Reads the clock of the browser, to name today in the chart and a new record. */
const ReadClock = Command.make("leveret/FitnessReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => FitnessMessage.ReadClock({ now }))),
);

/** The best record of one distance in a scope, or `null` without one. */
const bestRecord = (distance: DistanceRecords, scope: RecordScope) =>
  Option.getOrNull(Arr.head(scope === "allTime" ? distance.allTime : distance.currentYear));

/** The days within which a record counts as new. */
const NEW_RECORD_DAYS = 7;

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/** `true` for a record of the last seven days before `now`. */
const isNewRecord = (date: string, now: number | null): boolean => {
  const at = isoDayMs(date);
  return (
    now !== null && Number.isFinite(at) && now - at >= 0 && now - at < NEW_RECORD_DAYS * DAY_MS
  );
};

/** One distance cell of the Best Efforts strip. */
const recordCell = (
  h: Html.H<FitnessMessage>,
  distance: DistanceRecords,
  scope: RecordScope,
  now: number | null,
) => {
  const record = bestRecord(distance, scope);
  const names = standardDistance(distance.distanceM);
  const fresh = record !== null && isNewRecord(record.date, now);
  return h.div
    .key(String(distance.distanceM))
    .class("rr-fit-best")
    .attrs({ role: "group", "aria-label": `Best ${names.name}` })
    .attr("data-distance", String(distance.distanceM))
    .children(
      h.div
        .class("rr-fit-best-top")
        .children(
          h.span.class("rr-fit-best-label").children(names.label),
          h.span
            .class("rr-fit-best-value")
            .children(record === null ? "-" : clockText(record.elapsedSeconds)),
        ),
      record === null
        ? h.span.class("rr-fit-best-meta").children("No effort")
        : h.a
            .key("run")
            .class("rr-fit-best-meta")
            .attr("data-new", fresh ? "true" : undefined)
            .attr("href", AppRoute.RunReview.href({ params: { runId: record.runId } }))
            .children(
              fresh
                ? [h.b.key("new").children("New"), " ", dayMonthText(record.date)]
                : weekdayText(record.date),
            ),
      unreadableNotice(h, "time", distance.unreadableIds),
    );
};

/** The scope toggle of the Best Efforts strip: all-time or this year. */
const scopeToggle = (h: Html.H<FitnessMessage>, scope: RecordScope, year: number) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "group", "aria-label": "Records period" })
    .children(
      Arr.map(
        [
          ["allTime", "All-time"],
          ["currentYear", String(year)],
        ] as const,
        ([value, label]) =>
          h.button
            .key(value)
            .class("rr-tab")
            .attrs({ type: "button", "aria-pressed": ariaFlag(scope === value) })
            .on("click", FitnessMessage.ChoseScope({ scope: value }))
            .children(label),
      ),
    );

/**
 * The Best Efforts strip of `GET /records`: the fastest elapsed time at each
 * standard distance, all-time or this year, with its day.
 */
const recordsStrip = (
  h: Html.H<FitnessMessage>,
  records: RecordsDocument,
  scope: RecordScope,
  now: number | null,
) => {
  const distances = records.distances;
  return h.section
    .class("rr-card", "rr-fit-bests")
    .attr("aria-label", "Best efforts")
    .children(
      h.div
        .class("rr-fit-bests-name")
        .children(
          h.h2.class("rr-card-title").children("Best efforts"),
          h.span.class("rr-micro").children("Elapsed time PRs"),
          unreadableNotice(h, "time", records.unreadableIds),
        ),
      distances.length === 0
        ? h.p.class("rr-muted", "rr-fit-bests-list").children("No efforts yet.")
        : h.div
            .class("rr-fit-bests-list")
            .children(Arr.map(distances, (distance) => recordCell(h, distance, scope, now))),
      scopeToggle(h, scope, records.year),
    );
};

/** The glyph strokes of each hero, on the 20 by 20 grid of the Paper design. */
const HERO_GLYPHS: Readonly<
  Record<
    "cp" | "fitness" | "fatigue" | "form",
    ReadonlyArray<{ readonly d: string; readonly opacity?: string }>
  >
> = {
  cp: [{ d: "M11 2.5 4.5 11h5l-1 6.5L15.5 9h-5z" }],
  fitness: [{ d: "M3 14.5c2.5 0 3.5-7 7-7s4.5 4 7 4" }, { d: "M3 17h14", opacity: "0.5" }],
  fatigue: [
    {
      d: "M10 16.5s-6.5-3.8-6.5-8.4A3.5 3.5 0 0 1 10 6a3.5 3.5 0 0 1 6.5 2.1c0 4.6-6.5 8.4-6.5 8.4z",
    },
  ],
  form: [{ d: "M4 15h12L10 4z" }],
};

type HeroKey = keyof typeof HERO_GLYPHS;

/** The 12 px glyph of a hero in the label colour. */
const heroGlyph = <M>(h: Html.H<M>, key: HeroKey) =>
  h.svg
    .attrs({
      viewBox: "0 0 20 20",
      width: "12",
      height: "12",
      fill: "none",
      stroke: palette.label,
      "stroke-width": "1.7",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      Arr.map(HERO_GLYPHS[key], (stroke) =>
        h.path.key(stroke.d).attrs({ d: stroke.d, opacity: stroke.opacity }),
      ),
    );

/** A sparkline of a hero with a dot on the newest value. */
const sparkline = <M>(h: Html.H<M>, points: ReadonlyArray<SparkPoint>, color: string) => {
  const last = Arr.last(points);
  return h.svg
    .attrs({
      viewBox: `0 0 ${SPARK.width} ${SPARK.height}`,
      width: String(SPARK.width),
      height: String(SPARK.height),
      "aria-hidden": "true",
    })
    .children(
      points.length > 1
        ? h.polyline.attrs({
            points: Arr.join(
              Arr.map(points, (point) => `${point.x},${point.y}`),
              " ",
            ),
            fill: "none",
            stroke: color,
            "stroke-width": "1.4",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
        : null,
      Option.match(last, {
        onNone: () => null,
        onSome: (point) =>
          h.circle.attrs({
            cx: String(point.x),
            cy: String(point.y),
            r: "2.6",
            fill: color,
            stroke: palette.surface,
          }),
      }),
    );
};

/** The colour of the detail line of a hero: olive, deep heather, or the label colour. */
type Tone = "up" | "load" | "neutral";

/** One hero of the hero card. */
interface Hero {
  readonly key: HeroKey;
  readonly label: string;
  readonly value: string;
  readonly unit: string | null;
  /** The power source beside the value. */
  readonly source: string | null;
  readonly detail: { readonly text: string; readonly tone: Tone } | null;
  /** The runs with a critical power that the server could not read. */
  readonly unreadableIds?: ReadonlyArray<string> | undefined;
  readonly spark: ReadonlyArray<SparkPoint>;
  readonly color: string;
}

/** One cell of the hero card: the glyph and name, the value, the detail, and the sparkline. */
const heroCell = <M>(h: Html.H<M>, hero: Hero) =>
  h.div
    .key(hero.key)
    .class("rr-fit-hero")
    .attrs({ role: "group", "aria-label": hero.label })
    .children(
      h.div
        .class("rr-fit-hero-main")
        .children(
          h.div
            .class("rr-fit-hero-label")
            .children(heroGlyph(h, hero.key), h.span.class("rr-micro").children(hero.label)),
          h.div
            .class("rr-fit-hero-number")
            .children(
              h.span.class("rr-fit-hero-value").children(hero.value),
              hero.unit === null ? null : h.span.class("rr-fit-hero-unit").children(hero.unit),
              hero.source === null
                ? null
                : h.span.class("rr-fit-hero-source").children(hero.source),
            ),
          hero.detail === null
            ? null
            : h.span
                .class("rr-fit-hero-detail")
                .attr("data-tone", hero.detail.tone)
                .children(hero.detail.text),
          unreadableNotice(h, "criticalPower", hero.unreadableIds),
        ),
      hero.spark.length === 0
        ? null
        : h.div.class("rr-fit-hero-spark").children(sparkline(h, hero.spark, hero.color)),
    );

/** The detail of a daily hero: the change in seven days, toned by its direction. */
const dailyDetail = (
  change: number | null,
  rise: Tone,
): { readonly text: string; readonly tone: Tone } | null =>
  change === null
    ? null
    : { text: `${changeText(change)} in 7 days`, tone: Math.round(change) > 0 ? rise : "neutral" };

/** The detail of the CP hero, olive when the fitted CP rose. */
const cpHeroDetail = (
  source: "manual" | "fitted",
  newest: CpRow | null,
): { readonly text: string; readonly tone: Tone } | null => {
  const detail = cpDetailText(source, newest);
  return detail === null ? null : { text: detail.text, tone: detail.rising ? "up" : "neutral" };
};

/** The newest value of a daily series, or `null`. */
const latestOf = (
  series: ReadonlyArray<FitnessDailyPoint>,
  pick: (point: FitnessDailyPoint) => number,
): number | null =>
  Option.match(Arr.last(series), { onNone: () => null, onSome: (point) => finite(pick(point)) });

/**
 * The hero card: critical power, fitness, fatigue and form, each with a
 * sparkline of the window. `series` ends today, and `days` is its window.
 */
const heroCard = <M>(
  h: Html.H<M>,
  value: FitnessReportDocument,
  series: ReadonlyArray<FitnessDailyPoint>,
  days: ReadonlyArray<FitnessDailyPoint>,
  active: { readonly watts: number; readonly source: "manual" | "fitted" } | null,
  newest: CpRow | null,
  manualSource: PowerSource | undefined,
) => {
  const cpSource = active?.source === "manual" ? manualSource : value.powerSource;
  const daily = (pick: (point: FitnessDailyPoint) => number): ReadonlyArray<SparkPoint> =>
    sparkPoints(Arr.filter(Arr.map(days, pick), (item) => Number.isFinite(item)));
  const heroes: ReadonlyArray<Hero> = [
    {
      key: "cp",
      label: "Critical power",
      value: active === null ? "-" : numberText(active.watts),
      unit: active === null ? null : "W",
      source: active === null || cpSource === undefined ? null : POWER_SOURCE_NAMES[cpSource],
      detail: active === null ? null : cpHeroDetail(active.source, newest),
      unreadableIds: value.unreadableCpIds,
      spark: cpSparkPoints(cpByDay(days, value.cpHistory)),
      color: palette.ink,
    },
    {
      key: "fitness",
      label: "Fitness",
      value: wholeText(latestOf(series, (point) => point.fitness)),
      unit: null,
      source: null,
      detail: dailyDetail(
        sevenDayChange(series, (point) => point.fitness),
        "up",
      ),
      spark: daily((point) => point.fitness),
      color: palette.deepOlive,
    },
    {
      key: "fatigue",
      label: "Fatigue",
      value: wholeText(latestOf(series, (point) => point.fatigue)),
      unit: null,
      source: null,
      detail: dailyDetail(
        sevenDayChange(series, (point) => point.fatigue),
        "load",
      ),
      spark: daily((point) => point.fatigue),
      color: palette.deepHeather,
    },
    {
      key: "form",
      label: "Form",
      value: wholeText(latestOf(series, (point) => point.form)),
      unit: null,
      source: null,
      detail: dailyDetail(
        sevenDayChange(series, (point) => point.form),
        "neutral",
      ),
      spark: daily((point) => point.form),
      color: palette.ochre,
    },
  ];
  return h.div
    .class("rr-card", "rr-fit-heroes")
    .children(Arr.map(heroes, (hero) => heroCell(h, hero)));
};

/** The range control of the page head: the window of the chart and the sparklines. */
const rangeControl = (h: Html.H<FitnessMessage>, range: ChartRange) =>
  h.div
    .class("rr-tabs")
    .attrs({ role: "group", "aria-label": "Chart period" })
    .children(
      Arr.map(CHART_RANGES, (entry) =>
        h.button
          .key(entry.key)
          .class("rr-tab")
          .attrs({ type: "button", "aria-pressed": ariaFlag(range === entry.key) })
          .on("click", FitnessMessage.ChoseRange({ range: entry.key }))
          .children(entry.name),
      ),
    );

/** One entry of the legend of the load chart. */
const legendItem = <M>(h: Html.H<M>, key: string, label: string) =>
  h.span
    .key(key)
    .class("rr-fit-legend-item")
    .attr("data-series", key)
    .children(
      h.i.class("rr-fit-swatch").children(key === "form" ? [h.i.key("up"), h.i.key("down")] : null),
      label,
    );

/** The training load card: the title with the dates of the window, the legend, and the chart. */
const loadCard = <M>(
  h: Html.H<M>,
  days: ReadonlyArray<FitnessDailyPoint>,
  tests: ReadonlySet<string>,
  today: string | null,
) => {
  const first = Arr.head(days);
  const last = Arr.last(days);
  return h.section
    .class("rr-card", "rr-fit-load")
    .attr("aria-label", "Training load")
    .children(
      h.div
        .class("rr-fit-load-head")
        .children(
          h.div
            .class("rr-fit-load-title")
            .children(
              h.h2.class("rr-card-title").children("Training load"),
              Option.isSome(first) && Option.isSome(last)
                ? h.span
                    .class("rr-micro")
                    .children(
                      `${dayMonthText(first.value.date)} to ${dayMonthText(last.value.date)}`,
                    )
                : null,
            ),
          h.div
            .class("rr-fit-load-legend")
            .children(
              legendItem(h, "load", "Daily load"),
              legendItem(h, "fitness", "Fitness 42 d"),
              legendItem(h, "fatigue", "Fatigue 7 d"),
              legendItem(h, "form", "Form"),
            ),
        ),
      h.div
        .class("rr-chart-scroll")
        .attrs({
          tabindex: "0",
          role: "region",
          "aria-label": "Training load chart",
          "data-open": "newest",
        })
        .children(loadChart(h, days, tests, today)),
    );
};

/** The daily values of the chart period, newest first, as a table for assistive technology. */
const dailyTable = <M>(
  h: Html.H<M>,
  days: ReadonlyArray<FitnessDailyPoint>,
  runs: ReadonlyArray<RunSummary>,
) => {
  const estimatedDays = new Set(Arr.map(Arr.filter(runs, isEstimatedLoad), runDay));
  const recent = Arr.reverse(days);
  return recent.length === 0
    ? null
    : h.div.class("rr-visually-hidden").children(
        h.table.attr("aria-label", "Fitness, fatigue and form").children(
          h.thead(
            h.tr(
              Arr.map(["Date", "Load", "Fitness", "Fatigue", "Form"], (label) =>
                h.th.key(label).attr("scope", "col").children(label),
              ),
            ),
          ),
          h.tbody(
            Arr.map(recent, (point) =>
              h.tr.key(point.date).children(
                rowHead(h).children(point.date),
                h.td(
                  valueText(h, {
                    text: numberText(point.load, 1),
                    estimated: estimatedDays.has(point.date),
                  }),
                ),
                h.td(numberText(point.fitness, 1)),
                h.td(numberText(point.fatigue, 1)),
                h.td(numberText(point.form, 1)),
              ),
            ),
          ),
        ),
      );
};

/** The state of the page around the report: the scopes, the settings and the clock. */
interface FitnessState {
  readonly scope: RecordScope;
  readonly range: ChartRange;
  readonly records: RecordsDocument | null;
  readonly settings: UserSettings | null;
  readonly prediction: AsyncResult.AsyncResult<PredictionDocument, unknown>;
  readonly now: number | null;
}

/** The power duration of the newest CP and the CP before it, or `null` without a CP. */
const powerDuration = (rows: ReadonlyArray<CpRow>): PowerDuration | null => {
  const fitted = Arr.filter(rows, (row) => finite(row.provenance.entry.leveretCpWatts) !== null);
  const newest = fitted[0];

  if (newest === undefined) {
    return null;
  }
  const cpWatts = finite(newest.provenance.entry.leveretCpWatts) ?? 0;
  const previous = Option.getOrNull(Arr.findFirst(Arr.drop(fitted, 1), (row) => row.fit !== null));
  return {
    cpWatts,
    date: newest.provenance.entry.date,
    source: newest.provenance.source,
    fit: newest.fit,
    previous:
      previous === null || previous.fit === null
        ? null
        : { date: previous.provenance.entry.date, fit: previous.fit },
    efforts: Arr.flatMap(newest.provenance.efforts, (effort) =>
      effort.watts === null || effort.seconds > 900
        ? []
        : [{ seconds: effort.seconds, watts: effort.watts }],
    ),
  };
};

/** The side column with the power duration model, or `null` without a fitted CP. */
const powerDurationSide = (h: Html.H<FitnessMessage>, rows: ReadonlyArray<CpRow>) => {
  const pd = powerDuration(rows);
  return pd === null ? null : h.div.class("rr-fit-side").children(powerDurationCard(h, pd));
};

/** The predicted time of the goal distance, or of the half marathon without a goal race. */
const racePrediction = (
  h: Html.H<FitnessMessage>,
  prediction: AsyncResult.AsyncResult<PredictionDocument, unknown>,
  unit: DistanceUnit,
) => {
  const main = mainPrediction(shownValue(prediction));
  const gap = main === null ? predictionGap(prediction) : null;
  // The start card on this page is where the link of the gap goes.
  return gap === "no-cp"
    ? h.p.class("rr-plan-gap", "rr-muted").children("No CP")
    : main === null
      ? gapView(h, gap)
      : compareTable(h, {
          label: "Prediction",
          columns: ["Prediction", "Low", "Predicted", "High"],
          strong: [1],
          rows: [
            {
              key: "prediction",
              name: raceName(main.distanceM, unit),
              cells: [
                clockText(main.lowSeconds),
                clockText(main.seconds),
                clockText(main.highSeconds),
              ],
            },
          ],
        });
};

/** The day of the clock and the daily values that run to it. */
const seriesToday = (value: FitnessReportDocument, state: FitnessState) => {
  const today = todayOf(state);
  return { today, series: today === null ? value.series : seriesThrough(value.series, today) };
};

/** The training load of the shown days, or `null` without days. */
const loadPart = (
  h: Html.H<FitnessMessage>,
  days: ReturnType<typeof windowDays>,
  runs: ReadonlyArray<RunSummary>,
  today: string | null,
) => (days.length === 0 ? null : loadCard(h, days, testDays(runs), today));

const report = (
  h: Html.H<FitnessMessage>,
  value: FitnessReportDocument,
  runs: ReadonlyArray<RunSummary>,
  state: FitnessState,
  start: View.Content<FitnessMessage, AtomRegistry.AtomRegistry | HttpClient.HttpClient>,
) => {
  const cp = finite(value.latestCpWatts);
  const powerRuns = onActiveScale(runs, value.powerSource);
  const rows = reportCpRows(value.cpHistory, powerRuns, cp);
  const newestRow = newestFitted(rows);
  const newestRun = Arr.reduce(runs, 0, (latest, run) => Math.max(latest, run.startedAt));
  const checks = effortEligibility(powerRuns, newestRun);
  const efforts = newestEfforts(powerRuns, newestRow);
  const { today, series } = seriesToday(value, state);
  const days = windowDays(series, state.range);
  const active = effectiveCp(state.settings, cp);
  return h.div
    .class("rr-fit-body")
    .children(
      heroCard(h, value, series, days, active, newestRow, state.settings?.manualCpSource),
      unreadableNotice(h, "run", value.unreadableIds),
      cp === null ? start : null,
      loadPart(h, days, runs, today),
      dailyTable(h, days, runs),
      h.div
        .class("rr-fit-row")
        .children(
          cpHistoryCard(
            h,
            rows,
            { efforts, checks, hasRuns: runs.length > 0 },
            h.div.children(
              unreadableNotice(h, "setting", shownValue(state.prediction)?.unreadableCpDates),
              racePrediction(h, state.prediction, state.settings?.distanceUnit ?? "km"),
            ),
          ),
          cp === null ? null : powerDurationSide(h, rows),
        ),
      state.records === null ? null : recordsStrip(h, state.records, state.scope, state.now),
    );
};

/** The ISO day of the clock in the zone of the settings, or `null` before the browser read it. */
const todayOf = ({ now, settings }: Pick<FitnessState, "now" | "settings">): string | null =>
  now === null ? null : dayIn(now, timeZoneOf(settings));

/**
 * The Fitness page as in the Paper design: the critical power, fitness,
 * fatigue and form with their sparklines, the training load chart, the CP
 * history with the efforts behind the newest CP, the power duration model,
 * and the Best Efforts at standard distances.
 */
export const FitnessPage = Html.component({
  name: "FitnessPage",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    scope: RecordScope,
    range: ChartRange,
    now: Schema.NullOr(Schema.Finite),
  }),
  message: FitnessMessage,
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    records: { query: GetRecords, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
    prediction: { query: GetPrediction, args: userQueryArgs },
  },
})
  .make({
    init: ($) =>
      $.set({
        scope: "allTime",
        range: "6w",
        now: null,
      }).run(ReadClock.make({})),
    update: {
      ChoseScope: ($, { scope }) => $.evolve({ scope }),
      ChoseRange: ($, { range }) => $.evolve({ range }),
      ReadClock: ($, { now }) => $.evolve({ now }),
    },
    subscriptions: ({ props }) =>
      props.shown ? [clockSubscription((now) => FitnessMessage.ReadClock({ now }))] : [],
    head: () => [Head.title("Fitness")],
    view: (h, model) =>
      h.section.class("rr-page", "rr-fit").children(
        h.div
          .class("rr-page-head")
          .children(pageHeading(h, "Fitness and critical power"), rangeControl(h, model.range)),
        oldBanner(h, [
          h.queries.fitness,
          h.queries.runs,
          h.queries.records,
          h.queries.settings,
          h.queries.prediction,
        ]),
        AsyncResult.match(keptResult(h.queries.fitness), {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            report(
              h,
              value,
              shownRuns(h.queries.runs) ?? [],
              {
                ...model,
                records: shownValue(h.queries.records),
                settings: shownSettings(h.queries.settings),
                prediction: h.queries.prediction,
              },
              StartCpCard(h, {
                key: `start-${h.props.userId}`,
                props: {
                  userId: h.props.userId,
                  today: scheduleToday(model.now, h.queries.settings),
                  shown: h.props.shown,
                },
              }),
            ),
        }),
      ),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetFitness.layer,
        ListRuns.layer,
        GetRecords.layer,
        GetSettings.layer,
        GetPrediction.layer,
      ),
    ),
  );

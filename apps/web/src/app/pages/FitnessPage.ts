import type { DistanceRecords, RecordsDocument } from "@leveret/contract/Records";
import type { FitnessDailyPoint, FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { SettingsDocument, type UserSettings } from "@leveret/contract/Settings";
import { palette } from "@leveret/tokens/tokens";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockSubscription } from "../clock.ts";
import { type CpChange, cpChange, effectiveCp } from "../criticalPower.ts";
import { clockText, finite, numberText } from "../format.ts";
import {
  GetFitness,
  GetRecords,
  GetSettings,
  LeveretClient,
  ListRuns,
  SettingsTag,
  userQueryArgs,
  writeFailureText,
} from "../leveret.ts";
import { predictRace } from "../plan.ts";
import { AppRoute } from "../routes.ts";
import { cpProvenance, effortEligibility, isoDate } from "../runStats.ts";
import { SavedZones } from "../savedZones.ts";
import { ariaFlag, loading, pageHeading, readFailure } from "../view.ts";
import {
  cpHistoryCard,
  type PowerDuration,
  powerDurationCard,
  unfittedCard,
} from "./fitness/cpCards.ts";
import {
  CHART_RANGES,
  ChartRange,
  type CpEffort,
  type CpFit,
  type CpRow,
  changeText,
  cpDetailText,
  cpPoints,
  newestFitted,
  cpByDay,
  cpEfforts,
  cpRows,
  cpSparkPoints,
  dayMonthText,
  isoDayMs,
  predictionText,
  type SparkPoint,
  sevenDayChange,
  SPARK,
  sparkPoints,
  testDays,
  weekdayText,
  wholeText,
  windowDays,
  withCurrentFit,
  type ZoneShift,
  zoneShift,
} from "./fitness/data.ts";
import { loadChart } from "./fitness/loadChart.ts";

/** The record list that the Best Efforts strip shows. */
const RecordScope = Schema.Literals(["allTime", "currentYear"]);

type RecordScope = typeof RecordScope.Type;

const FitnessMessage = UiSchema.TaggedEnum({
  ChoseScope: { scope: RecordScope },
  ChoseRange: { range: ChartRange },
  AcceptedCp: { watts: Schema.Finite },
  KeptCp: { watts: Schema.Finite },
  SavedCp: { document: SettingsDocument },
  FailedCp: { reason: Schema.String },
  ReadClock: { now: Schema.Finite },
});

type FitnessMessage = typeof FitnessMessage.Type;

/** Reads the clock of the browser, to name today in the chart and a new record. */
const ReadClock = Command.make("leveret/FitnessReadClock", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => FitnessMessage.ReadClock({ now }))),
);

/** Sets the manual CP to the fitted CP with `PATCH /settings` and writes the answer into the cache. */
class AcceptFittedCp extends Command.Service<AcceptFittedCp>()("leveret/AcceptFittedCp", {
  args: { userId: Schema.String, watts: Schema.Finite },
  success: FitnessMessage,
  invalidates: () => [SettingsTag],
  writes: (message, { userId }) =>
    message._tag === "SavedCp" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ watts }) =>
        client.settings.update({ payload: { manualCpWatts: watts } }).pipe(
          Effect.match({
            onSuccess: (document) => FitnessMessage.SavedCp({ document }),
            onFailure: (error) => FitnessMessage.FailedCp({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The long name and the short label of each standard distance of the records. */
const DISTANCES: Readonly<Record<number, { readonly name: string; readonly label: string }>> = {
  400: { name: "400 m", label: "400 m" },
  1000: { name: "1 km", label: "1K" },
  5000: { name: "5 km", label: "5K" },
  10000: { name: "10 km", label: "10K" },
  15000: { name: "15 km", label: "15K" },
  21097: { name: "Half marathon", label: "Half" },
  42195: { name: "Marathon", label: "Marathon" },
};

/** The long name and the short label of a standard distance. */
const distanceNames = (distanceM: number): { readonly name: string; readonly label: string } =>
  DISTANCES[distanceM] ?? {
    name: distanceM < 1000 ? `${distanceM} m` : `${numberText(distanceM / 1000, 1)} km`,
    label: distanceM < 1000 ? `${distanceM} m` : `${numberText(distanceM / 1000, 1)}K`,
  };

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
  const names = distanceNames(distance.distanceM);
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
            .class("rr-fit-best-meta")
            .attr("data-new", fresh ? "true" : undefined)
            .attr("href", AppRoute.RunReview.href({ params: { runId: record.runId } }))
            .children(fresh ? `New · ${dayMonthText(record.date)}` : weekdayText(record.date)),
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
  readonly detail: { readonly text: string; readonly tone: Tone } | null;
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
            ),
          hero.detail === null
            ? null
            : h.span
                .class("rr-fit-hero-detail")
                .attr("data-tone", hero.detail.tone)
                .children(hero.detail.text),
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

/** The hero card: critical power, fitness, fatigue and form, each with a sparkline of the window. */
const heroCard = <M>(
  h: Html.H<M>,
  value: FitnessReportDocument,
  days: ReadonlyArray<FitnessDailyPoint>,
  active: { readonly watts: number; readonly source: "manual" | "fitted" } | null,
  newest: CpRow | null,
) => {
  const daily = (pick: (point: FitnessDailyPoint) => number): ReadonlyArray<SparkPoint> =>
    sparkPoints(Arr.filter(Arr.map(days, pick), (item) => Number.isFinite(item)));
  const heroes: ReadonlyArray<Hero> = [
    {
      key: "cp",
      label: "Critical power",
      value: active === null ? "-" : numberText(active.watts),
      unit: active === null ? null : "W",
      detail: active === null ? null : cpHeroDetail(active.source, newest),
      spark: cpSparkPoints(cpByDay(days, value.cpHistory)),
      color: palette.ink,
    },
    {
      key: "fitness",
      label: "Fitness",
      value: wholeText(latestOf(value.series, (point) => point.fitness)),
      unit: null,
      detail: dailyDetail(
        sevenDayChange(value.series, (point) => point.fitness),
        "up",
      ),
      spark: daily((point) => point.fitness),
      color: palette.deepOlive,
    },
    {
      key: "fatigue",
      label: "Fatigue",
      value: wholeText(latestOf(value.series, (point) => point.fatigue)),
      unit: null,
      detail: dailyDetail(
        sevenDayChange(value.series, (point) => point.fatigue),
        "load",
      ),
      spark: daily((point) => point.fatigue),
      color: palette.deepHeather,
    },
    {
      key: "form",
      label: "Form",
      value: wholeText(latestOf(value.series, (point) => point.form)),
      unit: null,
      detail: dailyDetail(
        sevenDayChange(value.series, (point) => point.form),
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
        .attrs({ tabindex: "0", role: "region", "aria-label": "Training load chart" })
        .children(h.div.class("rr-fit-chart-frame").children(loadChart(h, days, tests, today))),
    );
};

/** The daily values of the chart period, newest first, as a table for assistive technology. */
const dailyTable = <M>(h: Html.H<M>, days: ReadonlyArray<FitnessDailyPoint>) => {
  const recent = Arr.reverse(days);
  return recent.length === 0
    ? null
    : h.div
        .class("rr-visually-hidden")
        .children(
          h.table
            .attr("aria-label", "Fitness, fatigue and form")
            .children(
              h.thead(
                h.tr(
                  Arr.map(["Date", "Load", "Fitness", "Fatigue", "Form"], (label) =>
                    h.th.key(label).attr("scope", "col").children(label),
                  ),
                ),
              ),
              h.tbody(
                Arr.map(recent, (point) =>
                  h.tr
                    .key(point.date)
                    .children(
                      h.td(point.date),
                      h.td(numberText(point.load, 1)),
                      h.td(numberText(point.fitness, 1)),
                      h.td(numberText(point.fatigue, 1)),
                      h.td(numberText(point.form, 1)),
                    ),
                ),
              ),
            ),
        );
};

/** The zone shift preview of the CP update: the threshold zone at the current and the new CP. */
const zoneShiftBlock = (h: Html.H<FitnessMessage>, shift: ZoneShift) =>
  h.div
    .class("rr-fit-zone-shift")
    .attrs({ role: "group", "aria-label": "Zone shift preview" })
    .children(
      h.span.class("rr-fit-consent-label").children("Zone shift preview"),
      h.div
        .class("rr-fit-zone-row")
        .children(
          h.span.class("rr-fit-zone-id").children(shift.id),
          h.span.class("rr-fit-zone-from").children(`${shift.from.min}\u2013${shift.from.max} W`),
          h.span.class("rr-fit-zone-arrow").attr("aria-hidden", "true").children("\u2192"),
          h.span.class("rr-visually-hidden").children(" to "),
          h.span.class("rr-fit-zone-to").children(`${shift.to.min}\u2013${shift.to.max} W`),
        ),
      h.span.class("rr-fit-zone-note").children("Applies to future workouts only"),
    );

/**
 * The CP update card of a new fitted CP, as in the Paper design: the new
 * value and its change, the current CP, W′, the efforts behind the fit, and
 * two equal choices: keep the current CP for this visit, or accept the new
 * one as the manual CP.
 */
const cpConsentCard = (
  h: Html.H<FitnessMessage>,
  change: CpChange,
  fit: CpFit | null,
  efforts: ReadonlyArray<CpEffort>,
  shift: ZoneShift | null,
  saving: boolean,
) => {
  const used = Arr.filter(efforts, (effort) => effort.role !== "dropped");
  return h.section
    .class("rr-card", "rr-fit-consent")
    .attr("aria-label", "CP update")
    .children(
      h.h2.class("rr-fit-consent-title").children("CP update"),
      h.div.class("rr-fit-consent-values").children(
        h.div.class("rr-fit-consent-new").children(
          h.span.class("rr-fit-consent-label").children("New CP candidate"),
          h.div.class("rr-fit-consent-number").children(
            h.span
              .class("rr-fit-consent-value")
              .children(String(change.fittedWatts), h.span.children(" W")),
            h.span
              .class("rr-fit-consent-delta")
              .attr("data-tone", change.deltaWatts > 0 ? "up" : "down")
              .children(`${changeText(change.deltaWatts)} W`),
          ),
        ),
        h.div
          .class("rr-fit-consent-side")
          .children(
            h.span.class("rr-fit-consent-label").children("Current"),
            h.span.class("rr-fit-consent-current").children(`${change.currentWatts} W`),
          ),
        fit === null
          ? null
          : h.div
              .class("rr-fit-consent-side")
              .children(
                h.span.class("rr-fit-consent-label").children("W\u2032"),
                h.span.class("rr-fit-consent-wprime").children(`${numberText(fit.wPrimeKj, 1)} kJ`),
              ),
      ),
      h.div.class("rr-fit-consent-efforts").children(
        h.span
          .class("rr-fit-consent-label")
          .children(
            fit === null
              ? "Fitness report · 90 days"
              : `Contributing efforts · ${fit.effortCount} in 90 days · fit error ${numberText(fit.standardErrorPct, 1)}%`,
          ),
        fit === null
          ? null
          : Arr.map(used, (effort) =>
              h.div
                .key(`${effort.durationSeconds}-${effort.date}`)
                .class("rr-fit-consent-effort")
                .attr("data-test", effort.test ? "true" : undefined)
                .children(
                  h.span.class("rr-fit-consent-kind").children(effort.test ? "Test" : "Run"),
                  h.span
                    .class("rr-fit-consent-effort-text")
                    .children(
                      `${Math.round(effort.durationSeconds / 60)} min · ${Math.round(effort.watts)} W · ${dayMonthText(effort.date)}`,
                    ),
                  h.span
                    .class("rr-fit-consent-role")
                    .children(effort.role === "new" ? "New" : "In fit"),
                ),
            ),
      ),
      shift === null ? null : zoneShiftBlock(h, shift),
      h.div.class("rr-fit-consent-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .disabled(saving)
          .on("click", FitnessMessage.KeptCp({ watts: change.fittedWatts }))
          .children(`Keep ${change.currentWatts} W`),
        h.button
          .attr("type", "button")
          .class("rr-button")
          .disabled(saving)
          .on("click", FitnessMessage.AcceptedCp({ watts: change.fittedWatts }))
          .children(saving ? "Saving" : `Accept ${change.fittedWatts} W`),
      ),
    );
};

/** The state of the page around the report: the scopes, the CP consent and the clock. */
interface FitnessState {
  readonly scope: RecordScope;
  readonly range: ChartRange;
  readonly records: RecordsDocument | null;
  readonly settings: UserSettings | null;
  /** The zone boundaries of the session, in percent of CP. */
  readonly zones: ReadonlyArray<number>;
  readonly kept: number | null;
  readonly saving: boolean;
  readonly accepted: number | null;
  readonly failure: string | null;
  readonly now: number | null;
}

/** The status after an accept or keep, and the failure of the accept. */
const cpStatus = (h: Html.H<FitnessMessage>, state: FitnessState, change: CpChange | null) => {
  const dismissed = change !== null && change.fittedWatts === state.kept;
  return [
    dismissed
      ? h.p
          .key("kept")
          .attr("role", "status")
          .class("rr-status")
          .children(`Keeping ${change.currentWatts} W for this visit.`)
      : null,
    state.accepted === null
      ? null
      : h.p
          .key("accepted")
          .attr("role", "status")
          .class("rr-status")
          .children(`Manual CP set to ${state.accepted} W.`),
    state.failure === null
      ? null
      : h.p.key("failure").attr("role", "alert").class("rr-alert").children(state.failure),
  ];
};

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

/** The CP update card when the fitted CP differs from the manual CP and the runner did not keep it. */
const consentFor = (
  h: Html.H<FitnessMessage>,
  state: FitnessState,
  change: CpChange | null,
  newest: CpRow | null,
  efforts: ReadonlyArray<CpEffort>,
) =>
  change === null || change.fittedWatts === state.kept
    ? null
    : cpConsentCard(
        h,
        change,
        newest?.fit ?? null,
        efforts,
        zoneShift(state.zones, change.currentWatts, change.fittedWatts),
        state.saving,
      );

/**
 * The efforts behind the newest CP. None without runs, and none when the
 * loaded runs do not give the CP: those efforts would explain another CP.
 */
const newestEfforts = (
  runs: ReadonlyArray<RunSummary>,
  newest: CpRow | null,
): ReadonlyArray<CpEffort> =>
  newest === null || newest.fit === null || runs.length === 0
    ? []
    : cpEfforts(runs, newest.provenance.entry.date, newest.previousDate);

/** The sentence that names the CP of the race predictions under the newest CP, or `null`. */
const predictionFor = (
  newest: CpRow | null,
  active: { readonly watts: number; readonly source: "manual" | "fitted" } | null,
  runs: ReadonlyArray<RunSummary>,
): string | null => {
  const cp = newest === null ? null : finite(newest.provenance.entry.leveretCpWatts);
  return cp === null
    ? null
    : predictionText(cp, active, predictRace("half", active?.watts ?? null, runs) !== null);
};

const report = (
  h: Html.H<FitnessMessage>,
  value: FitnessReportDocument,
  runs: ReadonlyArray<RunSummary>,
  state: FitnessState,
) => {
  const cp = finite(value.latestCpWatts);
  const rows = withCurrentFit(
    cpRows(cpPoints(cpProvenance(value.cpHistory, runs)), runs),
    runs,
    cp,
  );
  const newestRow = newestFitted(rows);
  const newestRun = Arr.reduce(runs, 0, (latest, run) => Math.max(latest, run.startedAt));
  const checks = effortEligibility(runs, newestRun);
  const efforts = newestEfforts(runs, newestRow);
  const days = windowDays(value.series, state.range);
  const change = cpChange(state.settings, cp);
  const pd = cp === null ? null : powerDuration(rows);
  const active = effectiveCp(state.settings, cp);
  return h.div.class("rr-fit-body").children(
    cpStatus(h, state, change),
    heroCard(h, value, days, active, newestRow),
    days.length === 0 ? null : loadCard(h, days, testDays(runs), todayOf(state.now)),
    dailyTable(h, days),
    consentFor(h, state, change, newestRow, efforts),
    h.div.class("rr-fit-row").children(
      cpHistoryCard(h, rows, {
        efforts,
        checks,
        hasRuns: runs.length > 0,
        prediction: predictionFor(newestRow, active, runs),
      }),
      h.div
        .class("rr-fit-side")
        .children(pd === null ? unfittedCard(h, checks) : powerDurationCard(h, pd)),
    ),
    state.records === null ? null : recordsStrip(h, state.records, state.scope, state.now),
  );
};

/** The ISO day of the clock, or `null` before the browser read it. */
const todayOf = (now: number | null): string | null => (now === null ? null : isoDate(now));

/**
 * The Fitness page as in the Paper design: the critical power, fitness,
 * fatigue and form with their sparklines, the training load chart, the CP
 * history with the efforts behind the newest CP, the power duration model,
 * the CP update of a new fitted CP, and the Best Efforts at standard
 * distances.
 */
export const FitnessPage = Html.component({
  name: "FitnessPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    scope: RecordScope,
    range: ChartRange,
    kept: Schema.NullOr(Schema.Finite),
    saving: Schema.Boolean,
    accepted: Schema.NullOr(Schema.Finite),
    failure: Schema.NullOr(Schema.String),
    now: Schema.NullOr(Schema.Finite),
  }),
  message: FitnessMessage,
  reads: { zones: { owner: SavedZones, select: (_model, props) => props.userId } },
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    records: { query: GetRecords, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: ($) =>
      $.set({
        scope: "allTime",
        range: "6w",
        kept: null,
        saving: false,
        accepted: null,
        failure: null,
        now: null,
      }).run(ReadClock.make({})),
    update: {
      ChoseScope: ($, { scope }) => $.evolve({ scope }),
      ChoseRange: ($, { range }) => $.evolve({ range }),
      AcceptedCp: ($, { watts }) =>
        $.model.saving
          ? $.evolve({})
          : $.evolve({ saving: true, accepted: null, failure: null }).run(
              AcceptFittedCp.make({ userId: $.props.userId, watts }),
            ),
      KeptCp: ($, { watts }) => $.evolve({ kept: watts, accepted: null, failure: null }),
      SavedCp: ($, { document }) =>
        $.evolve({ saving: false, accepted: document.settings.manualCpWatts }),
      FailedCp: ($, { reason }) => $.evolve({ saving: false, failure: reason }),
      ReadClock: ($, { now }) => $.evolve({ now }),
    },
    subscriptions: () => [clockSubscription((now) => FitnessMessage.ReadClock({ now }))],
    head: () => [Head.title("Fitness")],
    view: (h, model) =>
      h.section.class("rr-page", "rr-fit").children(
        h.div
          .class("rr-page-head")
          .children(pageHeading(h, "Fitness and critical power"), rangeControl(h, model.range)),
        AsyncResult.match(h.queries.fitness, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) =>
            report(
              h,
              value,
              AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value.runs : [],
              {
                ...model,
                records: AsyncResult.isSuccess(h.queries.records) ? h.queries.records.value : null,
                settings: AsyncResult.isSuccess(h.queries.settings)
                  ? h.queries.settings.value.settings
                  : null,
                zones: h.reads.zones,
              },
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
        AcceptFittedCp.layer,
      ),
    ),
  );

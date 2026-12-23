/**
 * The CP update card of the Plan page, as in the Paper design: a new fitted
 * CP that differs from the manual CP, with its change, the current CP, W′,
 * the efforts behind the fit, the zone shift preview, and two choices. The
 * runner keeps the current CP for this visit, or accepts the new CP as the
 * manual CP with `PATCH /settings`.
 */
import { PowerSource } from "@leveret/contract/Recording";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { SettingsDocument, type UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { type CpChange, cpChange } from "../../criticalPower.ts";
import { compareTable } from "../../compareTable.ts";
import { finite, numberText } from "../../format.ts";
import {
  GetFitness,
  GetSettings,
  isOld,
  LeveretClient,
  ListRuns,
  SettingsTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { onActiveScale } from "../../runStats.ts";
import { saveSettings, SettingsChange } from "../../settingsWrite.ts";
import { NO_ANSWER, writerOf } from "../../write.ts";
import {
  changeText,
  type CpEffort,
  type CpFit,
  dayMonthText,
  newestEfforts,
  newestFitted,
  reportCpRows,
  type ZoneShift,
  zoneShift,
} from "../fitness/data.ts";

const CpUpdateMessage = UiSchema.TaggedEnum({
  AcceptedCp: { watts: Schema.Finite, source: Schema.optionalKey(PowerSource) },
  KeptCp: { watts: Schema.Finite },
  SavedCp: { document: SettingsDocument },
  FailedCp: { reason: Schema.String },
});

type CpUpdateMessage = typeof CpUpdateMessage.Type;

/** Sets the manual CP to the fitted CP with `PATCH /settings` and writes the answer into the cache. */
class AcceptFittedCp extends Command.Service<AcceptFittedCp>()("leveret/AcceptFittedCp", {
  args: { writer: Writer, change: SettingsChange },
  success: CpUpdateMessage,
  invalidates: () => [SettingsTag],
  writes: (message, { writer: { userId } }) =>
    message._tag === "SavedCp" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, change }) =>
        saveSettings(writer, client, change, {
          stored: (document) => CpUpdateMessage.SavedCp({ document }),
          refused: (reason) => CpUpdateMessage.FailedCp({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The zone shift preview: the threshold zone at the current and at the new CP. */
const zoneShiftBlock = <M>(h: Html.H<M>, shift: ZoneShift) =>
  h.div
    .class("rr-cp-update-zones")
    .attrs({ role: "group", "aria-label": "Zone shift preview" })
    .children(
      h.span.class("rr-cp-update-label").children("Zone shift preview"),
      compareTable(h, {
        label: "Zone shift",
        columns: ["Range W", "Now from", "Now to", "New from", "New to"],
        strong: [2, 3],
        rows: [
          {
            key: shift.id,
            name: shift.id,
            cells: Arr.map([shift.from.min, shift.from.max, shift.to.min, shift.to.max], String),
          },
        ],
      }),
      h.span.class("rr-cp-zone-note").children("Applies to future workouts only"),
    );

/** One effort behind the fit: its source and duration, its power, its day and its role. */
const effortRow = (effort: CpEffort) => ({
  key: `${effort.durationSeconds}-${effort.date}`,
  name: `${Math.round(effort.durationSeconds / 60)} min${effort.test ? " test" : " run"}`,
  cells: [
    numberText(effort.watts),
    dayMonthText(effort.date),
    effort.role === "new" ? "New" : "In fit",
  ],
  tone: effort.role,
});

/** The values of a CP update: the change, the fit and its efforts, and the zone shift. */
interface CpUpdate {
  readonly change: CpChange;
  /** The power source of the fitted CP. An older server does not send it. */
  readonly source: PowerSource | undefined;
  readonly fit: CpFit | null;
  readonly efforts: ReadonlyArray<CpEffort>;
  readonly shift: ZoneShift | null;
}

/** What the card shows beyond the CP update: the state of an accept, and if a value is old. */
interface CardContext extends CpUpdate {
  readonly saving: boolean;
  readonly failure: string | null;
  readonly old: boolean;
}

/**
 * The CP update of a fitness report from the runs on its power scale, or
 * `null` when the fitted CP gives no change.
 */
const updateOf = (
  report: FitnessReportDocument | null,
  runs: ReadonlyArray<RunSummary>,
  settings: UserSettings | null,
): CpUpdate | null => {
  const cp = report === null ? null : finite(report.latestCpWatts);
  const change = cpChange(settings, report);
  if (report === null || settings === null || change === null) {
    return null;
  }
  const powerRuns = onActiveScale(runs, report.powerSource);
  const newest = newestFitted(reportCpRows(report.cpHistory, powerRuns, cp));
  return {
    change,
    source: report.powerSource,
    fit: newest?.fit ?? null,
    efforts: newestEfforts(powerRuns, newest),
    shift: zoneShift(settings.zoneBoundariesPct, change.currentWatts, change.fittedWatts),
  };
};

/** One value of the card: the micro label and the value. */
const sideValue = <M>(h: Html.H<M>, label: string, value: string, tone?: "up" | "down") =>
  h.div
    .key(label)
    .class("rr-cp-update-side")
    .children(
      h.dt.class("rr-cp-update-label").children(label),
      h.dd.class("rr-cp-update-current").attr("data-tone", tone).children(value),
    );

/** The current CP, the new CP, the change and W′ of the card, on one baseline. */
const candidate = <M>(h: Html.H<M>, change: CpChange, fit: CpFit | null) =>
  h.dl.class("rr-cp-update-values").children(
    sideValue(h, "Now", `${change.currentWatts} W`),
    h.div
      .key("New")
      .class("rr-cp-update-new")
      .children(
        h.dt.class("rr-cp-update-label").children("New"),
        h.dd
          .class("rr-cp-update-value")
          .children(String(change.fittedWatts), h.span.children(" W")),
      ),
    sideValue(
      h,
      "Change",
      `${changeText(change.deltaWatts)} W`,
      change.deltaWatts > 0 ? "up" : "down",
    ),
    fit === null ? null : sideValue(h, "W\u2032", `${numberText(fit.wPrimeKj, 1)} kJ`),
  );

/** The card of one CP change. */
const card = (h: Html.H<CpUpdateMessage>, context: CardContext) => {
  const change = context.change;
  const used = Arr.filter(context.efforts, (effort) => effort.role !== "dropped");
  return h.section
    .class("rr-card", "rr-cp-update")
    .attr("aria-label", "CP update")
    .children(
      h.div
        .class("rr-cp-update-head")
        .children(h.h2.class("rr-cp-update-title").children("CP update")),
      candidate(h, change, context.fit),
      h.div.class("rr-cp-update-efforts").children(
        h.span
          .class("rr-cp-update-label")
          .children(
            context.fit === null
              ? "Fitness report, 90 days"
              : `Contributing efforts: ${context.fit.effortCount} in 90 days, fit error ${numberText(context.fit.standardErrorPct, 1)}%`,
          ),
        context.fit === null
          ? null
          : compareTable(h, {
              label: "Contributing efforts",
              columns: ["Effort", "Power W", "Date", "Status"],
              strong: [0],
              text: [1, 2],
              rows: Arr.map(used, effortRow),
            }),
      ),
      context.shift === null ? null : zoneShiftBlock(h, context.shift),
      context.failure === null
        ? null
        : h.p.attr("role", "alert").class("rr-alert").children(context.failure),
      h.div.class("rr-cp-update-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .disabled(context.saving)
          .on("click", CpUpdateMessage.KeptCp({ watts: change.fittedWatts }))
          .children(`Keep ${change.currentWatts} W`),
        h.button
          .attr("type", "button")
          .class("rr-button")
          .disabled(context.saving || context.old)
          .on(
            "click",
            CpUpdateMessage.AcceptedCp({
              watts: change.fittedWatts,
              ...(context.source === undefined ? {} : { source: context.source }),
            }),
          )
          .children(context.saving ? "Saving" : `Accept ${change.fittedWatts} W`),
      ),
    );
};

/** The status of a keep or an accept, after the card closes. */
const statusText = (
  change: CpChange | null,
  kept: number | null,
  accepted: number | null,
): string | null => {
  if (accepted !== null) {
    return `Manual CP set to ${accepted} W.`;
  }
  return change !== null && change.fittedWatts === kept
    ? `Keeping ${change.currentWatts} W for this visit.`
    : null;
};

/**
 * The CP update card of the Plan page. It shows nothing when the fitted CP
 * gives no change or the runner kept the current CP. A live region for
 * screen readers names the result of a keep or an accept. It has no status
 * role, so the save status of the plan stays the only status of the page.
 */
export const CpUpdateCard = Html.component({
  name: "CpUpdateCard",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    kept: Schema.NullOr(Schema.Finite),
    saving: Schema.Boolean,
    accepted: Schema.NullOr(Schema.Finite),
    failure: Schema.NullOr(Schema.String),
  }),
  message: CpUpdateMessage,
  // No command waits for the answer after Back or Forward.
  restore: (model) => (model.saving ? { ...model, saving: false, failure: NO_ANSWER } : model),
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ kept: null, saving: false, accepted: null, failure: null }),
    update: {
      AcceptedCp: ($, { watts, source }) => {
        const settings = shownSettings($.queries.settings);
        return $.model.saving || settings === null
          ? $.evolve({})
          : $.evolve({ saving: true, accepted: null, failure: null }).run(
              AcceptFittedCp.make({
                writer: writerOf($.props.userId),
                change: {
                  base: settings.changeSeq,
                  seen: {
                    manualCpWatts: settings.manualCpWatts,
                    ...(settings.manualCpSource === undefined
                      ? {}
                      : { manualCpSource: settings.manualCpSource }),
                  },
                  patch: {
                    manualCpWatts: watts,
                    ...(source === undefined ? {} : { manualCpSource: source }),
                  },
                },
              }),
            );
      },
      KeptCp: ($, { watts }) => $.evolve({ kept: watts, accepted: null, failure: null }),
      SavedCp: ($, { document }) =>
        $.evolve({ saving: false, accepted: document.settings.manualCpWatts }),
      FailedCp: ($, { reason }) => $.evolve({ saving: false, failure: reason }),
    },
    view: (h, model) => {
      const update = updateOf(
        shownValue(h.queries.fitness),
        shownRuns(h.queries.runs) ?? [],
        shownSettings(h.queries.settings),
      );
      const change = update?.change ?? null;
      return h.div.class("rr-cp-update-slot").children(
        update === null || update.change.fittedWatts === model.kept
          ? null
          : card(h, {
              ...update,
              saving: model.saving,
              failure: model.failure,
              old: Arr.some([h.queries.fitness, h.queries.runs, h.queries.settings], isOld),
            }),
        h.p
          .class("rr-visually-hidden", "rr-cp-update-status")
          .attrs({ "aria-live": "polite", "aria-atomic": "true" })
          .children(statusText(change, model.kept, model.accepted)),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetFitness.layer, ListRuns.layer, GetSettings.layer, AcceptFittedCp.layer),
    ),
  );

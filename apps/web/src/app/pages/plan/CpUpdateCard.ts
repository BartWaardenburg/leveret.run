/**
 * The CP update card of the Plan page, as in the Paper design: a new fitted
 * CP that differs from the manual CP, with its change, the current CP, W′,
 * the efforts behind the fit, the zone shift preview, and two choices. The
 * runner keeps the current CP for this visit, or accepts the new CP as the
 * manual CP with `PATCH /settings`.
 */
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import { SettingsDocument, type UserSettings } from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { type CpChange, cpChange } from "../../criticalPower.ts";
import { finite, numberText } from "../../format.ts";
import {
  GetFitness,
  GetSettings,
  LeveretClient,
  ListRuns,
  SettingsTag,
  userQueryArgs,
  writeFailureText,
} from "../../leveret.ts";
import { SavedZones } from "../../savedZones.ts";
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
  AcceptedCp: { watts: Schema.Finite },
  KeptCp: { watts: Schema.Finite },
  SavedCp: { document: SettingsDocument },
  FailedCp: { reason: Schema.String },
});

type CpUpdateMessage = typeof CpUpdateMessage.Type;

/** Sets the manual CP to the fitted CP with `PATCH /settings` and writes the answer into the cache. */
class AcceptFittedCp extends Command.Service<AcceptFittedCp>()("leveret/AcceptFittedCp", {
  args: { userId: Schema.String, watts: Schema.Finite },
  success: CpUpdateMessage,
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
            onSuccess: (document) => CpUpdateMessage.SavedCp({ document }),
            onFailure: (error) => CpUpdateMessage.FailedCp({ reason: writeFailureText(error) }),
          }),
        );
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
      h.div
        .class("rr-cp-zone-row")
        .children(
          h.span.class("rr-cp-zone-id").children(shift.id),
          h.span.class("rr-cp-zone-from").children(`${shift.from.min}\u2013${shift.from.max} W`),
          h.span.class("rr-cp-zone-arrow").attr("aria-hidden", "true").children("\u2192"),
          h.span.class("rr-visually-hidden").children(" to "),
          h.span.class("rr-cp-zone-to").children(`${shift.to.min}\u2013${shift.to.max} W`),
        ),
      h.span.class("rr-cp-zone-note").children("Applies to future workouts only"),
    );

/** One effort behind the fit: a test or a run, its duration, power and day, and its role. */
const effortRow = <M>(h: Html.H<M>, effort: CpEffort) =>
  h.div
    .key(`${effort.durationSeconds}-${effort.date}`)
    .class("rr-cp-update-effort")
    .attr("data-test", effort.test ? "true" : undefined)
    .children(
      h.span.class("rr-cp-update-kind").children(effort.test ? "Test" : "Run"),
      h.span
        .class("rr-cp-update-effort-text")
        .children(
          `${Math.round(effort.durationSeconds / 60)} min · ${Math.round(effort.watts)} W · ${dayMonthText(effort.date)}`,
        ),
      h.span.class("rr-cp-update-role").children(effort.role === "new" ? "New" : "In fit"),
    );

/** The values of a CP update: the change, the fit and its efforts, and the zone shift. */
interface CpUpdate {
  readonly change: CpChange;
  readonly fit: CpFit | null;
  readonly efforts: ReadonlyArray<CpEffort>;
  readonly shift: ZoneShift | null;
}

/** What the card shows beyond the CP update: the state of an accept. */
interface CardContext extends CpUpdate {
  readonly saving: boolean;
  readonly failure: string | null;
}

/** The value of a loaded query, or `null`. */
const loaded = <A>(result: AsyncResult.AsyncResult<A, unknown>): A | null =>
  AsyncResult.isSuccess(result) ? result.value : null;

/** The CP update of a fitness report, or `null` when the fitted CP gives no change. */
const updateOf = (
  report: FitnessReportDocument | null,
  runs: ReadonlyArray<RunSummary>,
  settings: UserSettings | null,
  zones: ReadonlyArray<number>,
): CpUpdate | null => {
  const cp = report === null ? null : finite(report.latestCpWatts);
  const change = cpChange(settings, cp);
  if (report === null || change === null) {
    return null;
  }
  const newest = newestFitted(reportCpRows(report.cpHistory, runs, cp));
  return {
    change,
    fit: newest?.fit ?? null,
    efforts: newestEfforts(runs, newest),
    shift: zoneShift(zones, change.currentWatts, change.fittedWatts),
  };
};

/** The candidate, the current CP and W′ of the card. */
const candidate = <M>(h: Html.H<M>, change: CpChange, fit: CpFit | null) =>
  h.div.class("rr-cp-update-values").children(
    h.div.class("rr-cp-update-new").children(
      h.span.class("rr-cp-update-label").children("New CP candidate"),
      h.div.class("rr-cp-update-number").children(
        h.span
          .class("rr-cp-update-value")
          .children(String(change.fittedWatts), h.span.children(" W")),
        h.span
          .class("rr-cp-update-delta")
          .attr("data-tone", change.deltaWatts > 0 ? "up" : "down")
          .children(`${changeText(change.deltaWatts)} W`),
      ),
    ),
    h.div
      .class("rr-cp-update-side")
      .children(
        h.span.class("rr-cp-update-label").children("Current"),
        h.span.class("rr-cp-update-current").children(`${change.currentWatts} W`),
      ),
    fit === null
      ? null
      : h.div
          .class("rr-cp-update-side")
          .children(
            h.span.class("rr-cp-update-label").children("W\u2032"),
            h.span.class("rr-cp-update-wprime").children(`${numberText(fit.wPrimeKj, 1)} kJ`),
          ),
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
      h.div
        .class("rr-cp-update-efforts")
        .children(
          h.span
            .class("rr-cp-update-label")
            .children(
              context.fit === null
                ? "Fitness report · 90 days"
                : `Contributing efforts · ${context.fit.effortCount} in 90 days · fit error ${numberText(context.fit.standardErrorPct, 1)}%`,
            ),
          context.fit === null ? null : Arr.map(used, (effort) => effortRow(h, effort)),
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
          .disabled(context.saving)
          .on("click", CpUpdateMessage.AcceptedCp({ watts: change.fittedWatts }))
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
  reads: { zones: { owner: SavedZones, select: (_model, props) => props.userId } },
  queries: {
    fitness: { query: GetFitness, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    settings: { query: GetSettings, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ kept: null, saving: false, accepted: null, failure: null }),
    update: {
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
    },
    view: (h, model) => {
      const update = updateOf(
        loaded(h.queries.fitness),
        loaded(h.queries.runs)?.runs ?? [],
        loaded(h.queries.settings)?.settings ?? null,
        h.reads.zones,
      );
      const change = update?.change ?? null;
      return h.div.class("rr-cp-update-slot").children(
        update === null || update.change.fittedWatts === model.kept
          ? null
          : card(h, { ...update, saving: model.saving, failure: model.failure }),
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

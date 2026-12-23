/**
 * The start card of the Fitness page for a runner without a fitted critical
 * power: the CP that the runner types with its power source, the import, the
 * CP test, and the efforts that the first fit has and misses.
 */
import { PowerSource } from "@leveret/contract/Recording";
import type { FitnessReportDocument, RunSummary } from "@leveret/contract/Runs";
import type { ScheduledRunListDocument } from "@leveret/contract/ScheduledRuns";
import {
  MAX_MANUAL_CP_WATTS,
  MIN_MANUAL_CP_WATTS,
  SettingsDocument,
  type UserSettings,
} from "@leveret/contract/Settings";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { compareTable } from "../../compareTable.ts";
import { dayMonthText } from "../../dateText.ts";
import { runDay } from "../../days.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  GetFitness,
  GetSettings,
  isNotLoaded,
  isOld,
  LeveretClient,
  ListRuns,
  ListScheduledRuns,
  RunsTag,
  SettingsTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { AppRoute } from "../../routes.ts";
import { FAMILY_NAMES, onActiveScale, POWER_SOURCE_NAMES } from "../../runStats.ts";
import { saveSettings, SettingsChange } from "../../settingsWrite.ts";
import { CP_TEST_HREF, cpEfforts, plannedTest, startWatts, testDaysArgs } from "../../startCp.ts";
import { ariaFlag, oldBanner } from "../../view.ts";
import { NO_ANSWER, writerOf } from "../../write.ts";

/** The state of the save. A problem is a field that the runner must change first. */
const Save = UiSchema.TaggedEnum({
  Idle: {},
  Problem: { field: Schema.Literals(["watts", "source"]) },
  Saving: {},
  Saved: {},
  Failed: { reason: Schema.String },
});

type Save = typeof Save.Type;

const StartCpMessage = UiSchema.TaggedEnum({
  TypedWatts: { text: Schema.String },
  ChoseSource: { source: PowerSource },
  Submitted: {},
  Stored: { document: SettingsDocument },
  Refused: { reason: Schema.String },
});

type StartCpMessage = typeof StartCpMessage.Type;

/** Stores the start CP as the manual CP with `PATCH /settings` and writes the answer into the cache. */
class StoreStartCp extends Command.Service<StoreStartCp>()("leveret/StoreStartCp", {
  args: { writer: Writer, change: SettingsChange },
  success: StartCpMessage,
  // The server gives the runs from today on the new CP.
  invalidates: () => [SettingsTag, RunsTag],
  writes: (message, { writer: { userId } }) =>
    message._tag === "Stored" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, change }) =>
        saveSettings(writer, client, change, {
          stored: (document) => StartCpMessage.Stored({ document }),
          refused: (reason) => StartCpMessage.Refused({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

const StartCpModel = Schema.Struct({
  /** The typed CP, or `null` while the field shows the stored one. */
  watts: Schema.NullOr(Schema.String),
  /** The chosen power source, or `null` while the control shows the stored one. */
  source: Schema.NullOr(PowerSource),
  save: Save,
});

type StartCpModel = typeof StartCpModel.Type;

/** The values of the form: the ones of the runner, then the stored ones. The runs can tell the source. */
const formOf = (
  { watts, source }: StartCpModel,
  settings: UserSettings | null,
  report: FitnessReportDocument | null,
): { readonly watts: string; readonly source: PowerSource | null } => ({
  watts: watts ?? String(settings?.manualCpWatts ?? ""),
  source: source ?? settings?.manualCpSource ?? report?.powerSource ?? null,
});

/** Tells if the form holds a value that the settings do not hold. */
const isChanged = ({ watts, source }: StartCpModel, settings: UserSettings): boolean =>
  (watts !== null && watts !== String(settings.manualCpWatts ?? "")) ||
  (source !== null && source !== settings.manualCpSource);

/** The text of a save that needs the runner, or `null`. */
const problemText = (save: Save): string | null => {
  switch (save._tag) {
    case "Problem":
      return save.field === "watts"
        ? `Use ${MIN_MANUAL_CP_WATTS} to ${MAX_MANUAL_CP_WATTS} W`
        : "Choose Pod or Watch";
    case "Failed":
      return `Not saved. ${save.reason}`;
    default:
      return null;
  }
};

const NOTE_ID = "start-cp-note";

/** The power source control. No source is chosen until the runs or the runner tell it. */
const sourceControl = (h: Html.H<StartCpMessage>, chosen: PowerSource | null) =>
  h.div.class("rr-field").children(
    h.span("Power source"),
    h.div
      .class("rr-tabs")
      .attrs({ role: "group", "aria-label": "Power source" })
      .children(
        Arr.map(PowerSource.literals, (source) =>
          h.button
            .key(source)
            .class("rr-tab")
            .attrs({ type: "button", "aria-pressed": ariaFlag(source === chosen) })
            .on("click", StartCpMessage.ChoseSource({ source }))
            .children(POWER_SOURCE_NAMES[source]),
        ),
      ),
  );

/** The form of the start CP with its power source. */
const startForm = (
  h: Html.H<StartCpMessage>,
  form: ReturnType<typeof formOf>,
  save: Save,
  blocked: boolean,
) => {
  const problem = problemText(save);
  const isWattsWrong = save._tag === "Problem" && save.field === "watts";
  return h.form
    .class("rr-fit-start-form")
    .attrs({ "aria-label": "Start CP", novalidate: "" })
    .on("submit", () => StartCpMessage.Submitted())
    .children(
      h.label.class("rr-field").children(
        "Critical power W",
        h.input
          .class("rr-input")
          .attrs({
            type: "text",
            inputmode: "numeric",
            autocomplete: "off",
            "aria-label": "Critical power W",
            "aria-invalid": isWattsWrong ? "true" : undefined,
            "aria-describedby": problem === null ? undefined : NOTE_ID,
          })
          .value(form.watts)
          .on("input", ({ value }) => StartCpMessage.TypedWatts({ text: value })),
      ),
      sourceControl(h, form.source),
      h.button
        .attr("type", "submit")
        .class("rr-button")
        .disabled(blocked || save._tag === "Saving")
        .children("Save start CP"),
      problem === null
        ? null
        : h.p
            .key("problem")
            .attrs({ id: NOTE_ID, role: "alert" })
            .class("rr-alert")
            .children(problem),
      h.p
        .key("status")
        .attr("role", "status")
        .class("rr-status")
        .children(save._tag === "Saved" ? "Saved" : ""),
    );
};

type ScheduledResult = AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;

/**
 * The link to the CP test. A planned test shows its date. Before the planned
 * runs load, it is not known if there is a test, so there is no link.
 */
const testLink = <M>(h: Html.H<M>, scheduled: ScheduledResult) => {
  const document = shownValue(scheduled);
  if (document === null) {
    return isNotLoaded(scheduled) ? null : h.i.key("test").class("rr-skeleton");
  }
  const test = plannedTest(document.runs);
  return h.a
    .key("test")
    .class("rr-button", "rr-button-quiet")
    .attr("href", test === null ? CP_TEST_HREF : AppRoute.Plan.href())
    .children(
      icon(h, "calendar", 14),
      test === null ? "Schedule CP test" : `CP test, ${dayMonthText(test.date)}`,
    );
};

/** Retry for a read of the card that gave no value, or the mark of old planned runs. The page marks its own old reads. */
const readNotice = <M>(
  h: Html.H<M>,
  scheduled: ScheduledResult,
  others: ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>,
) =>
  Arr.some([scheduled, ...others], isNotLoaded)
    ? OfflineBanner(h, { key: "not-loaded", props: { loss: "list" } })
    : oldBanner(h, [scheduled]);

/** The links to the import and to the CP test. */
const startLinks = <M>(h: Html.H<M>, scheduled: ScheduledResult) =>
  h.div.class("rr-actions").children(
    h.a
      .key("import")
      .class("rr-button", "rr-button-quiet")
      .attr("href", AppRoute.Import.href())
      .children(icon(h, "import", 14), "Import runs"),
    testLink(h, scheduled),
  );

/** The best power at each duration of the fit, with the run that holds it, and the number of found ones. */
const effortsPart = <M>(h: Html.H<M>, runs: ReadonlyArray<RunSummary>) => {
  const { efforts, refusal } = cpEfforts(runs);
  const found = Arr.filter(efforts, ({ watts }) => watts !== null).length;
  return h.div.class("rr-fit-start-efforts").children(
    h.div
      .class("rr-fit-start-count")
      .children(
        h.h3.class("rr-card-title").children("Efforts in 90 days"),
        h.span.class("rr-micro").children(`${found} of ${efforts.length}`),
      ),
    compareTable(h, {
      label: "Efforts in 90 days",
      columns: ["Effort", "Run", "Date", "Power W"],
      strong: [2],
      text: [0, 1],
      rows: Arr.map(efforts, ({ seconds, name, watts, run }) => ({
        key: String(seconds),
        name,
        href: run === null ? undefined : AppRoute.RunReview.href({ params: { runId: run.id } }),
        cells:
          run === null || watts === null
            ? ["", "", ""]
            : [
                run.family === undefined ? "" : FAMILY_NAMES[run.family],
                dayMonthText(runDay(run) ?? ""),
                String(watts),
              ],
      })),
    }),
    refusal === null
      ? null
      : h.p
          .class("rr-fit-start-refusal")
          .children(h.span.class("rr-micro").children("CP fit"), refusal),
  );
};

/** The card. `today` is `null` until the page has the clock and the settings. */
export const StartCpCard = Html.component({
  name: "StartCpCard",
  props: Schema.Struct({
    userId: Schema.String,
    today: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: StartCpModel,
  message: StartCpMessage,
  // No command waits for the answer after Back or Forward.
  restore: (model) => ({
    ...model,
    save: model.save._tag === "Saving" ? Save.Failed({ reason: NO_ANSWER }) : model.save,
  }),
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
    runs: { query: ListRuns, args: userQueryArgs },
    scheduled: {
      query: ListScheduledRuns,
      args: ({ props }) => testDaysArgs(props.userId, props.today),
    },
  },
})
  .make({
    init: () => ({ watts: null, source: null, save: Save.Idle() }),
    update: {
      TypedWatts: ($, { text }) =>
        $.model.save._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ watts: () => text, save: () => Save.Idle() }),
      ChoseSource: ($, { source }) =>
        $.model.save._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ source: () => source, save: () => Save.Idle() }),
      Submitted: ($) => {
        const settings = shownSettings($.queries.settings);
        if (settings === null || $.model.save._tag === "Saving") {
          return $.evolve({});
        }
        const { watts, source } = formOf($.model, settings, shownValue($.queries.fitness));
        const manualCpWatts = startWatts(watts);
        if (manualCpWatts === null || source === null) {
          const field = manualCpWatts === null ? ("watts" as const) : ("source" as const);
          return $.evolve({ save: () => Save.Problem({ field }) });
        }
        const change = {
          base: settings.changeSeq,
          seen: settings,
          patch: { cpMode: "manual" as const, manualCpWatts, manualCpSource: source },
        };
        return $.evolve({ save: () => Save.Saving() }).run(
          StoreStartCp.make({ writer: writerOf($.props.userId), change }),
        );
      },
      Stored: ($) => $.set({ watts: null, source: null, save: Save.Saved() }),
      Refused: ($, { reason }) => $.evolve({ save: () => Save.Failed({ reason }) }),
    },
    view: (h, model) => {
      const settings = shownSettings(h.queries.settings);
      const report = shownValue(h.queries.fitness);
      const runs = shownRuns(h.queries.runs);
      return h.section
        .class("rr-card", "rr-fit-start")
        .attr("aria-label", "Start CP")
        .children(
          readNotice(h, h.queries.scheduled, [h.queries.settings, h.queries.runs]),
          h.div
            .class("rr-fit-start-ways")
            .children(
              h.h2.class("rr-card-title").children("Start CP"),
              startForm(
                h,
                formOf(model, settings, report),
                model.save,
                settings === null || isOld(h.queries.settings),
              ),
              startLinks(h, h.queries.scheduled),
            ),
          runs === null || report === null
            ? null
            : effortsPart(h, onActiveScale(runs, report.powerSource)),
          unsavedChanges(h, h.props.shown && settings !== null && isChanged(model, settings)),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSettings.layer,
        GetFitness.layer,
        ListRuns.layer,
        ListScheduledRuns.layer,
        StoreStartCp.layer,
      ),
    ),
  );

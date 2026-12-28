/**
 * The start card of the Fitness page for a runner without a fitted critical
 * power, with three ways to a CP side by side: the CP that the runner types
 * with its power source, the import with the efforts that the first fit has
 * and misses, and the CP test.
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
import { Command, Component, UiSchema, type View } from "effect/ui";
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
  ListUpcomingRuns,
  RunsTag,
  SettingsTag,
  shownRuns,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { OfflineBanner } from "../../OfflineBanner.ts";
import { fieldError, formAlert } from "../../alertView.ts";
import { AppRoute } from "../../routes.ts";
import { FAMILY_NAMES, onActiveScale, POWER_SOURCE_NAMES } from "../../runStats.ts";
import { saveSettings, SettingsChange } from "../../settingsWrite.ts";
import { CP_TEST_HREF, cpEfforts, plannedTest, startWatts } from "../../startCp.ts";
import { ariaFlag, oldBanner } from "../../view.ts";
import { NO_ANSWER, writerOf } from "../../write.ts";
import { weekdayText } from "./data.ts";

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

/** The id and the text of the error of each field. */
const FIELD_ERRORS = {
  watts: {
    id: "start-cp-watts-error",
    text: `Use ${MIN_MANUAL_CP_WATTS} to ${MAX_MANUAL_CP_WATTS} W`,
  },
  source: { id: "start-cp-source-error", text: "Choose Pod or Watch" },
} as const;

/** The error of a field that stopped the save, or `null`. */
const errorOf = (save: Save, field: keyof typeof FIELD_ERRORS) =>
  save._tag === "Problem" && save.field === field ? FIELD_ERRORS[field] : null;

/** The id of the CP field, for its label. */
const WATTS_ID = "start-cp-watts";

/** One of the three ways to a CP: its name with what it needs, and its action at the foot of the column. */
const way = <M>(
  h: Html.H<M>,
  key: string,
  title: string,
  parts: {
    readonly note?: string | null;
    readonly body?: View.Children<M, never>;
    readonly action: View.Children<M, never>;
  },
) =>
  h.div
    .key(key)
    .class("rr-fit-way")
    .children(
      h.div
        .class("rr-fit-way-body")
        .children(
          h.div
            .class("rr-fit-way-head")
            .children(
              h.h3(title),
              parts.note === undefined || parts.note === null ? null : h.span(parts.note),
            ),
          ...(parts.body ?? []),
        ),
      h.div.class("rr-fit-way-action").children(...parts.action),
    );

/** The power source control. No source is chosen until the runs or the runner tell it. */
const sourceControl = (h: Html.H<StartCpMessage>, chosen: PowerSource | null, save: Save) => {
  const error = errorOf(save, "source");
  return h.div.class("rr-field").children(
    h.span("Power source"),
    h.div
      .class("rr-tabs")
      .attrs({
        role: "group",
        "aria-label": "Power source",
        "aria-describedby": error?.id,
        "data-wrong": error === null ? undefined : "true",
      })
      .children(
        Arr.map(PowerSource.literals, (source) =>
          h.button
            .key(source)
            .class("rr-tab")
            .attrs({ type: "button", "aria-pressed": ariaFlag(source === chosen) })
            .on("click", StartCpMessage.ChoseSource({ source }))
            .children(source === chosen ? icon(h, "check", 12) : null, POWER_SOURCE_NAMES[source]),
        ),
      ),
    error === null ? null : fieldError(h, error.id, error.text),
  );
};

/** The way with a known CP: the form of the start CP with its power source. */
const knownWay = (
  h: Html.H<StartCpMessage>,
  form: ReturnType<typeof formOf>,
  save: Save,
  blocked: boolean,
) => {
  const wattsError = errorOf(save, "watts");
  return h.form
    .key("known")
    .attrs({ "aria-label": "Start CP", novalidate: "" })
    .on("submit", () => StartCpMessage.Submitted())
    .children(
      way(h, "known", "Enter a known CP", {
        body: [
          h.div.class("rr-fit-way-fields").children(
            h.div.class("rr-field").children(
              h.label.attr("for", WATTS_ID).children("Critical power W"),
              h.input
                .class("rr-input")
                .attrs({
                  id: WATTS_ID,
                  type: "text",
                  inputmode: "numeric",
                  autocomplete: "off",
                  "aria-invalid": wattsError === null ? undefined : "true",
                  "aria-describedby": wattsError?.id,
                })
                .value(form.watts)
                .on("input", ({ value }) => StartCpMessage.TypedWatts({ text: value })),
              wattsError === null ? null : fieldError(h, wattsError.id, wattsError.text),
            ),
            sourceControl(h, form.source, save),
          ),
        ],
        action: [
          save._tag === "Failed" ? formAlert(h, `Not saved. ${save.reason}`) : null,
          h.button
            .key("save")
            .attr("type", "submit")
            .class("rr-button")
            .disabled(blocked || save._tag === "Saving")
            .children("Save start CP"),
          h.p
            .key("status")
            .attr("role", "status")
            .class("rr-status")
            .children(save._tag === "Saved" ? "Saved" : ""),
        ],
      }),
    );
};

type ScheduledResult = AsyncResult.AsyncResult<ScheduledRunListDocument, unknown>;

/** Retry for a read of the card that gave no value, or the mark of old planned runs. The page marks its own old reads. */
const readNotice = <M>(
  h: Html.H<M>,
  scheduled: ScheduledResult,
  others: ReadonlyArray<AsyncResult.AsyncResult<unknown, unknown>>,
) =>
  Arr.some([scheduled, ...others], isNotLoaded)
    ? OfflineBanner(h, { key: "not-loaded", props: { loss: "list" } })
    : oldBanner(h, [scheduled]);

/** A quiet link that starts a way. */
const wayLink = <M>(h: Html.H<M>, glyph: "import" | "calendar", href: string, text: string) =>
  h.a
    .key("link")
    .class("rr-button", "rr-button-quiet")
    .attr("href", href)
    .children(icon(h, glyph, 14), text);

/** The run of an effort, such as `Reps, 15 Dec`. */
const effortRunText = (run: RunSummary): string => {
  const day = dayMonthText(runDay(run) ?? "");
  return run.family === undefined ? day : `${FAMILY_NAMES[run.family]}, ${day}`;
};

/**
 * The way with past runs: the best power at each duration of the fit, with
 * the run that holds it. `runs` is `null` while the efforts are not known.
 */
const importWay = <M>(h: Html.H<M>, runs: ReadonlyArray<RunSummary> | null) => {
  const action = [wayLink(h, "import", AppRoute.Import.href(), "Import runs")];
  if (runs === null) {
    return way(h, "import", "Import past runs", { action });
  }
  const { efforts, refusal } = cpEfforts(runs);
  const found = Arr.filter(efforts, ({ watts }) => watts !== null).length;
  return way(h, "import", "Import past runs", {
    note: `${found} of ${efforts.length} efforts in 90 days`,
    body: [
      compareTable(h, {
        label: "Efforts in 90 days",
        columns: ["Effort", "Run", "Power W"],
        strong: [1],
        text: [0],
        noValue: "",
        rows: Arr.map(efforts, ({ seconds, name, watts, run }) => ({
          key: String(seconds),
          name,
          href: run === null ? undefined : AppRoute.RunReview.href({ params: { runId: run.id } }),
          cells:
            run === null || watts === null ? ["Missing", ""] : [effortRunText(run), String(watts)],
        })),
      }),
      refusal === null
        ? null
        : h.p
            .key("refusal")
            .class("rr-fit-start-refusal")
            .children(h.span.class("rr-micro").children("CP fit"), refusal),
    ],
    action,
  });
};

/**
 * The way with a CP test. A planned test shows its date. Before the planned
 * runs load, it is not known if there is a test, so there is no link.
 */
const testWay = <M>(h: Html.H<M>, scheduled: ScheduledResult) => {
  const document = shownValue(scheduled);
  const test = document === null ? null : plannedTest(document.runs);
  if (document === null) {
    return way(h, "test", "Run a CP test", {
      action: isNotLoaded(scheduled) ? [] : [h.i.key("link").class("rr-skeleton")],
    });
  }
  return way(
    h,
    "test",
    "Run a CP test",
    test === null
      ? { action: [wayLink(h, "calendar", CP_TEST_HREF, "Schedule CP test")] }
      : {
          body: [
            h.dl
              .class("rr-fit-way-date")
              .children(h.dt.class("rr-micro").children("Planned"), h.dd(weekdayText(test.date))),
          ],
          action: [wayLink(h, "calendar", AppRoute.Plan.href(), "Open in plan")],
        },
  );
};

/** The card. */
export const StartCpCard = Html.component({
  name: "StartCpCard",
  props: Schema.Struct({
    userId: Schema.String,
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
    scheduled: { query: ListUpcomingRuns, args: userQueryArgs },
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
          seen: [settings],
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
          h.div
            .class("rr-fit-start-head")
            .children(
              h.h2.class("rr-card-title").children("Start CP"),
              h.span.class("rr-micro").children("Not fitted"),
            ),
          readNotice(h, h.queries.scheduled, [h.queries.settings, h.queries.runs]),
          h.div
            .class("rr-fit-ways")
            .children(
              knownWay(
                h,
                formOf(model, settings, report),
                model.save,
                settings === null || isOld(h.queries.settings),
              ),
              importWay(
                h,
                runs === null || report === null ? null : onActiveScale(runs, report.powerSource),
              ),
              testWay(h, h.queries.scheduled),
            ),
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
        ListUpcomingRuns.layer,
        StoreStartCp.layer,
      ),
    ),
  );

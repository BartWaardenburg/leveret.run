import {
  SettingsDocument,
  UpdateSettingsRequest,
  type UserSettings,
} from "@leveret/contract/Settings";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { effectiveCp } from "../criticalPower.ts";
import { unitsSample } from "../format.ts";
import {
  GetFitness,
  GetSettings,
  LeveretClient,
  writeFailureText,
  userQueryArgs,
  SettingsTag,
} from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import { ariaFlag, cardHeading, loading, pageHeading, readFailure } from "../view.ts";
import { AccountCard } from "./settings/AccountCard.ts";
import { ShoesCard } from "./settings/ShoesCard.ts";
import { ZonesEditor } from "./settings/ZonesEditor.ts";

const SettingsMessage = UiSchema.TaggedEnum({
  ChoseSetting: { patch: UpdateSettingsRequest },
  UpdatedManualCp: { text: Schema.String },
  SubmittedManualCp: {},
  SavedSettings: { document: SettingsDocument },
  FailedSettings: { reason: Schema.String },
});

type SettingsMessage = typeof SettingsMessage.Type;

/** Saves a change of the settings with `PATCH /settings` and writes the answer into the cache. */
class UpdateSettings extends Command.Service<UpdateSettings>()("leveret/UpdateSettings", {
  args: { userId: Schema.String, patch: UpdateSettingsRequest },
  success: SettingsMessage,
  mode: "queue",
  invalidates: () => [SettingsTag],
  writes: (message, { userId }) =>
    message._tag === "SavedSettings" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ patch }) =>
        client.settings.update({ payload: patch }).pipe(
          Effect.match({
            onSuccess: (document) => SettingsMessage.SavedSettings({ document }),
            onFailure: (error) =>
              SettingsMessage.FailedSettings({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** One option of a segmented setting: the label and the patch that it sends. */
interface SettingOption {
  readonly label: string;
  readonly selected: boolean;
  readonly patch: UpdateSettingsRequest;
}

/** One segmented setting: the name and its options. */
const segmented = (
  h: Html.H<SettingsMessage>,
  name: string,
  options: ReadonlyArray<SettingOption>,
) =>
  h.div.class("rr-setting").children(
    h.span.class("rr-setting-name").children(name),
    h.div
      .class("rr-tabs")
      .attrs({ role: "group", "aria-label": name })
      .children(
        Arr.map(options, (option) =>
          h.button
            .key(option.label)
            .class("rr-tab")
            .attrs({ type: "button", "aria-pressed": ariaFlag(option.selected) })
            .on("click", SettingsMessage.ChoseSetting({ patch: option.patch }))
            .children(option.label),
        ),
      ),
  );

/** The segmented settings of units and display. */
const unitSettings = (h: Html.H<SettingsMessage>, settings: UserSettings) => [
  segmented(h, "Distance", [
    { label: "km", selected: settings.distanceUnit === "km", patch: { distanceUnit: "km" } },
    { label: "mi", selected: settings.distanceUnit === "mi", patch: { distanceUnit: "mi" } },
  ]),
  segmented(h, "Power", [
    {
      label: "Watts",
      selected: settings.powerDisplay === "watts",
      patch: { powerDisplay: "watts" },
    },
    {
      label: "% CP",
      selected: settings.powerDisplay === "percent_cp",
      patch: { powerDisplay: "percent_cp" },
    },
  ]),
  segmented(h, "Temperature", [
    { label: "°C", selected: settings.tempUnit === "c", patch: { tempUnit: "c" } },
    { label: "°F", selected: settings.tempUnit === "f", patch: { tempUnit: "f" } },
  ]),
  segmented(
    h,
    "Watch power smoothing",
    Arr.map([3, 10, 30] as const, (seconds) => ({
      label: `${seconds} s`,
      selected: settings.powerSmoothingSec === seconds,
      patch: { powerSmoothingSec: seconds },
    })),
  ),
];

/** The id of the auto-pause name, which names the switch. */
const AUTO_PAUSE_NAME_ID = "setting-auto-pause";

/** The auto-pause switch and the CP mode with the manual CP field. */
const runSettings = (h: Html.H<SettingsMessage>, settings: UserSettings, manualCp: string) => [
  h.div.class("rr-setting").children(
    h.span
      .class("rr-setting-name")
      .attr("id", AUTO_PAUSE_NAME_ID)
      .children("Auto-pause on easy runs"),
    h.label.class("rr-toggle").children(
      h.input
        .attrs({ type: "checkbox", role: "switch", "aria-labelledby": AUTO_PAUSE_NAME_ID })
        .checked(settings.autoPauseEasy)
        .on("change", ({ checked }) =>
          SettingsMessage.ChoseSetting({ patch: { autoPauseEasy: checked } }),
        ),
      settings.autoPauseEasy ? "On" : "Off",
    ),
  ),
  segmented(h, "CP mode", [
    { label: "Auto", selected: settings.cpMode === "auto", patch: { cpMode: "auto" } },
    { label: "Manual", selected: settings.cpMode === "manual", patch: { cpMode: "manual" } },
  ]),
  settings.cpMode === "manual"
    ? h.form
        .class("rr-setting")
        .attrs({ "aria-label": "Manual CP", novalidate: "" })
        .on("submit", () => SettingsMessage.SubmittedManualCp())
        .children(
          h.label.class("rr-field").children(
            "Manual CP (W)",
            h.input
              .class("rr-input")
              .attrs({
                type: "number",
                inputmode: "numeric",
                min: "1",
                step: "1",
                name: "manualCp",
              })
              .style({ maxWidth: "160px" })
              .value(manualCp)
              .on("input", ({ value }) => SettingsMessage.UpdatedManualCp({ text: value })),
          ),
          h.button.attr("type", "submit").class("rr-button", "rr-button-sm").children("Save CP"),
        )
    : null,
];

/** The account card: the watch pairing, the FIT import, and the MCP agent. */
const accountCard = <M>(h: Html.H<M>) =>
  h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Account and sync")
    .children(
      h.div.class("rr-card-head").children(cardHeading(h, "Account and sync")),
      h.div
        .class("rr-link-row")
        .children(
          h.a
            .attr("href", AppRoute.Watch.href())
            .children(icon(h, "watch", 16), "Pair Apple Watch"),
          h.span.class("rr-muted").children("Runs sync on their own"),
        ),
      h.div
        .class("rr-link-row")
        .children(
          h.a
            .attr("href", AppRoute.Import.href())
            .children(icon(h, "import", 16), "Import FIT files"),
          h.span.class("rr-muted").children("Stryd .fit, up to 12 MB"),
        ),
      h.div
        .class("rr-link-row")
        .style({ borderBottom: "0" })
        .children(
          h.span.class("rr-setting-name").children("MCP agent"),
          h.span.class("rr-muted").attr("data-mcp", "unavailable").children("Not available"),
        ),
    );

/**
 * The live sample of the units: one pace, temperature and power in the
 * chosen units, so a change of a unit shows its effect at once.
 */
const unitsSampleRow = (
  h: Html.H<SettingsMessage>,
  settings: UserSettings,
  cpWatts: number | null,
) =>
  h.div
    .class("rr-setting", "rr-units-sample")
    .attrs({ role: "group", "aria-label": "Units sample" })
    .children(
      h.span.class("rr-setting-name").children("Sample"),
      h.p
        .attrs({
          "aria-live": "polite",
          "data-units-sample": "",
        })
        .style({ margin: "0" })
        .children(unitsSample(settings, cpWatts)),
    );

/** The units, display and run settings card, live from `GET /settings`. */
const settingsCard = (
  h: Html.H<SettingsMessage>,
  settings: UserSettings,
  manualCp: string,
  failure: string | null,
  cpWatts: number | null,
) =>
  h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Units and display")
    .children(
      h.div.class("rr-card-head").children(cardHeading(h, "Units and display")),
      h.div
        .class("rr-settings")
        .children(
          unitSettings(h, settings),
          unitsSampleRow(h, settings, cpWatts),
          runSettings(h, settings, manualCp),
        ),
      failure === null
        ? null
        : h.p
            .attr("role", "alert")
            .class("rr-alert")
            .style({ margin: "12px 0 0" })
            .children(failure),
    );

/** The manual CP that the runner typed, as a patch, or `null` for text that is not a positive number. */
const manualCpPatch = (text: string): UpdateSettingsRequest | null => {
  const watts = Number(Str.trim(text));
  return Str.trim(text) !== "" && Number.isFinite(watts) && watts > 0
    ? { manualCpWatts: Math.round(watts) }
    : null;
};

/**
 * Whether the saved settings hold the typed manual CP. A save of another
 * setting keeps a typed CP that the runner did not submit yet.
 */
const draftSaved = (draft: string | null, settings: UserSettings): boolean => {
  if (draft === null) {
    return true;
  }
  const patch = manualCpPatch(draft);
  return patch !== null && patch.manualCpWatts === settings.manualCpWatts;
};

/**
 * The settings with the choices that are still on their way to the API, so
 * a chosen option and the units sample change at once.
 */
const withPending = (settings: UserSettings, pending: UpdateSettingsRequest): UserSettings => ({
  ...settings,
  ...(pending.distanceUnit === undefined ? {} : { distanceUnit: pending.distanceUnit }),
  ...(pending.powerDisplay === undefined ? {} : { powerDisplay: pending.powerDisplay }),
  ...(pending.tempUnit === undefined ? {} : { tempUnit: pending.tempUnit }),
  ...(pending.powerSmoothingSec === undefined
    ? {}
    : { powerSmoothingSec: pending.powerSmoothingSec }),
  ...(pending.autoPauseEasy === undefined ? {} : { autoPauseEasy: pending.autoPauseEasy }),
  ...(pending.cpMode === undefined ? {} : { cpMode: pending.cpMode }),
});

/**
 * The settings of the runner: units and display with a live sample, watch
 * power smoothing, auto-pause, the CP mode with the power zones editor, the
 * shoes, the account links, and the sessions, data export and deletion of
 * the account. Each change saves at once with
 * `PATCH /settings`.
 */
export const SettingsPage = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    manualCp: Schema.NullOr(Schema.String),
    failure: Schema.NullOr(Schema.String),
    pending: UpdateSettingsRequest,
    saving: Schema.Int,
  }),
  message: SettingsMessage,
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ manualCp: null, failure: null, pending: {}, saving: 0 }),
    update: {
      ChoseSetting: ($, { patch }) =>
        $.evolve({
          failure: null,
          pending: { ...$.model.pending, ...patch },
          saving: $.model.saving + 1,
        }).run(UpdateSettings.make({ userId: $.props.userId, patch })),
      UpdatedManualCp: ($, { text }) => $.evolve({ manualCp: text }),
      SubmittedManualCp: ($) => {
        if ($.model.manualCp === null) {
          return $.evolve({});
        }
        const patch = manualCpPatch($.model.manualCp);
        return patch === null
          ? $.evolve({ failure: "Manual CP must be a positive number of watts." })
          : $.evolve({ failure: null, saving: $.model.saving + 1 }).run(
              UpdateSettings.make({ userId: $.props.userId, patch }),
            );
      },
      SavedSettings: ($, { document }) => {
        const saving = Math.max(0, $.model.saving - 1);
        return $.evolve({
          failure: null,
          manualCp: draftSaved($.model.manualCp, document.settings) ? null : $.model.manualCp,
          saving,
          pending: saving === 0 ? {} : $.model.pending,
        });
      },
      FailedSettings: ($, { reason }) => {
        const saving = Math.max(0, $.model.saving - 1);
        return $.evolve({ failure: reason, saving, pending: saving === 0 ? {} : $.model.pending });
      },
    },
    head: () => [Head.title("Settings")],
    view: (h, model) => {
      const fittedCp = AsyncResult.isSuccess(h.queries.fitness)
        ? h.queries.fitness.value.latestCpWatts
        : null;
      return h.section.class("rr-page").children(
        pageHeading(h, "Settings"),
        AsyncResult.match(h.queries.settings, {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) => {
            const settings = withPending(value.settings, model.pending);
            const manualCp =
              model.manualCp ??
              (settings.manualCpWatts === null ? "" : String(settings.manualCpWatts));
            const cpWatts = effectiveCp(settings, fittedCp)?.watts ?? null;
            return h.div.class("rr-grid2").children(
              h.div.class("rr-stack").children(
                settingsCard(h, settings, manualCp, model.failure, cpWatts),
                ZonesEditor(h, {
                  key: `zones-${h.props.userId}`,
                  props: { userId: h.props.userId, cpWatts },
                }),
              ),
              h.div.class("rr-stack").children(
                ShoesCard(h, {
                  key: `shoes-${h.props.userId}`,
                  props: { userId: h.props.userId },
                }),
                accountCard(h),
                AccountCard(h, {
                  key: `account-${h.props.userId}`,
                  props: { userId: h.props.userId },
                }),
              ),
            );
          },
        }),
      );
    },
  })
  .pipe(
    Component.provide(Layer.mergeAll(GetSettings.layer, GetFitness.layer, UpdateSettings.layer)),
  );

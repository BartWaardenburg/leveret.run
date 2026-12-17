import {
  SettingsDocument,
  UpdateSettingsRequest,
  type UserSettings,
} from "@leveret/contract/Settings";
import { computePowerZones } from "@leveret/models/zones";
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
import { numberText } from "../format.ts";
import {
  GetFitness,
  GetSettings,
  LeveretClient,
  writeFailureText,
  userQueryArgs,
  SettingsTag,
} from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import {
  ariaFlag,
  cardHeading,
  headCell,
  loading,
  numberCell,
  pageHeading,
  readFailure,
} from "../view.ts";
import { ShoesCard } from "./settings/ShoesCard.ts";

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

/** The power zones table for a CP. */
const zonesCard = <M>(h: Html.H<M>, cpWatts: number | null) => {
  const zones = cpWatts === null ? [] : computePowerZones(cpWatts);
  return h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Power zones")
    .children(
      h.div
        .class("rr-card-head")
        .children(
          cardHeading(h, "Power zones"),
          h.span
            .class("rr-muted")
            .children(cpWatts === null ? "No CP" : `CP ${numberText(cpWatts)} W`),
        ),
      zones.length === 0
        ? h.p.class("rr-muted").style({ margin: "0" }).children("No CP yet.")
        : h.div.class("rr-table-wrap").children(
            h.table
              .class("rr-table")
              .attr("aria-label", "Power zones")
              .children(
                h.thead(
                  h.tr(
                    headCell(h, "Zone", false),
                    headCell(h, "Name", false),
                    headCell(h, "% CP", true),
                    headCell(h, "Watts", true),
                  ),
                ),
                h.tbody(
                  Arr.map(zones, (zone) =>
                    h.tr
                      .key(zone.id)
                      .children(
                        h.td.class("rr-strong").children(zone.id),
                        h.td(zone.name),
                        numberCell(
                          h,
                          zone.maxPctCp === null
                            ? `> ${zone.minPctCp}`
                            : `${zone.minPctCp} to ${zone.maxPctCp}`,
                        ),
                        numberCell(
                          h,
                          zone.maxWatts === null
                            ? `> ${numberText(zone.minWatts)}`
                            : `${numberText(zone.minWatts)} to ${numberText(zone.maxWatts)}`,
                          true,
                        ),
                      ),
                  ),
                ),
              ),
          ),
    );
};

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

/** The units, display and run settings card, live from `GET /settings`. */
const settingsCard = (
  h: Html.H<SettingsMessage>,
  settings: UserSettings,
  manualCp: string,
  failure: string | null,
) =>
  h.section
    .class("rr-card", "rr-card-pad")
    .attr("aria-label", "Units and display")
    .children(
      h.div.class("rr-card-head").children(cardHeading(h, "Units and display")),
      h.div
        .class("rr-settings")
        .children(unitSettings(h, settings), runSettings(h, settings, manualCp)),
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
 * The settings of the runner: units and display, watch power smoothing,
 * auto-pause, the CP mode with the power zones, the shoes, and the
 * account links. Each change saves at once with `PATCH /settings`.
 */
export const SettingsPage = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    manualCp: Schema.NullOr(Schema.String),
    failure: Schema.NullOr(Schema.String),
  }),
  message: SettingsMessage,
  queries: {
    settings: { query: GetSettings, args: userQueryArgs },
    fitness: { query: GetFitness, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ manualCp: null, failure: null }),
    update: {
      ChoseSetting: ($, { patch }) =>
        $.evolve({ failure: null }).run(UpdateSettings.make({ userId: $.props.userId, patch })),
      UpdatedManualCp: ($, { text }) => $.evolve({ manualCp: text }),
      SubmittedManualCp: ($) => {
        if ($.model.manualCp === null) {
          return $.evolve({});
        }
        const patch = manualCpPatch($.model.manualCp);
        return patch === null
          ? $.evolve({ failure: "Manual CP must be a positive number of watts." })
          : $.evolve({ failure: null }).run(UpdateSettings.make({ userId: $.props.userId, patch }));
      },
      SavedSettings: ($, { document }) =>
        $.evolve({
          failure: null,
          manualCp: draftSaved($.model.manualCp, document.settings) ? null : $.model.manualCp,
        }),
      FailedSettings: ($, { reason }) => $.evolve({ failure: reason }),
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
            const manualCp =
              model.manualCp ??
              (value.settings.manualCpWatts === null ? "" : String(value.settings.manualCpWatts));
            return h.div.class("rr-grid2").children(
              h.div
                .class("rr-stack")
                .children(
                  settingsCard(h, value.settings, manualCp, model.failure),
                  zonesCard(h, effectiveCp(value.settings, fittedCp)?.watts ?? null),
                ),
              h.div.class("rr-stack").children(
                ShoesCard(h, {
                  key: `shoes-${h.props.userId}`,
                  props: { userId: h.props.userId },
                }),
                accountCard(h),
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

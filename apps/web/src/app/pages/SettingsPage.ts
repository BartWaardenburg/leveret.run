import {
  PowerSourceMode,
  SettingsDocument,
  UpdateSettingsRequest,
  type UserSettings,
} from "@leveret/contract/Settings";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { effectiveCp } from "../criticalPower.ts";
import { numberText } from "../format.ts";
import { unitsSample } from "../units.ts";
import {
  GetFitness,
  GetSettings,
  isOld,
  keptResult,
  LeveretClient,
  RunsTag,
  SettingsTag,
  shownSettings,
  shownValue,
  userQueryArgs,
} from "../leveret.ts";
import { Writer } from "../pageUser.ts";
import { closedPasskeyCheck, PasskeyCheck } from "../passkeyCheck.ts";
import { NO_ANSWER, writerOf } from "../write.ts";
import { AppRoute } from "../routes.ts";
import {
  abandoned,
  afterFailure,
  afterStored,
  Choices,
  chosen,
  nextTo,
  NO_CHOICES,
  saveSettings,
  SettingsChange,
} from "../settingsWrite.ts";
import { ariaFlag, loading, oldBanner, readFailure } from "../view.ts";
import { AccountCard } from "./settings/AccountCard.ts";
import { McpTokensCard } from "./settings/McpTokensCard.ts";
import { segmented, settingsTitle } from "./settings/settingsView.ts";
import { ShoesCard } from "./settings/ShoesCard.ts";
import { ZonesEditor } from "./settings/ZonesEditor.ts";

/** The tabs of the settings page. */
const SettingsTab = Schema.Literals(["general", "zones", "shoes", "sync", "account"]);

type SettingsTab = typeof SettingsTab.Type;

/** The name of each tab. */
const TAB_NAMES: Readonly<Record<SettingsTab, string>> = {
  general: "General & Units",
  zones: "Zones",
  shoes: "Shoes",
  sync: "Sync",
  account: "Account",
};

/** The button of each tab, so an arrow key can move the focus to it. */
const TAB_REFS = {
  general: Html.ref("SettingsTabGeneral", "button"),
  zones: Html.ref("SettingsTabZones", "button"),
  shoes: Html.ref("SettingsTabShoes", "button"),
  sync: Html.ref("SettingsTabSync", "button"),
  account: Html.ref("SettingsTabAccount", "button"),
} satisfies Record<SettingsTab, unknown>;

/** The id of the one panel of the tabs. */
const PANEL_ID = "settings-panel";

const SettingsMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: SettingsTab },
  MovedToTab: { tab: SettingsTab },
  ReadSettings: {},
  ChoseSetting: { patch: UpdateSettingsRequest },
  SavedSettings: { document: SettingsDocument },
  FailedSettings: { reason: Schema.String },
});

type SettingsMessage = typeof SettingsMessage.Type;

/** Saves a change of the settings with `PATCH /settings` and writes the answer into the cache. */
class UpdateSettings extends Command.Service<UpdateSettings>()("leveret/UpdateSettings", {
  args: { writer: Writer, change: SettingsChange },
  success: SettingsMessage,
  // Another power source gives each run and the fitness report other values.
  invalidates: ({ change }) =>
    change.patch.powerSourceMode === undefined ? [SettingsTag] : [SettingsTag, RunsTag],
  writes: (message, { writer: { userId } }) =>
    message._tag === "SavedSettings" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, change }) =>
        saveSettings(writer, client, change, {
          stored: (document) => SettingsMessage.SavedSettings({ document }),
          refused: (reason) => SettingsMessage.FailedSettings({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * The tab that a key moves to from `tab`: the next or previous tab with the
 * arrow keys, around the ends, and the first or last tab with Home and End.
 * Another key gives `undefined`.
 */
const tabForKey = (tab: SettingsTab, key: string): SettingsTab | undefined => {
  const tabs = SettingsTab.literals;
  const index = tabs.indexOf(tab);
  switch (key) {
    case "ArrowRight":
      return tabs[(index + 1) % tabs.length];
    case "ArrowLeft":
      return tabs[(index - 1 + tabs.length) % tabs.length];
    case "Home":
      return tabs[0];
    case "End":
      return tabs[tabs.length - 1];
    default:
      return undefined;
  }
};

/** The tab list: a line of tab names under the page title, the current tab underlined. */
const tabList = (h: Html.H<SettingsMessage>, current: SettingsTab) =>
  h.div
    .class("rr-set-tabs")
    .attrs({ role: "tablist", "aria-label": "Settings" })
    .children(
      Arr.map(SettingsTab.literals, (tab) =>
        h.button
          .key(tab)
          .ref(TAB_REFS[tab])
          .attrs({
            type: "button",
            role: "tab",
            id: `settings-tab-${tab}`,
            tabindex: tab === current ? "0" : "-1",
            "aria-selected": ariaFlag(tab === current),
            "aria-controls": tab === current ? PANEL_ID : undefined,
          })
          .on("click", SettingsMessage.ChoseTab({ tab }))
          .on(
            "keydown",
            ({ key }) => {
              const next = tabForKey(tab, key);
              return next === undefined ? undefined : SettingsMessage.MovedToTab({ tab: next });
            },
            { preventDefault: true },
          )
          .children(TAB_NAMES[tab]),
      ),
    );

/** One segmented setting row: the name, a detail line, and the options. */
const segmentedRow = (
  h: Html.H<SettingsMessage>,
  name: string,
  detail: string | null,
  options: ReadonlyArray<{
    readonly label: string;
    readonly selected: boolean;
    readonly patch: UpdateSettingsRequest;
  }>,
) =>
  h.div
    .key(name)
    .class("rr-set-row")
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          h.span.class("rr-set-row-name").children(name),
          detail === null ? null : h.span.class("rr-set-row-detail").children(detail),
        ),
      segmented(
        h,
        name,
        Arr.map(options, (option) => ({
          label: option.label,
          selected: option.selected,
          disabled: false,
        })),
        (index) => SettingsMessage.ChoseSetting({ patch: options[index]?.patch ?? {} }),
        "row",
      ),
    );

/** The id of the auto-pause name, which names the switch. */
const AUTO_PAUSE_NAME_ID = "setting-auto-pause";

/** The auto-pause row: the name, where it applies, and a switch. */
const autoPauseRow = (h: Html.H<SettingsMessage>, on: boolean) =>
  h.div
    .key("auto-pause")
    .class("rr-set-row")
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          h.span
            .class("rr-set-row-name")
            .attr("id", AUTO_PAUSE_NAME_ID)
            .children("Auto-pause on easy runs"),
          h.span.class("rr-set-row-detail").children("On Watch"),
        ),
      h.input
        .class("rr-set-switch")
        .attrs({ type: "checkbox", role: "switch", "aria-labelledby": AUTO_PAUSE_NAME_ID })
        .checked(on)
        .on("change", ({ checked }) =>
          SettingsMessage.ChoseSetting({ patch: { autoPauseEasy: checked } }),
        ),
    );

/** The name of each choice of the power source. */
const SOURCE_MODE_NAMES: Readonly<Record<PowerSourceMode, string>> = {
  auto: "Automatic",
  pod: "Pod",
  watch: "Watch",
};

/** The units and display card, live from `GET /settings`. */
const unitsCard = (
  h: Html.H<SettingsMessage>,
  settings: UserSettings,
  failure: string | null,
  cpWatts: number | null,
) =>
  h.section
    .class("rr-set-card")
    .attr("aria-label", "Units & display")
    .children(
      h.div.class("rr-set-card-head").children(settingsTitle(h, "Units & display")),
      segmentedRow(h, "Distance", null, [
        { label: "km", selected: settings.distanceUnit === "km", patch: { distanceUnit: "km" } },
        { label: "mi", selected: settings.distanceUnit === "mi", patch: { distanceUnit: "mi" } },
      ]),
      segmentedRow(h, "Power display", null, [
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
      segmentedRow(
        h,
        "Power source",
        null,
        Arr.map(PowerSourceMode.literals, (mode) => ({
          label: SOURCE_MODE_NAMES[mode],
          selected: (settings.powerSourceMode ?? "auto") === mode,
          patch: { powerSourceMode: mode },
        })),
      ),
      segmentedRow(h, "Temperature", null, [
        { label: "°C", selected: settings.tempUnit === "c", patch: { tempUnit: "c" } },
        { label: "°F", selected: settings.tempUnit === "f", patch: { tempUnit: "f" } },
      ]),
      segmentedRow(
        h,
        "Power smoothing",
        "On Watch",
        Arr.map([3, 10, 30] as const, (seconds) => ({
          label: `${seconds}s`,
          selected: settings.powerSmoothingSec === seconds,
          patch: { powerSmoothingSec: seconds },
        })),
      ),
      autoPauseRow(h, settings.autoPauseEasy),
      h.div
        .class("rr-set-preview")
        .attrs({ role: "group", "aria-label": "Units preview" })
        .children(
          h.span("Preview"),
          h.b
            .attrs({ "aria-live": "polite", "data-units-sample": "" })
            .children(unitsSample(settings, cpWatts)),
        ),
      failure === null
        ? null
        : h.p.attr("role", "alert").class("rr-alert", "rr-set-flush").children(failure),
    );

/** One row of the sync card: a glyph, the name and detail, and a link. */
const syncRow = <M>(
  h: Html.H<M>,
  glyph: "watch" | "import",
  name: string,
  detail: string,
  link: { readonly href: string; readonly label: string },
) =>
  h.div
    .key(name)
    .class("rr-set-item")
    .children(
      h.span
        .class("rr-set-item-glyph")
        .attr("aria-hidden", "true")
        .children(icon(h, glyph, 16)),
      h.div
        .class("rr-set-row-text")
        .children(
          h.span.class("rr-set-row-name").children(name),
          h.span.class("rr-set-row-detail").children(detail),
        ),
      h.a.class("rr-set-btn").attr("href", link.href).children(link.label),
    );

/** The sync card: the pairing of the Watch and the import of FIT files. */
const syncCard = <M>(h: Html.H<M>) =>
  h.section
    .class("rr-set-card")
    .attr("aria-label", "Devices & import")
    .children(
      h.div.class("rr-set-card-head").children(settingsTitle(h, "Devices & import")),
      syncRow(h, "watch", "Apple Watch", "Automatic sync", {
        href: AppRoute.Watch.href(),
        label: "Pair Apple Watch",
      }),
      syncRow(h, "import", "FIT files", "Stryd .fit, up to 12 MB", {
        href: AppRoute.Import.href(),
        label: "Import FIT files",
      }),
    );

/**
 * The settings with the choices that are still on their way to the API, so
 * a chosen option and the units preview change at once.
 */
const withPending = (settings: UserSettings, pending: UpdateSettingsRequest): UserSettings => ({
  ...settings,
  ...(pending.distanceUnit === undefined ? {} : { distanceUnit: pending.distanceUnit }),
  ...(pending.powerDisplay === undefined ? {} : { powerDisplay: pending.powerDisplay }),
  ...(pending.tempUnit === undefined ? {} : { tempUnit: pending.tempUnit }),
  ...(pending.powerSmoothingSec === undefined
    ? {}
    : { powerSmoothingSec: pending.powerSmoothingSec }),
  ...(pending.powerSourceMode === undefined ? {} : { powerSourceMode: pending.powerSourceMode }),
  ...(pending.autoPauseEasy === undefined ? {} : { autoPauseEasy: pending.autoPauseEasy }),
});

/** The values that the page shows ahead of their answer, or none when no choice is on its way. */
const stillPending = (
  { sending }: Choices,
  pending: UpdateSettingsRequest,
): UpdateSettingsRequest => (sending.length === 0 ? {} : pending);

/** The tabs that show each part of the panel. */
const PART_TABS: Readonly<
  Record<"units" | "zones" | "shoes" | "sync" | "account", ReadonlyArray<SettingsTab>>
> = {
  units: ["general"],
  zones: ["general", "zones"],
  shoes: ["general", "shoes"],
  sync: ["sync"],
  account: ["account"],
};

/** The CP of the header, with the W′ of the fit when there is one. */
const cpStatusText = (cpWatts: number, wPrimeJoules: number | undefined): string =>
  wPrimeJoules === undefined
    ? `CP ${numberText(cpWatts)} W`
    : `CP ${numberText(cpWatts)} W, W′ ${numberText(wPrimeJoules / 1000, 1)} kJ`;

/** The CP in the page head, or nothing without one. */
const cpStatus = <M>(h: Html.H<M>, cpWatts: number | null, wPrimeJoules: number | undefined) =>
  cpWatts === null
    ? null
    : h.p
        .class("rr-set-status")
        .children(h.span.attr("aria-hidden", "true"), cpStatusText(cpWatts, wPrimeJoules));

/**
 * The settings of the runner in five tabs. General & Units shows the units
 * and display with a live preview, the power zones with the CP mode, and
 * the shoes. Zones and Shoes show one of these. Sync links to the pairing
 * of the Watch and the FIT import. Account shows the sessions, the data
 * export and the deletion of the account. Each change of a unit saves at
 * once with `PATCH /settings`. All parts stay mounted, and a tab hides the
 * parts that it does not show, so a draft survives a change of tab.
 */
export const SettingsPage = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    tab: SettingsTab,
    failure: Schema.NullOr(Schema.String),
    pending: UpdateSettingsRequest,
    choices: Choices,
  }),
  message: SettingsMessage,
  // No command waits for the answer after Back or Forward, so the page shows the stored settings.
  restore: (model) =>
    model.choices.sending.length === 0
      ? model
      : { ...model, choices: abandoned(model.choices), pending: {}, failure: NO_ANSWER },
  queries: {
    settings: {
      query: GetSettings,
      args: userQueryArgs,
      // `restore` has no query results, so the choices keep the number of the settings on the page.
      onChange: () => SettingsMessage.ReadSettings(),
    },
    fitness: { query: GetFitness, args: userQueryArgs },
  },
})
  .make({
    init: () => ({
      tab: "general" as const,
      failure: null,
      pending: {},
      choices: NO_CHOICES,
    }),
    update: {
      ChoseTab: ($, { tab }) => $.evolve({ tab }),
      MovedToTab: ($, { tab }) =>
        $.evolve({ tab }).run(HtmlCommand.focus(TAB_REFS[tab], () => Component.noop)),
      ReadSettings: ($) => {
        const settings = shownSettings($.queries.settings);
        return settings === null
          ? $.evolve({})
          : $.evolve({ choices: nextTo($.model.choices, settings.changeSeq) });
      },
      ChoseSetting: ($, { patch }) => {
        const settings = shownSettings($.queries.settings);
        if (settings === null) {
          return $.evolve({});
        }
        const writer = writerOf($.props.userId);
        const { choices, starts } = chosen(settings, $.model.choices, writer, patch);
        return $.evolve({
          failure: null,
          pending: { ...$.model.pending, ...patch },
          choices,
        }).run(...Arr.map(starts, (choice) => UpdateSettings.make(choice)));
      },
      SavedSettings: ($) => {
        const { choices, starts } = afterStored($.model.choices);
        return $.evolve({
          failure: null,
          choices,
          pending: stillPending(choices, $.model.pending),
        }).run(...Arr.map(starts, (choice) => UpdateSettings.make(choice)));
      },
      FailedSettings: ($, { reason }) => {
        const { choices, starts } = afterFailure($.model.choices);
        return $.evolve({
          failure: reason,
          choices,
          pending: stillPending(choices, $.model.pending),
        }).run(...Arr.map(starts, (choice) => UpdateSettings.make(choice)));
      },
    },
    subscriptions: ({ model, props }) =>
      props.shown && model.tab === "account" ? [] : [closedPasskeyCheck],
    head: () => [Head.title("Settings")],
    view: (h, model) => {
      const report = shownValue(h.queries.fitness);
      const fittedCp = report?.latestCpWatts ?? null;
      const saved = shownValue(h.queries.settings);
      const settingsValue = saved === null ? null : withPending(saved.settings, model.pending);
      const cpWatts =
        settingsValue === null ? null : (effectiveCp(settingsValue, fittedCp)?.watts ?? null);
      const { userId, shown } = h.props;
      const part = (name: keyof typeof PART_TABS) =>
        h.div
          .key(name)
          .class("rr-set-part")
          .attrs({
            "data-part": name,
            hidden: Arr.contains(PART_TABS[name], model.tab) ? undefined : "",
          });
      return h.section.class("rr-page", "rr-set-page").children(
        h.div
          .class("rr-set-head")
          .children(
            h.div
              .class("rr-set-heading")
              .children(
                h.h1.class("rr-set-h1").children("Settings"),
                h.span.class("rr-set-sub").children(TAB_NAMES[model.tab]),
              ),
            cpStatus(h, cpWatts, report?.latestWPrimeJoules),
          ),
        tabList(h, model.tab),
        oldBanner(h, [h.queries.settings, h.queries.fitness]),
        AsyncResult.match(keptResult(h.queries.settings), {
          onInitial: () => loading(h),
          onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
          onSuccess: ({ value }) => {
            const settings = withPending(value.settings, model.pending);
            return h.div
              .class("rr-set-cols")
              .attrs({
                role: "tabpanel",
                id: PANEL_ID,
                "aria-labelledby": `settings-tab-${model.tab}`,
                "data-tab": model.tab,
              })
              .children(
                part("units").children(unitsCard(h, settings, model.failure, cpWatts)),
                part("zones").children(
                  ZonesEditor(h, {
                    key: `zones-${userId}`,
                    props: {
                      userId,
                      cpMode: value.settings.cpMode,
                      manualCpWatts: value.settings.manualCpWatts,
                      manualCpSource: value.settings.manualCpSource ?? null,
                      fittedCp,
                      boundaries: value.settings.zoneBoundariesPct,
                      changeSeq: value.settings.changeSeq,
                      old: isOld(h.queries.settings) || isOld(h.queries.fitness),
                      shown,
                    },
                  }),
                ),
                part("shoes").children(
                  ShoesCard(h, { key: `shoes-${userId}`, props: { userId, shown } }),
                ),
                part("sync").children(syncCard(h)),
                part("account").children(
                  AccountCard(h, { key: `account-${userId}`, props: { userId, shown } }),
                  McpTokensCard(h, { key: `mcp-${userId}`, props: { userId, shown } }),
                ),
              );
          },
        }),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetSettings.layer, GetFitness.layer, UpdateSettings.layer, PasskeyCheck.layer),
    ),
  );

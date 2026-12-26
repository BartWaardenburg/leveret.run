import { PowerSource } from "@leveret/contract/Recording";
import {
  CpMode,
  DEFAULT_ZONE_BOUNDARIES_PCT,
  SettingsDocument,
  UpdateSettingsRequest,
} from "@leveret/contract/Settings";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { type EffectiveCp, effectiveCp } from "../../criticalPower.ts";
import { numberText } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import { GetSettings, LeveretClient, RunsTag, SettingsTag } from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { POWER_SOURCE_NAMES } from "../../runStats.ts";
import { CHANGED_ELSEWHERE, send, writerOf } from "../../write.ts";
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
} from "../../settingsWrite.ts";
import { ariaFlag, rowHead } from "../../view.ts";
import {
  type BoundaryUnit,
  boundaryPct,
  boundaryProblems,
  boundaryText,
  customZones,
} from "../../zoneEditor.ts";
import { segmented, settingsTitle } from "./settingsView.ts";

const Unit = Schema.Literals(["pct", "watts"]);

/** The boundaries between the zones in percent of CP. */
const Boundaries = Schema.Array(Schema.Finite);

/**
 * The typed boundaries. `null` is a boundary that the runner did not change:
 * it shows and saves the value of the settings. A `pct` of `null` is a text
 * that is not a number.
 */
const ZoneDraft = Schema.Array(Schema.NullOr(Schema.Struct({ pct: Schema.NullOr(Schema.Finite) })));

type ZoneDraft = typeof ZoneDraft.Type;

/** The save of the zones: none since the last edit, one on its way, a saved one, or a failed one. */
const ZoneSave = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Saving", {}),
  Schema.TaggedStruct("Saved", {}),
  Schema.TaggedStruct("Failed", { reason: Schema.String }),
]);

type ZoneSave = typeof ZoneSave.Type;

const ZonesMessage = UiSchema.TaggedEnum({
  ChoseUnit: { unit: Unit },
  EditedBoundary: { index: Schema.Int, text: Schema.String },
  ResetDefaults: {},
  Discarded: {},
  Saved: {},
  ChoseCpMode: { mode: CpMode },
  UpdatedManualCp: { text: Schema.String },
  SubmittedManualCp: {},
  SavedCp: { document: SettingsDocument },
  FailedCp: { reason: Schema.String },
  SavedZones: { sent: ZoneDraft, document: SettingsDocument },
  /** Another tab changed a boundary, so the boundaries no longer ascend. */
  StoppedZones: { document: SettingsDocument },
  FailedZones: { reason: Schema.String },
});

type ZonesMessage = typeof ZonesMessage.Type;

/** Saves the CP mode or the manual CP. The server recalculates run loads from today onward. */
class UpdateCp extends Command.Service<UpdateCp>()("leveret/UpdateCp", {
  args: { writer: Writer, change: SettingsChange },
  success: ZonesMessage,
  invalidates: () => [SettingsTag, RunsTag],
  writes: (message, { writer: { userId } }) =>
    message._tag === "SavedCp" ? [GetSettings.set({ userId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, change }) =>
        saveSettings(writer, client, change, {
          stored: (document) => ZonesMessage.SavedCp({ document }),
          refused: (reason) => ZonesMessage.FailedCp({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Saves the typed boundaries. The API stores all boundaries at once, so the
 * command reads the settings first and keeps each boundary that the runner
 * did not change. A change between that read and the write conflicts, and the
 * command then reads again. A typed boundary that another device changed after
 * the runner saw it stays as the other device stored it.
 */
class SaveZones extends Command.Service<SaveZones>()("leveret/SaveZones", {
  args: { writer: Writer, draft: ZoneDraft, seen: Boundaries },
  success: ZonesMessage,
  mode: "queue",
  invalidates: () => [SettingsTag],
  writes: (message, { writer: { userId } }) =>
    message._tag === "SavedZones" || message._tag === "StoppedZones"
      ? [GetSettings.set({ userId }, message.document)]
      : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, draft, seen }) => {
        const save = Effect.gen(function* () {
          const fresh = yield* client.settings.get();
          const { changeSeq, zoneBoundariesPct } = fresh.settings;
          if (isContested(draft, seen, zoneBoundariesPct)) {
            return ZonesMessage.FailedZones({ reason: CHANGED_ELSEWHERE });
          }
          const boundaries = validBoundaries(draftBoundaries(draft, zoneBoundariesPct));
          return boundaries === null
            ? ZonesMessage.StoppedZones({ document: fresh })
            : ZonesMessage.SavedZones({
                sent: draft,
                document: yield* client.settings.update({
                  payload: { zoneBoundariesPct: boundaries, baseChangeSeq: changeSeq },
                }),
              });
        });
        return send(
          writer,
          Effect.catchTag(save, "@leveret/contract/ConflictError", () => save),
          {
            stored: (message) => message,
            refused: (reason) => ZonesMessage.FailedZones({ reason }),
          },
        );
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** No save of the zones since the last edit. */
const IDLE: ZoneSave = { _tag: "Idle" };

/** The save state after an edit. A save on its way stays the only one. */
const afterEdit = (save: ZoneSave): ZoneSave => (save._tag === "Saving" ? save : IDLE);

/** No typed text: each field shows its boundary in the unit of the fields. */
const NO_TEXTS: ReadonlyArray<string | null> = Arr.map(DEFAULT_ZONE_BOUNDARIES_PCT, () => null);

/** No typed boundary: each field shows the boundary of the settings. */
const NO_DRAFT: ZoneDraft = Arr.map(DEFAULT_ZONE_BOUNDARIES_PCT, () => null);

/** The colour of the bar of each zone, from easy to above CP. */
const ZONE_COLORS: ReadonlyArray<string> = [
  "var(--color-tick)",
  "#A3AD8C",
  "var(--color-olive)",
  "var(--color-deep-olive)",
  "var(--color-deep-heather)",
];

/** The width of the top zone in the zone strip, in percent of CP. */
const STRIP_TOP_ZONE_PCT = 15;

/**
 * The boundaries of the fields in percent of CP: the typed ones, and the
 * saved ones for the rest. `null` for a field whose text is not a number.
 */
const draftBoundaries = (
  draft: ZoneDraft,
  saved: ReadonlyArray<number>,
): ReadonlyArray<number | null> =>
  Arr.map(saved, (value, index) => {
    const typed = draft[index] ?? null;
    return typed === null ? value : typed.pct;
  });

/** Tells if another device gave a typed boundary a third value after the runner saw it. */
const isContested = (
  draft: ZoneDraft,
  seen: ReadonlyArray<number>,
  newer: ReadonlyArray<number>,
): boolean =>
  Arr.some(
    draft,
    (typed, index) => typed !== null && newer[index] !== seen[index] && newer[index] !== typed.pct,
  );

/** The boundaries when all are valid, else `null`. */
const validBoundaries = (values: ReadonlyArray<number | null>): ReadonlyArray<number> | null =>
  Arr.every(boundaryProblems(values), (problem) => problem === null)
    ? Arr.map(values, (value) => value ?? 0)
    : null;

/** Tells if a save can start: valid boundaries from a CP of the last read, and no save on its way. */
const canSave = (valid: ReadonlyArray<number> | null, { _tag }: ZoneSave, old: boolean): boolean =>
  valid !== null && !old && _tag !== "Saving";

/** `true` when a boundary of the draft differs from the saved boundary. */
const draftChanged = (draft: ZoneDraft, saved: ReadonlyArray<number>): boolean =>
  Arr.some(draft, (typed, index) => typed !== null && typed.pct !== saved[index]);

/**
 * The text of a field: the text that the runner typed in the current unit,
 * else the boundary written in that unit.
 */
const fieldText = (
  typed: string | null | undefined,
  pct: number | null | undefined,
  unit: BoundaryUnit,
  cpWatts: number,
): string => typed ?? (pct === null || pct === undefined ? "" : boundaryText(pct, unit, cpWatts));

/** The name of the boundary between zone `index` and the zone above it, such as `Z1 to Z2`. */
const boundaryName = (index: number): string => `Z${index + 1} to Z${index + 2}`;

/** A percentage of CP with at most one decimal, such as `88` or `88.5`. */
const pctText = (pct: number): string => String(Math.round(pct * 10) / 10);

/**
 * A bound of a zone in the unit that the fields do not show: watts beside
 * fields in percent of CP, and percent of CP beside fields in watts. The
 * first zone has no lower bound and the top zone has no upper bound.
 */
const otherBoundText = (
  pct: number | null | undefined,
  unit: BoundaryUnit,
  cpWatts: number | null,
): string => {
  if (pct === null || pct === undefined || pct === 0) {
    return "-";
  }
  if (unit === "watts") {
    return pctText(pct);
  }
  return cpWatts === null ? "-" : numberText((pct / 100) * cpWatts);
};

/** The text of the lower bound of a zone in the unit of the fields. */
const lowerText = (lower: number | null, unit: BoundaryUnit, cpWatts: number): string =>
  lower === null ? "-" : lower === 0 ? "0" : boundaryText(lower, unit, cpWatts);

/** The boundary field of a zone: the upper bound that the runner types. */
const boundaryInput = (
  h: Html.H<ZonesMessage>,
  index: number,
  text: string,
  problem: string | null,
  unit: BoundaryUnit,
) => {
  const id = `zone-boundary-${index}`;
  return [
    h.label.class("rr-visually-hidden").attr("for", id).children(boundaryName(index)),
    h.input
      .class("rr-set-zone-input")
      .attrs({
        id,
        type: "number",
        inputmode: "decimal",
        min: "0",
        step: unit === "pct" ? "0.5" : "1",
        "aria-invalid": ariaFlag(problem !== null),
        "aria-describedby": problem === null ? undefined : `${id}-problem`,
      })
      .value(text)
      .on("input", ({ value }) => ZonesMessage.EditedBoundary({ index, text: value })),
  ];
};

/** What one zone row shows. */
interface ZoneRow {
  readonly id: string;
  readonly name: string;
  readonly lower: number | null;
  readonly upper: number | null | undefined;
  readonly text: string | null;
  readonly problem: string | null;
}

/**
 * The rows of the zone table: the name of each zone, its range from the
 * boundaries of the draft, the text of its field, and its problem. The top
 * zone has no upper bound and no field.
 */
const zoneRows = (
  saved: ReadonlyArray<number>,
  values: ReadonlyArray<number | null>,
  texts: ReadonlyArray<string | null>,
  unit: BoundaryUnit,
  cpWatts: number,
): ReadonlyArray<ZoneRow> => {
  const problems = boundaryProblems(values);
  return Arr.map(customZones(saved, cpWatts), (zone, index) => {
    const hasField = index < values.length;
    return {
      id: zone.id,
      name: zone.name,
      lower: index === 0 ? 0 : (values[index - 1] ?? null),
      upper: hasField ? (values[index] ?? null) : undefined,
      text: hasField ? fieldText(texts[index], values[index], unit, cpWatts) : null,
      problem: problems[index] ?? null,
    };
  });
};

/** The zone table: one row per zone with its range fields and its range in the other unit. */
const zoneTable = (
  h: Html.H<ZonesMessage>,
  rows: ReadonlyArray<ZoneRow>,
  unit: BoundaryUnit,
  cp: number | null,
) =>
  h.div
    .class("rr-table-wrap")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Zone limits" })
    .children(
      h.table
        .class("rr-set-zone-table")
        .attr("aria-label", "Power zones")
        .children(
          h.thead(
            h.tr(
              h.th.attr("scope", "col").children("Zone"),
              h.th.attr("scope", "col").children("Name"),
              h.th.attr("scope", "col").children(unit === "pct" ? "% CP" : "W"),
              Arr.map(["From", "To"], (bound) =>
                h.th
                  .key(bound)
                  .attr("scope", "col")
                  .class("rr-set-num")
                  .children(`${bound} ${unit === "pct" ? "W" : "%"}`),
              ),
            ),
          ),
          h.tbody(
            Arr.flatMap(rows, (row, index) => [
              h.tr.key(row.id).children(
                rowHead(h).children(
                  h.span.class("rr-set-zone-id").children(
                    h.span
                      .class("rr-set-zone-bar")
                      .attr("aria-hidden", "true")
                      .style({ background: ZONE_COLORS[index] ?? "var(--color-tick)" }),
                    row.id,
                  ),
                ),
                h.td.class("rr-set-zone-name").children(row.name),
                h.td.children(
                  h.span
                    .class("rr-set-zone-range")
                    .children(
                      h.span
                        .class("rr-set-zone-from")
                        .children(lowerText(row.lower, unit, cp ?? 0)),
                      h.span.class("rr-set-zone-to").children("to"),
                      row.text === null
                        ? h.span.class("rr-set-zone-from").children("max")
                        : boundaryInput(h, index, row.text, row.problem, unit),
                    ),
                ),
                Arr.map([row.lower, row.upper], (bound, side) =>
                  h.td
                    .key(side === 0 ? "from" : "to")
                    .class("rr-set-num", "rr-set-strong")
                    .children(otherBoundText(bound, unit, cp)),
                ),
              ),
              row.problem === null
                ? null
                : h.tr
                    .key(`${row.id}-problem`)
                    .class("rr-set-zone-problem")
                    .children(
                      h.td
                        .attr("colspan", "5")
                        .children(
                          h.span
                            .class("rr-alert")
                            .attr("id", `zone-boundary-${index}-problem`)
                            .children(row.problem),
                        ),
                    ),
            ]),
          ),
        ),
    );

/**
 * The zone strip: one bar per zone, its width the width of the zone in
 * percent of CP, from 0 to the top boundary plus a fixed top zone.
 */
const zoneStrip = <M>(h: Html.H<M>, boundaries: ReadonlyArray<number>) => {
  const top = (boundaries[boundaries.length - 1] ?? 100) + STRIP_TOP_ZONE_PCT;
  const edges = [0, ...boundaries, top];
  return h.div
    .class("rr-set-strip")
    .attr("aria-hidden", "true")
    .children(
      h.div.class("rr-set-strip-bars").children(
        Arr.map(ZONE_COLORS, (color, index) =>
          h.span.key(String(index)).style({
            background: color,
            flexGrow: String(Math.max(0, (edges[index + 1] ?? 0) - (edges[index] ?? 0))),
          }),
        ),
      ),
      h.div.class("rr-set-strip-scale").children(h.span("0% CP"), h.span(`${pctText(top)}% CP`)),
    );
};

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
const draftSaved = (draft: string | null, manualCpWatts: number | null): boolean => {
  if (draft === null) {
    return true;
  }
  const patch = manualCpPatch(draft);
  return patch !== null && patch.manualCpWatts === manualCpWatts;
};

/** Tells if the CP field holds a text that is not the saved manual CP. */
const manualCpChanged = (draft: string | null, manualCpWatts: number | null): boolean =>
  draft !== manualCpText(manualCpWatts) && !draftSaved(draft, manualCpWatts);

/** Tells if the editor holds boundaries or a CP that the settings do not hold. */
const isUnsaved = (
  model: { readonly draft: ZoneDraft; readonly manualCp: string | null },
  boundaries: ReadonlyArray<number>,
  manualCpWatts: number | null,
): boolean =>
  draftChanged(model.draft, boundaries) || manualCpChanged(model.manualCp, manualCpWatts);

/** The props of the editor that give the CP. */
interface CpProps {
  readonly cpMode: CpMode;
  readonly manualCpWatts: number | null;
  readonly fittedCp: number | null;
}

/** The step of a new choice of the CP. */
const chosenCp = (
  {
    userId,
    changeSeq,
    cpMode,
    manualCpWatts,
  }: CpProps & { readonly userId: string; readonly changeSeq: number },
  choices: Choices,
  patch: UpdateSettingsRequest,
) => chosen({ changeSeq, cpMode, manualCpWatts }, choices, writerOf(userId), patch);

/** The CP values that the editor shows ahead of their answer, or none when no choice is on its way. */
const stillPending = (
  { sending }: Choices,
  {
    pendingMode,
    pendingCp,
  }: { readonly pendingMode: CpMode | null; readonly pendingCp: number | null },
) => (sending.length === 0 ? { pendingMode: null, pendingCp: null } : { pendingMode, pendingCp });

/** The CP that the zones use, with a CP mode that is still on its way to the API. */
const currentCp = (pendingMode: CpMode | null, props: CpProps): number | null =>
  effectiveCp(
    { cpMode: pendingMode ?? props.cpMode, manualCpWatts: props.manualCpWatts },
    props.fittedCp,
  )?.watts ?? null;

/** The label of the CP readout: its source, or that there is no CP. */
const cpSourceText = (source: "manual" | "fitted" | null): string => {
  switch (source) {
    case "manual":
      return "CP (manual)";
    case "fitted":
      return "CP (auto-fit)";
    case null:
      return "CP (not fitted)";
  }
};

/** The manual CP field and its save button. */
const manualCpForm = (h: Html.H<ZonesMessage>, text: string) =>
  h.form
    .class("rr-set-manual")
    .attrs({ "aria-label": "Manual CP", novalidate: "" })
    .on("submit", () => ZonesMessage.SubmittedManualCp())
    .children(
      h.div.class("rr-set-field").children(
        h.label.class("rr-set-field-name").attr("for", "zones-manual-cp").children("Manual CP (W)"),
        h.span.class("rr-set-well").children(
          h.input
            .attrs({
              id: "zones-manual-cp",
              type: "number",
              inputmode: "numeric",
              min: "1",
              step: "1",
              name: "manualCp",
            })
            .value(text)
            .on("input", ({ value }) => ZonesMessage.UpdatedManualCp({ text: value })),
          h.span.attr("aria-hidden", "true").children("W"),
        ),
      ),
      h.button.attr("type", "submit").class("rr-set-btn").children("Save CP"),
    );

/** The CP of the zones: the readout of the effective CP, the CP mode, and the manual CP form. */
const cpPanel = (
  h: Html.H<ZonesMessage>,
  mode: CpMode,
  effective: EffectiveCp | null,
  manualText: string,
  manualSource: PowerSource | null,
) =>
  h.div.class("rr-set-cp").children(
    h.div
      .class("rr-set-cp-readout")
      .children(
        h.span.class("rr-set-cp-label").children(cpSourceText(effective?.source ?? null)),
        h.span
          .class("rr-set-cp-value")
          .children(
            h.b(effective === null ? "-" : numberText(effective.watts)),
            h.span("W"),
            effective?.source !== "manual" || manualSource === null
              ? null
              : h.span.class("rr-set-cp-source").children(POWER_SOURCE_NAMES[manualSource]),
          ),
      ),
    h.div.class("rr-set-cp-controls").children(
      segmented(
        h,
        "CP mode",
        [
          { label: "Auto-fit from CP", selected: mode === "auto", disabled: false },
          { label: "Manual lock", selected: mode === "manual", disabled: false },
        ],
        (index) => ZonesMessage.ChoseCpMode({ mode: index === 0 ? "auto" : "manual" }),
        "fit",
      ),
      mode === "manual" ? manualCpForm(h, manualText) : null,
    ),
  );

/**
 * The typed texts that the fields show. A text in watts holds only for the
 * CP at which the runner typed it. After a change of CP the fields show the
 * boundaries at the new CP, so the fields show what a save keeps.
 */
const visibleTexts = (
  model: {
    readonly texts: ReadonlyArray<string | null>;
    readonly textsCp: number | null;
    readonly unit: BoundaryUnit;
  },
  cp: number,
): ReadonlyArray<string | null> =>
  model.unit === "watts" && model.textsCp !== cp ? NO_TEXTS : model.texts;

/** The text of the manual CP field before the runner types: the saved manual CP, or empty. */
const manualCpText = (watts: number | null): string => (watts === null ? "" : String(watts));

/** A line under the CP or the zones: an alert for a failure, a status for a save. */
const notice = (h: Html.H<ZonesMessage>, role: "alert" | "status", text: string | null) =>
  text === null
    ? null
    : h.p
        .attr("role", role)
        .class(role === "alert" ? "rr-alert" : "rr-status", "rr-set-flush")
        .children(text);

/** The choice of the unit of the fields. Watts need a CP. */
const unitChoice = (h: Html.H<ZonesMessage>, unit: BoundaryUnit, cp: number | null) =>
  segmented(
    h,
    "Boundary unit",
    [
      { label: "% CP", selected: unit === "pct", disabled: false },
      { label: "W", selected: unit === "watts", disabled: cp === null },
    ],
    (index) => ZonesMessage.ChoseUnit({ unit: index === 0 ? "pct" : "watts" }),
    "fit",
  );

/** The state of the zone save: `Saving`, `Saved`, or the failure with a retry. */
const zoneSaveNotice = (h: Html.H<ZonesMessage>, save: ZoneSave, old: boolean) => {
  switch (save._tag) {
    case "Idle":
      return null;
    case "Saving":
      return notice(h, "status", "Saving");
    case "Saved":
      return notice(h, "status", "Saved");
    case "Failed":
      return h.div
        .class("rr-set-retry")
        .children(
          notice(h, "alert", `Not saved. ${save.reason}`),
          h.button
            .attr("type", "button")
            .class("rr-set-btn")
            .disabled(old)
            .on("click", ZonesMessage.Saved())
            .children("Retry"),
        );
  }
};

/** The actions of the zone form: reset to the defaults, discard the draft, and save it. */
const zoneActions = (h: Html.H<ZonesMessage>, changed: boolean, valid: boolean) =>
  h.div.class("rr-set-actions").children(
    h.button
      .attr("type", "button")
      .class("rr-set-textbtn")
      .on("click", ZonesMessage.ResetDefaults())
      .children("Reset to defaults"),
    h.div.class("rr-set-actions-end").children(
      h.button
        .attr("type", "button")
        .class("rr-set-btn")
        .disabled(!changed)
        .on("click", ZonesMessage.Discarded())
        .children("Discard"),
      h.button
        .attr("type", "submit")
        .class("rr-set-btn", "rr-set-btn-solid")
        .disabled(!valid || !changed)
        .children("Save zones"),
    ),
  );

/**
 * The power zones: the CP with its mode, and a table of the five zones in
 * which the runner types the four boundaries between them in percent of CP
 * or in watts. Each row shows the range in the other unit. The editor
 * checks that the boundaries ascend. The draft keeps each typed boundary in
 * percent of CP, so a change of the unit changes no boundary. A boundary that
 * the runner did not type follows the settings, also after a change in
 * another tab. A save of the boundaries keeps a boundary that
 * the runner typed after it. The CP mode and the manual CP save at once.
 * Each save goes through `PATCH /settings`. `old` tells that the CP is older than
 * its last read. A boundary in watts depends on the CP, so no save runs then.
 */
export const ZonesEditor = Html.component({
  name: "ZonesEditor",
  props: Schema.Struct({
    userId: Schema.String,
    cpMode: CpMode,
    manualCpWatts: Schema.NullOr(Schema.Finite),
    manualCpSource: Schema.NullOr(PowerSource),
    fittedCp: Schema.NullOr(Schema.Finite),
    boundaries: Boundaries,
    /** The number of the settings that hold these values. */
    changeSeq: Schema.Int,
    old: Schema.Boolean,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    draft: ZoneDraft,
    texts: Schema.Array(Schema.NullOr(Schema.String)),
    textsCp: Schema.NullOr(Schema.Finite),
    unit: Unit,
    zoneSave: ZoneSave,
    pendingMode: Schema.NullOr(CpMode),
    /** The manual CP that is still on its way to the API. */
    pendingCp: Schema.NullOr(Schema.Finite),
    manualCp: Schema.NullOr(Schema.String),
    cpFailure: Schema.NullOr(Schema.String),
    cpChoices: Choices,
  }),
  message: ZonesMessage,
  // After Back or Forward, no command waits for the answer of a save.
  restore: (model, { changeSeq }) => ({
    ...model,
    zoneSave: model.zoneSave._tag === "Saving" ? IDLE : model.zoneSave,
    pendingMode: null,
    pendingCp: null,
    cpChoices: abandoned(nextTo(model.cpChoices, changeSeq)),
  }),
})
  .make({
    init: () => ({
      draft: NO_DRAFT,
      texts: NO_TEXTS,
      textsCp: null,
      unit: "pct",
      zoneSave: IDLE,
      pendingMode: null,
      pendingCp: null,
      manualCp: null,
      cpFailure: null,
      cpChoices: NO_CHOICES,
    }),
    update: {
      ChoseUnit: ($, { unit }) => {
        const cp = currentCp($.model.pendingMode, $.props) ?? 0;
        if (unit === $.model.unit || (unit === "watts" && cp <= 0)) {
          return $.evolve({});
        }
        const values = draftBoundaries($.model.draft, $.props.boundaries);
        return $.evolve({
          unit,
          texts: Arr.map($.model.texts, (text, index) =>
            values[index] === null || values[index] === undefined ? text : null,
          ),
        });
      },
      EditedBoundary: ($, { index, text }) => {
        const cp = currentCp($.model.pendingMode, $.props) ?? 0;
        const pct = boundaryPct(text, $.model.unit, cp);
        return $.evolve({
          draft: Arr.map($.model.draft, (typed, at) => (at === index ? { pct } : typed)),
          texts: Arr.map(visibleTexts($.model, cp), (value, at) => (at === index ? text : value)),
          textsCp: cp,
          zoneSave: afterEdit($.model.zoneSave),
        });
      },
      ResetDefaults: ($) =>
        $.evolve({
          draft: Arr.map(DEFAULT_ZONE_BOUNDARIES_PCT, (pct) => ({ pct })),
          texts: NO_TEXTS,
          zoneSave: afterEdit($.model.zoneSave),
        }),
      Discarded: ($) =>
        $.evolve({ draft: NO_DRAFT, texts: NO_TEXTS, zoneSave: afterEdit($.model.zoneSave) }),
      Saved: ($) => {
        const boundaries = validBoundaries(draftBoundaries($.model.draft, $.props.boundaries));
        return canSave(boundaries, $.model.zoneSave, $.props.old)
          ? $.evolve({ zoneSave: { _tag: "Saving" as const } }).run(
              SaveZones.make({
                writer: writerOf($.props.userId),
                draft: $.model.draft,
                seen: $.props.boundaries,
              }),
            )
          : $.evolve({});
      },
      SavedZones: ($, { sent }) => {
        const isSent = Arr.map($.model.draft, (typed, index) => typed?.pct === sent[index]?.pct);
        return $.evolve({
          draft: Arr.map($.model.draft, (typed, index) => (isSent[index] === true ? null : typed)),
          texts: Arr.map($.model.texts, (text, index) => (isSent[index] === true ? null : text)),
          zoneSave: Arr.every(isSent, (is) => is) ? { _tag: "Saved" as const } : IDLE,
        });
      },
      StoppedZones: ($) => $.evolve({ zoneSave: IDLE }),
      FailedZones: ($, { reason }) => $.evolve({ zoneSave: { _tag: "Failed" as const, reason } }),
      ChoseCpMode: ($, { mode }) => {
        const { choices, starts } = chosenCp($.props, $.model.cpChoices, { cpMode: mode });
        return $.evolve({ pendingMode: mode, cpFailure: null, cpChoices: choices }).run(
          ...Arr.map(starts, (choice) => UpdateCp.make(choice)),
        );
      },
      UpdatedManualCp: ($, { text }) => $.evolve({ manualCp: text }),
      SubmittedManualCp: ($) => {
        if ($.model.manualCp === null) {
          return $.evolve({});
        }
        const patch = manualCpPatch($.model.manualCp);
        if (patch === null) {
          return $.evolve({ cpFailure: "Manual CP must be a positive number of watts." });
        }
        const { choices, starts } = chosenCp($.props, $.model.cpChoices, patch);
        return $.evolve({
          cpFailure: null,
          cpChoices: choices,
          pendingCp: patch.manualCpWatts ?? null,
        }).run(...Arr.map(starts, (choice) => UpdateCp.make(choice)));
      },
      SavedCp: ($, { document }) => {
        const { choices, starts } = afterStored($.model.cpChoices);
        return $.evolve({
          cpFailure: null,
          cpChoices: choices,
          ...stillPending(choices, $.model),
          manualCp: draftSaved($.model.manualCp, document.settings.manualCpWatts)
            ? null
            : $.model.manualCp,
        }).run(...Arr.map(starts, (choice) => UpdateCp.make(choice)));
      },
      FailedCp: ($, { reason }) => {
        const { choices, starts } = afterFailure(nextTo($.model.cpChoices, $.props.changeSeq));
        return $.evolve({
          cpFailure: reason,
          cpChoices: choices,
          ...stillPending(choices, $.model),
        }).run(...Arr.map(starts, (choice) => UpdateCp.make(choice)));
      },
    },
    view: (h, model) => {
      const mode = model.pendingMode ?? h.props.cpMode;
      const effective = effectiveCp(
        { cpMode: mode, manualCpWatts: h.props.manualCpWatts },
        h.props.fittedCp,
      );
      const cp = effective?.watts ?? null;
      const saved = h.props.boundaries;
      const values = draftBoundaries(model.draft, saved);
      const valid = validBoundaries(values);
      const rows = zoneRows(saved, values, visibleTexts(model, cp ?? 0), model.unit, cp ?? 0);
      const manualText = model.manualCp ?? manualCpText(h.props.manualCpWatts);
      return h.section
        .class("rr-set-card")
        .attr("aria-label", "Power zones")
        .children(
          h.div
            .class("rr-set-card-head")
            .children(settingsTitle(h, "Power zones"), unitChoice(h, model.unit, cp)),
          cpPanel(h, mode, effective, manualText, h.props.manualCpSource),
          notice(h, "alert", model.cpFailure),
          h.form
            .class("rr-set-zones")
            .attrs({ "aria-label": "Zone boundaries", novalidate: "" })
            .on("submit", () => ZonesMessage.Saved())
            .children(
              zoneTable(h, rows, model.unit, cp),
              zoneStrip(h, valid ?? saved),
              zoneSaveNotice(h, model.zoneSave, h.props.old),
              zoneActions(
                h,
                draftChanged(model.draft, saved),
                canSave(valid, model.zoneSave, h.props.old),
              ),
            ),
          unsavedChanges(h, h.props.shown && isUnsaved(model, saved, h.props.manualCpWatts)),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(UpdateCp.layer, SaveZones.layer)));

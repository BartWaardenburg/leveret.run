import {
  RunDetailDocument,
  RunSummary,
  RunSurface,
  RunTrimRange,
  UpdateRunRequest,
} from "@leveret/contract/Runs";
import type { Shoe } from "@leveret/contract/Shoes";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { clockText } from "../format.ts";
import { unsavedChanges } from "../leaveGuard.ts";
import {
  GetRun,
  LeveretClient,
  ListShoes,
  runExportHref,
  RunsTag,
  ShoesTag,
  shownValue,
  userQueryArgs,
  withAnswerLimit,
  writeFailureText,
} from "../leveret.ts";
import { asUser } from "../pageUser.ts";
import { AppRoute } from "../routes.ts";
import { FAMILY_NAMES, SURFACE_NAMES, shoeName } from "../runStats.ts";
import { ariaFlag, oldBanner } from "../view.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The fields of the edit form. An empty text clears its field. */
const RunForm = Schema.Struct({
  title: Schema.String,
  family: Schema.String,
  shoeId: Schema.String,
  effort: Schema.String,
  surface: Schema.String,
  note: Schema.String,
  isRace: Schema.Boolean,
});

type RunForm = typeof RunForm.Type;

/** The fields that the form holds as text. */
const RunField = Schema.Literals(["title", "family", "shoeId", "effort", "surface", "note"]);

/** The panel state: closed, the edit form, or the delete confirmation. */
const Panel = UiSchema.TaggedEnum({
  Closed: {},
  Editing: {},
  Saving: {},
  Confirming: {},
  Deleting: {},
});

const ControlsMessage = UiSchema.TaggedEnum({
  OpenedEditor: {},
  ClosedPanel: {},
  UpdatedField: { field: RunField, text: Schema.String },
  ToggledRace: { isRace: Schema.Boolean },
  SubmittedEdit: {},
  SavedRun: {},
  AskedDelete: {},
  ConfirmedDelete: {},
  DeletedRun: {},
  Failed: { reason: Schema.String },
  ClickedExport: {},
  ClickedRestore: {},
  RestoredRun: { document: RunDetailDocument },
  FailedRestore: { reason: Schema.String },
});

type ControlsMessage = typeof ControlsMessage.Type;

/** What the controls tell the review: the runner asked for the GPX file of the run. */
const ControlsEvents = UiSchema.TaggedEnum({ ExportedGpx: {} });

/** The message of a failed edit or delete: the reason that the panel shows. */
const failedWrite = (error: unknown): ControlsMessage =>
  ControlsMessage.Failed({ reason: writeFailureText(error) });

/** Saves the edited fields of a run with `PATCH /runs/:runId`. A changed shoe changes its mileage. */
class UpdateRun extends Command.Service<UpdateRun>()("leveret/UpdateRun", {
  args: { userId: Schema.String, runId: Schema.String, patch: UpdateRunRequest },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId, patch }) =>
        client.runs.update({ params: { runId }, payload: patch }).pipe(
          withAnswerLimit,
          Effect.match({
            onSuccess: () => ControlsMessage.SavedRun(),
            onFailure: failedWrite,
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes a run with `DELETE /runs/:runId`. */
class DeleteRun extends Command.Service<DeleteRun>()("leveret/DeleteRun", {
  args: { userId: Schema.String, runId: Schema.String },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId }) =>
        client.runs.remove({ params: { runId } }).pipe(
          Effect.match({
            onSuccess: () => ControlsMessage.DeletedRun(),
            onFailure: failedWrite,
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Restores the original recording of a trimmed run with
 * `POST /runs/:runId/restore` and writes the new detail into the cache.
 */
class RestoreRun extends Command.Service<RestoreRun>()("leveret/RestoreRun", {
  args: { userId: Schema.String, runId: Schema.String },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
  writes: (message, { userId, runId }) =>
    message._tag === "RestoredRun" ? [GetRun.set({ userId, runId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, runId }) =>
        client.runs.restore({ params: { runId } }).pipe(
          Effect.match({
            onSuccess: (document) => ControlsMessage.RestoredRun({ document }),
            onFailure: (error) =>
              ControlsMessage.FailedRestore({ reason: writeFailureText(error) }),
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The form of a run as it is now. */
const formOf = (run: RunSummary): RunForm => ({
  title: run.title ?? "",
  family: run.family ?? "",
  shoeId: run.shoeId ?? "",
  effort: run.effort === undefined ? "" : String(run.effort),
  surface: run.surface ?? "",
  note: run.note ?? "",
  isRace: run.isRace ?? false,
});

const isFamily = Schema.is(WorkoutFamily);
const isSurface = Schema.is(RunSurface);

/** The text of a field, or `null` when it is empty. */
const textOrNull = (text: string): string | null => {
  const trimmed = Str.trim(text);
  return trimmed === "" ? null : trimmed;
};

/** The effort of the form: 1 to 5, or `null` when empty or out of range. */
const effortOf = (text: string): number | null => {
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
};

/** The values of a form as the API stores them, with an empty text as `null`. */
const runValues = (form: RunForm) => ({
  title: textOrNull(form.title),
  family: isFamily(form.family) ? form.family : null,
  shoeId: textOrNull(form.shoeId),
  effort: effortOf(form.effort),
  surface: isSurface(form.surface) ? form.surface : null,
  note: textOrNull(form.note),
  isRace: form.isRace,
});

/**
 * The patch of an edit: only the fields that differ from the form as it
 * opened. Another tab can change the other fields while the form is open.
 */
export const runPatch = (form: RunForm, opened: RunForm): UpdateRunRequest => {
  const before = runValues(opened);
  const after = runValues(form);
  return Struct.pick(
    after,
    Arr.filter(
      [...RunField.literals, "isRace"] as const,
      (field) => after[field] !== before[field],
    ),
  );
};

/** One labelled select of the form with an empty option first. */
const selectField = (
  h: Html.H<ControlsMessage>,
  field: typeof RunField.Type,
  label: string,
  value: string,
  options: ReadonlyArray<readonly [string, string]>,
) =>
  h.div.class("rr-field").children(
    h.label.attr("for", `run-${field}`).children(label),
    h.select
      .class("rr-select")
      .attrs({ id: `run-${field}`, name: field })
      .on("change", ({ value: text }) => ControlsMessage.UpdatedField({ field, text }))
      .children(
        Arr.map([["", "None"] as const, ...options], ([optionValue, optionLabel]) =>
          h.option
            .key(optionValue)
            .attr("value", optionValue)
            .selected(optionValue === value)
            .children(optionLabel),
        ),
      ),
  );

/** The shoes that the picker offers: shoes in use, and the current shoe of the run. */
const shoeOptions = (
  shoes: ReadonlyArray<Shoe>,
  current: string,
): ReadonlyArray<readonly [string, string]> =>
  Arr.map(
    Arr.filter(shoes, (shoe) => shoe.retiredAt === null || shoe.id === current),
    (shoe) => [shoe.id, shoeName(shoe)] as const,
  );

/** The edit form of a run. */
const editForm = (
  h: Html.H<ControlsMessage>,
  form: RunForm,
  shoes: ReadonlyArray<Shoe>,
  saving: boolean,
  old: boolean,
) =>
  h.form
    .class("rr-card", "rr-form", "rr-rv-edit")
    .attrs({ "aria-label": "Edit run", novalidate: "" })
    .on("submit", () => ControlsMessage.SubmittedEdit())
    .children(
      h.h2.class("rr-rv-edit-title").children("Edit run"),
      h.label
        .class("rr-field")
        .style({ gridColumn: "1 / -1" })
        .children(
          "Title",
          h.input
            .class("rr-input")
            .attrs({ type: "text", name: "title", autocomplete: "off" })
            .value(form.title)
            .on("input", ({ value }) =>
              ControlsMessage.UpdatedField({ field: "title", text: value }),
            ),
        ),
      selectField(
        h,
        "family",
        "Family",
        form.family,
        Arr.map(WorkoutFamily.literals, (family) => [family, FAMILY_NAMES[family]] as const),
      ),
      selectField(h, "shoeId", "Shoe", form.shoeId, shoeOptions(shoes, form.shoeId)),
      selectField(
        h,
        "effort",
        "Effort",
        form.effort,
        Arr.map(Arr.range(1, 5), (level) => [String(level), `${level} of 5`] as const),
      ),
      selectField(
        h,
        "surface",
        "Surface",
        form.surface,
        Arr.map(RunSurface.literals, (surface) => [surface, SURFACE_NAMES[surface]] as const),
      ),
      h.label
        .class("rr-field")
        .style({ gridColumn: "1 / -1" })
        .children(
          "Note",
          h.textarea
            .class("rr-input", "rr-textarea")
            .attr("name", "note")
            .value(form.note)
            .on("input", ({ value }) =>
              ControlsMessage.UpdatedField({ field: "note", text: value }),
            ),
        ),
      h.label.class("rr-rv-race").children(
        h.input
          .attrs({ type: "checkbox", role: "switch", name: "isRace" })
          .checked(form.isRace)
          .on("change", ({ checked }) => ControlsMessage.ToggledRace({ isRace: checked })),
        "Race",
      ),
      h.div.class("rr-form-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .on("click", ControlsMessage.ClosedPanel())
          .children("Cancel"),
        h.button
          .attr("type", "submit")
          .class("rr-button")
          .disabled(saving || old)
          .children(saving ? "Saving" : "Save changes"),
      ),
    );

/** The delete confirmation of a run. */
const deleteConfirmation = (h: Html.H<ControlsMessage>, deleting: boolean, old: boolean) =>
  h.div
    .class("rr-confirm")
    .attrs({ role: "group", "aria-label": "Delete run" })
    .children(
      h.b("Delete this run and its samples?"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-danger", "rr-button-sm")
        .disabled(deleting || old)
        .on("click", ControlsMessage.ConfirmedDelete())
        .children(deleting ? "Deleting" : "Delete run"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", ControlsMessage.ClosedPanel())
        .children("Keep run"),
    );

type PanelTag = (typeof Panel.Type)["_tag"];

/** `true` while the edit form is open. */
const isEditing = (panel: PanelTag): boolean => panel === "Editing" || panel === "Saving";

/** What the head of the controls shows besides the panel. */
interface HeadView {
  readonly runId: string;
  readonly saved: boolean;
  readonly gpx: boolean;
}

/**
 * The trim state of a trimmed run: a badge with the kept range on the
 * original timeline and the Restore original button.
 */
const trimRow = (
  h: Html.H<ControlsMessage>,
  trim: RunTrimRange | null,
  restoring: boolean,
  old: boolean,
) =>
  h.div
    .class("rr-trim-row")
    .attrs({ role: "group", "aria-label": "Trim" })
    .children(
      h.span
        .class("rr-trim-badge")
        .attr("data-trim", trim === null ? undefined : `${trim.startSec}-${trim.endSec}`)
        .children(
          trim === null
            ? "Trimmed"
            : `Trimmed (${clockText(trim.startSec)}–${clockText(trim.endSec)})`,
        ),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(restoring || old)
        .on("click", ControlsMessage.ClickedRestore())
        .children(icon(h, "restore", 14), restoring ? "Restoring" : "Restore original"),
    );

/**
 * The buttons of the controls, and the status after a save. A run without
 * GPS has no GPX export. Every run has the export of its original recording.
 */
const controlsHead = (h: Html.H<ControlsMessage>, panel: PanelTag, view: HeadView) =>
  h.div.class("rr-rv-actions").children(
    h.div.class("rr-actions").children(
      h.button
        .attrs({ type: "button", "aria-expanded": ariaFlag(isEditing(panel)) })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on(
          "click",
          panel === "Editing" ? ControlsMessage.ClosedPanel() : ControlsMessage.OpenedEditor(),
        )
        .children(icon(h, "edit", 14), "Edit run"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", ControlsMessage.AskedDelete())
        .children(icon(h, "trash", 14), "Delete run"),
      view.gpx
        ? h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .on("click", ControlsMessage.ClickedExport())
            .children(icon(h, "route", 14), "Export GPX")
        : null,
      h.a
        .attrs({ href: runExportHref(view.runId), download: "" })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .children(icon(h, "download", 14), "Export original"),
    ),
    view.saved ? h.p.attr("role", "status").class("rr-status").children("Run saved.") : null,
  );

/** The open part of the controls: the edit form, the delete confirmation, or nothing. */
const panelBody = (
  h: Html.H<ControlsMessage>,
  panel: PanelTag,
  form: RunForm,
  shoes: ReadonlyArray<Shoe>,
  old: boolean,
) => {
  switch (panel) {
    case "Editing":
    case "Saving":
      return editForm(h, form, shoes, panel === "Saving", old);
    case "Confirming":
    case "Deleting":
      return deleteConfirmation(h, panel === "Deleting", old);
    case "Closed":
      return null;
  }
};

/**
 * The controls of a run review: an edit form for the title, family, shoe,
 * effort, surface, note and race mark, saved with `PATCH /runs/:runId`, a delete with
 * a confirmation that goes back to the runs list, the GPX export of a run
 * with a GPS track, which the review builds and downloads, the download of
 * the original recording, and the restore of a trimmed run.
 */
export const RunControls = Html.component({
  name: "RunControls",
  props: Schema.Struct({
    userId: Schema.String,
    run: RunSummary,
    old: Schema.Boolean,
    shown: Schema.Boolean,
    gpx: Schema.Boolean,
    trim: Schema.NullOr(RunTrimRange),
    canRestore: Schema.Boolean,
  }),
  model: Schema.Struct({
    panel: Panel,
    /** The values of the form when it opened. */
    opened: RunForm,
    form: RunForm,
    failure: Schema.NullOr(Schema.String),
    saved: Schema.Boolean,
    restoring: Schema.Boolean,
  }),
  message: ControlsMessage,
  events: ControlsEvents,
  queries: { shoes: { query: ListShoes, args: userQueryArgs } },
})
  .make({
    init: ({ props }) => ({
      panel: Panel.Closed(),
      opened: formOf(props.run),
      form: formOf(props.run),
      failure: null,
      saved: false,
      restoring: false,
    }),
    update: {
      OpenedEditor: ($) =>
        $.evolve({
          panel: Panel.Editing(),
          opened: formOf($.props.run),
          form: formOf($.props.run),
          failure: null,
          saved: false,
        }),
      ClosedPanel: ($) => $.evolve({ panel: Panel.Closed(), failure: null }),
      UpdatedField: ($, { field, text }) =>
        $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      ToggledRace: ($, { isRace }) => $.evolve({ form: (form) => ({ ...form, isRace }) }),
      SubmittedEdit: ($) => {
        if ($.model.panel._tag === "Saving") {
          return $.evolve({});
        }
        const patch = runPatch($.model.form, $.model.opened);
        return Struct.keys(patch).length === 0
          ? $.evolve({ panel: Panel.Closed(), failure: null })
          : $.evolve({ panel: Panel.Saving(), failure: null }).run(
              UpdateRun.make({ userId: $.props.userId, runId: $.props.run.id, patch }),
            );
      },
      SavedRun: ($) => $.evolve({ panel: Panel.Closed(), saved: true }),
      AskedDelete: ($) => $.evolve({ panel: Panel.Confirming(), failure: null, saved: false }),
      ConfirmedDelete: ($) =>
        $.model.panel._tag === "Deleting"
          ? $.evolve({})
          : $.evolve({ panel: Panel.Deleting() }).run(
              DeleteRun.make({ userId: $.props.userId, runId: $.props.run.id }),
            ),
      DeletedRun: ($) =>
        $.evolve({ panel: Panel.Closed() }).run(AppNavigation.Runs.push().pipe(Command.asNoop)),
      Failed: ($, { reason }) =>
        $.evolve({
          failure: reason,
          panel: $.model.panel._tag === "Deleting" ? Panel.Confirming() : Panel.Editing(),
        }),
      ClickedExport: ($) => $.evolve({}).emit(ControlsEvents.ExportedGpx()),
      ClickedRestore: ($) =>
        $.model.restoring
          ? $.evolve({})
          : $.evolve({ restoring: true, failure: null, saved: false }).run(
              RestoreRun.make({ userId: $.props.userId, runId: $.props.run.id }),
            ),
      RestoredRun: ($) => $.evolve({ restoring: false }),
      FailedRestore: ($, { reason }) => $.evolve({ restoring: false, failure: reason }),
    },
    view: (h, model) => {
      const shoes = shownValue(h.queries.shoes)?.shoes ?? [];
      return h.section
        .class("rr-run-controls")
        .attr("aria-label", "Run controls")
        .children(
          controlsHead(h, model.panel._tag, {
            runId: h.props.run.id,
            saved: model.saved,
            gpx: h.props.gpx,
          }),
          model.panel._tag === "Editing" ? oldBanner(h, [h.queries.shoes]) : null,
          h.props.canRestore ? trimRow(h, h.props.trim, model.restoring, h.props.old) : null,
          panelBody(h, model.panel._tag, model.form, shoes, h.props.old),
          model.failure === null
            ? null
            : h.p.attr("role", "alert").class("rr-alert").children(model.failure),
          unsavedChanges(
            h,
            h.props.shown &&
              (model.panel._tag === "Editing" || model.panel._tag === "Saving") &&
              Struct.keys(runPatch(model.form, model.opened)).length > 0,
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(ListShoes.layer, UpdateRun.layer, DeleteRun.layer, RestoreRun.layer),
    ),
  );

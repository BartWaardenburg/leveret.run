import { RunSummary, RunSurface, UpdateRunRequest } from "@leveret/contract/Runs";
import type { Shoe } from "@leveret/contract/Shoes";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  LeveretClient,
  ListShoes,
  RunsTag,
  ShoesTag,
  writeFailureText,
  userQueryArgs,
} from "../leveret.ts";
import { AppRoute } from "../routes.ts";
import { FAMILY_NAMES } from "../runStats.ts";
import { ariaFlag } from "../view.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The text fields of the edit form. An empty text clears the field. */
const RunForm = Schema.Struct({
  title: Schema.String,
  family: Schema.String,
  shoeId: Schema.String,
  effort: Schema.String,
  surface: Schema.String,
  note: Schema.String,
});

type RunForm = typeof RunForm.Type;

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
  SubmittedEdit: {},
  SavedRun: {},
  AskedDelete: {},
  ConfirmedDelete: {},
  DeletedRun: {},
  Failed: { reason: Schema.String },
  ClickedExport: {},
});

type ControlsMessage = typeof ControlsMessage.Type;

/** What the controls tell the review: the runner asked for the GPX file of the run. */
const ControlsEvents = UiSchema.TaggedEnum({ ExportedGpx: {} });

/** Saves the edited fields of a run with `PATCH /runs/:runId`. A changed shoe changes its mileage. */
class UpdateRun extends Command.Service<UpdateRun>()("leveret/UpdateRun", {
  args: { runId: Schema.String, patch: UpdateRunRequest },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ runId, patch }) =>
        client.runs.update({ params: { runId }, payload: patch }).pipe(
          Effect.match({
            onSuccess: () => ControlsMessage.SavedRun(),
            onFailure: (error) => ControlsMessage.Failed({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Deletes a run with `DELETE /runs/:runId`. */
class DeleteRun extends Command.Service<DeleteRun>()("leveret/DeleteRun", {
  args: { runId: Schema.String },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ runId }) =>
        client.runs.remove({ params: { runId } }).pipe(
          Effect.match({
            onSuccess: () => ControlsMessage.DeletedRun(),
            onFailure: (error) => ControlsMessage.Failed({ reason: writeFailureText(error) }),
          }),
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

/** The patch of a filled form: every field, with an empty text as `null`. */
export const runPatch = (form: RunForm): UpdateRunRequest => ({
  title: textOrNull(form.title),
  family: isFamily(form.family) ? form.family : null,
  shoeId: textOrNull(form.shoeId),
  effort: effortOf(form.effort),
  surface: isSurface(form.surface) ? form.surface : null,
  note: textOrNull(form.note),
});

/** The name of each surface. */
const SURFACE_NAMES: Readonly<Record<RunSurface, string>> = {
  road: "Road",
  trail: "Trail",
  track: "Track",
  treadmill: "Treadmill",
  mixed: "Mixed",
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
    (shoe) => [shoe.id, shoe.customName ?? `${shoe.brand} ${shoe.model}`] as const,
  );

/** The edit form of a run. */
const editForm = (
  h: Html.H<ControlsMessage>,
  form: RunForm,
  shoes: ReadonlyArray<Shoe>,
  saving: boolean,
) =>
  h.form
    .class("rr-form")
    .attrs({ "aria-label": "Edit run", novalidate: "" })
    .on("submit", () => ControlsMessage.SubmittedEdit())
    .children(
      h.label.class("rr-field").children(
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
      h.div.class("rr-form-actions").children(
        h.button
          .attr("type", "submit")
          .class("rr-button")
          .disabled(saving)
          .children(saving ? "Saving" : "Save run"),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .on("click", ControlsMessage.ClosedPanel())
          .children("Cancel"),
      ),
    );

/** The delete confirmation of a run. */
const deleteConfirmation = (h: Html.H<ControlsMessage>, deleting: boolean) =>
  h.div
    .class("rr-confirm")
    .attrs({ role: "group", "aria-label": "Delete run" })
    .children(
      h.b("Delete this run and its samples?"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-danger", "rr-button-sm")
        .disabled(deleting)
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

/** The buttons of the controls, and the status after a save. A run without GPS has no export. */
const controlsHead = (h: Html.H<ControlsMessage>, panel: PanelTag, saved: boolean, gpx: boolean) =>
  h.div
    .class("rr-card-head")
    .style({ margin: "0" })
    .children(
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
        gpx
          ? h.button
              .attr("type", "button")
              .class("rr-button", "rr-button-quiet", "rr-button-sm")
              .on("click", ControlsMessage.ClickedExport())
              .children(icon(h, "route", 14), "Export GPX")
          : null,
      ),
      saved
        ? h.p
            .attr("role", "status")
            .class("rr-status")
            .style({ margin: "0" })
            .children("Run saved.")
        : null,
    );

/** The open part of the controls: the edit form, the delete confirmation, or nothing. */
const panelBody = (
  h: Html.H<ControlsMessage>,
  panel: PanelTag,
  form: RunForm,
  shoes: ReadonlyArray<Shoe>,
) => {
  switch (panel) {
    case "Editing":
    case "Saving":
      return editForm(h, form, shoes, panel === "Saving");
    case "Confirming":
    case "Deleting":
      return deleteConfirmation(h, panel === "Deleting");
    case "Closed":
      return null;
  }
};

/**
 * The controls of a run review: an edit form for the title, family, shoe,
 * effort, surface and note, saved with `PATCH /runs/:runId`, and a delete
 * with a confirmation that goes back to the runs list, and the GPX export
 * of a run with a GPS track, which the review builds and downloads.
 */
export const RunControls = Html.component({
  name: "RunControls",
  props: Schema.Struct({ userId: Schema.String, run: RunSummary, gpx: Schema.Boolean }),
  model: Schema.Struct({
    panel: Panel,
    form: RunForm,
    failure: Schema.NullOr(Schema.String),
    saved: Schema.Boolean,
  }),
  message: ControlsMessage,
  events: ControlsEvents,
  queries: { shoes: { query: ListShoes, args: userQueryArgs } },
})
  .make({
    init: ({ props }) => ({
      panel: Panel.Closed(),
      form: formOf(props.run),
      failure: null,
      saved: false,
    }),
    update: {
      OpenedEditor: ($) =>
        $.evolve({
          panel: Panel.Editing(),
          form: formOf($.props.run),
          failure: null,
          saved: false,
        }),
      ClosedPanel: ($) => $.evolve({ panel: Panel.Closed(), failure: null }),
      UpdatedField: ($, { field, text }) =>
        $.evolve({ form: (form) => ({ ...form, [field]: text }) }),
      SubmittedEdit: ($) =>
        $.model.panel._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ panel: Panel.Saving(), failure: null }).run(
              UpdateRun.make({ runId: $.props.run.id, patch: runPatch($.model.form) }),
            ),
      SavedRun: ($) => $.evolve({ panel: Panel.Closed(), saved: true }),
      AskedDelete: ($) => $.evolve({ panel: Panel.Confirming(), failure: null, saved: false }),
      ConfirmedDelete: ($) =>
        $.model.panel._tag === "Deleting"
          ? $.evolve({})
          : $.evolve({ panel: Panel.Deleting() }).run(DeleteRun.make({ runId: $.props.run.id })),
      DeletedRun: ($) =>
        $.evolve({ panel: Panel.Closed() }).run(AppNavigation.Runs.push().pipe(Command.asNoop)),
      Failed: ($, { reason }) =>
        $.evolve({
          failure: reason,
          panel: $.model.panel._tag === "Deleting" ? Panel.Confirming() : Panel.Editing(),
        }),
      ClickedExport: ($) => $.evolve({}).emit(ControlsEvents.ExportedGpx()),
    },
    view: (h, model) => {
      const shoes = AsyncResult.isSuccess(h.queries.shoes) ? h.queries.shoes.value.shoes : [];
      return h.section
        .class("rr-card", "rr-card-pad", "rr-run-controls")
        .attr("aria-label", "Run controls")
        .children(
          controlsHead(h, model.panel._tag, model.saved, h.props.gpx),
          panelBody(h, model.panel._tag, model.form, shoes),
          model.failure === null
            ? null
            : h.p
                .attr("role", "alert")
                .class("rr-alert")
                .style({ margin: "0" })
                .children(model.failure),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ListShoes.layer, UpdateRun.layer, DeleteRun.layer)));

import {
  RUN_TRASH_DAYS,
  RunDetailDocument,
  RunPowerSource,
  RunSummary,
  RunSurface,
  type RunTrimRange,
  UpdateRunRequest,
} from "@leveret/contract/Runs";
import type { Shoe } from "@leveret/contract/Shoes";
import { WorkoutFamily } from "@leveret/contract/Workout";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { focusWhenLost } from "../focus.ts";
import { clockText, MISSING } from "../format.ts";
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
} from "../leveret.ts";
import { compareTable } from "../compareTable.ts";
import { Writer } from "../pageUser.ts";
import { RangeBase, rangeRefusal, saveRange } from "../rangeWrite.ts";
import { RUN_CHANGE_TAGS } from "../runTrash.ts";
import { NO_ANSWER, send, writerOf } from "../write.ts";
import { AppRoute } from "../routes.ts";
import { FAMILY_NAMES, POWER_SOURCE_NAMES, SURFACE_NAMES, shoeName } from "../runStats.ts";
import { ariaFlag, oldBanner } from "../view.ts";
import { DeleteEffect } from "./review/DeleteEffect.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The race mark of the form: the goal race decides, or the runner. */
const RaceChoice = Schema.Literals(["automatic", "yes", "no"]);

type RaceChoice = typeof RaceChoice.Type;

const RACE_NAMES: Readonly<Record<RaceChoice, string>> = {
  automatic: "Automatic",
  yes: "Yes",
  no: "No",
};

/** The fields of the edit form. An empty text clears its field. */
const RunForm = Schema.Struct({
  title: Schema.String,
  family: Schema.String,
  shoeId: Schema.String,
  effort: Schema.String,
  surface: Schema.String,
  powerSource: Schema.String,
  note: Schema.String,
  race: RaceChoice,
});

type RunForm = typeof RunForm.Type;

/** The fields that the form holds as text. */
const RunField = Schema.Literals([
  "title",
  "family",
  "shoeId",
  "effort",
  "surface",
  "powerSource",
  "note",
]);

/** The race choice of a run as the form shows it. */
const raceChoiceOf = ({ isRace, raceMark }: RunSummary): RaceChoice =>
  raceMark === "automatic" ? "automatic" : isRace === true ? "yes" : "no";

/** The form of a run as it is now. */
const formOf = (run: RunSummary): RunForm => ({
  title: run.title ?? "",
  family: run.family ?? "",
  shoeId: run.shoeId ?? "",
  effort: run.effort === undefined ? "" : String(run.effort),
  surface: run.surface ?? "",
  powerSource: run.powerSource ?? "unknown",
  note: run.note ?? "",
  race: raceChoiceOf(run),
});

const isFamily = Schema.is(WorkoutFamily);
const isSurface = Schema.is(RunSurface);
const isPowerSource = Schema.is(RunPowerSource);
const isRaceChoice = Schema.is(RaceChoice);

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
  powerSource: isPowerSource(form.powerSource) ? form.powerSource : "unknown",
  note: textOrNull(form.note),
  race: form.race,
});

/** The fields of the form, in its order, with their names. */
const EDIT_FIELDS = [
  ["title", "Title"],
  ["family", "Family"],
  ["shoeId", "Shoe"],
  ["effort", "Effort"],
  ["surface", "Surface"],
  ["powerSource", "Power source"],
  ["note", "Note"],
  ["race", "Race"],
] as const;

type EditField = (typeof EDIT_FIELDS)[number][0];

/** The fields in which two forms store another value. */
const differingFields = (left: RunForm, right: RunForm): ReadonlyArray<EditField> => {
  const before = runValues(left);
  const after = runValues(right);
  return Arr.filter(
    Arr.map(EDIT_FIELDS, ([field]) => field),
    (field) => before[field] !== after[field],
  );
};

/**
 * The patch of an edit: only the fields that differ from the form as it
 * opened. Another tab can change the other fields while the form is open.
 */
export const runPatch = (form: RunForm, opened: RunForm): UpdateRunRequest => {
  const fields = differingFields(opened, form);
  const { race, ...values } = runValues(form);
  return {
    ...Struct.pick(
      values,
      Arr.filter(fields, (field) => field !== "race"),
    ),
    ...(Arr.contains(fields, "race") ? racePatch(race) : {}),
  };
};

const racePatch = (race: RaceChoice): UpdateRunRequest =>
  race === "automatic" ? { raceMark: "automatic" } : { isRace: race === "yes" };

/** An edit of a run: the values and the change number that the form opened with, and the form. */
const RunEdit = Schema.Struct({
  opened: RunForm,
  /** The `changeSeq` of the run of `opened`. */
  base: Schema.Int,
  form: RunForm,
});

type RunEdit = typeof RunEdit.Type;

/** The edited fields that a newer run does not hold yet. */
const missingFields = ({ opened, form }: RunEdit, newer: RunSummary): ReadonlyArray<EditField> =>
  Arr.intersection(differingFields(opened, form), differingFields(formOf(newer), form));

/** The edited fields that another device changed to a third value. */
const contestedFields = (edit: RunEdit, newer: RunSummary): ReadonlyArray<EditField> =>
  Arr.intersection(missingFields(edit, newer), differingFields(edit.opened, formOf(newer)));

/** The edit on top of a newer run: it keeps the values of the runner in `fields`. */
const onNewerRun = (
  { form }: RunEdit,
  newer: RunSummary,
  fields: ReadonlyArray<EditField>,
): RunEdit => ({
  opened: formOf(newer),
  base: newer.changeSeq,
  form: { ...formOf(newer), ...Struct.pick(form, fields) },
});

/** The panel state: closed, the edit form, or the delete confirmation. */
const Panel = UiSchema.TaggedEnum({
  Closed: {},
  Editing: {},
  Saving: {},
  /** Another device changed an edited field first. The runner chooses. */
  Conflicted: { newer: RunSummary },
  Confirming: {},
  Deleting: {},
});

const ControlsMessage = UiSchema.TaggedEnum({
  OpenedEditor: {},
  ClosedPanel: {},
  UpdatedField: { field: RunField, text: Schema.String },
  ChoseRace: { race: RaceChoice },
  SubmittedEdit: {},
  SavedRun: { run: RunSummary },
  ConflictedRun: { newer: RunSummary },
  TookNewer: {},
  KeptMine: {},
  AskedDelete: {},
  ConfirmedDelete: {},
  /** `changeSeq` is the number of the delete, or `null` for a run that is gone for good. */
  DeletedRun: { changeSeq: Schema.NullOr(Schema.Int) },
  Failed: { reason: Schema.String },
  ClickedExport: {},
  ClickedRestore: {},
  RestoredRun: { document: RunDetailDocument },
  FailedRestore: { reason: Schema.String },
});

type ControlsMessage = typeof ControlsMessage.Type;

/**
 * What the controls tell the review: the runner asked for the GPX file, or a
 * save gave a newer run. That is the stored run, or the run of a conflict.
 */
const ControlsEvents = UiSchema.TaggedEnum({ ExportedGpx: {}, ReceivedRun: { run: RunSummary } });

/**
 * Saves the edited fields of a run with `PATCH /runs/:runId`, from the
 * change number that the form opened with. The number also goes up without an
 * edit, so a conflict first reads the run again. The edit then goes again by
 * itself while no other device changed an edited field.
 */
class UpdateRun extends Command.Service<UpdateRun>()("leveret/UpdateRun", {
  args: { writer: Writer, runId: Schema.String, edit: RunEdit },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, runId, edit }) => {
        const patch = runPatch(edit.form, edit.opened);
        const save = (baseChangeSeq: number) =>
          Effect.map(
            client.runs.update({ params: { runId }, payload: { ...patch, baseChangeSeq } }),
            ({ run }) => ControlsMessage.SavedRun({ run }),
          );
        const saveAgain = Effect.gen(function* () {
          const { run } = yield* client.runs.detail({ params: { runId } });
          if (missingFields(edit, run).length === 0) {
            return ControlsMessage.SavedRun({ run });
          }
          return contestedFields(edit, run).length === 0
            ? yield* save(run.changeSeq)
            : ControlsMessage.ConflictedRun({ newer: run });
        });
        return send(
          writer,
          save(edit.base).pipe(
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
            Effect.catchTag("@leveret/contract/ConflictError", () => saveAgain),
          ),
          {
            stored: (message) => message,
            refused: (reason) => ControlsMessage.Failed({ reason }),
          },
        );
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Moves a run to Trash with `DELETE /runs/:runId`, from the change number that the runner saw. */
class DeleteRun extends Command.Service<DeleteRun>()("leveret/DeleteRun", {
  args: { writer: Writer, runId: Schema.String, baseChangeSeq: Schema.Int },
  success: ControlsMessage,
  invalidates: () => RUN_CHANGE_TAGS,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, runId, baseChangeSeq }) =>
        send(writer, client.runs.remove({ params: { runId }, query: { baseChangeSeq } }), {
          stored: ({ changeSeq }) => ControlsMessage.DeletedRun({ changeSeq }),
          missing: () => ControlsMessage.DeletedRun({ changeSeq: null }),
          refused: (reason) => ControlsMessage.Failed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Restores the original recording of a trimmed run with
 * `POST /runs/:runId/restore` and writes the new detail into the cache.
 */
class RestoreRun extends Command.Service<RestoreRun>()("leveret/RestoreRun", {
  args: { writer: Writer, runId: Schema.String, seen: RangeBase },
  success: ControlsMessage,
  invalidates: () => [RunsTag, ShoesTag],
  writes: (message, { writer: { userId }, runId }) =>
    message._tag === "RestoredRun" ? [GetRun.set({ userId, runId }, message.document)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, runId, seen }) =>
        send(
          writer,
          saveRange(client.runs.detail({ params: { runId } }), seen, null, (baseChangeSeq) =>
            client.runs.restore({ params: { runId }, query: { baseChangeSeq } }),
          ),
          {
            stored: (document) => ControlsMessage.RestoredRun({ document }),
            refused: (reason, error) =>
              ControlsMessage.FailedRestore({ reason: rangeRefusal(reason, error) }),
          },
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The option that clears a field. */
const NO_CHOICE = ["", "None"] as const;

/** One labelled select of the form. */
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
        Arr.map(options, ([optionValue, optionLabel]) =>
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
      selectField(h, "family", "Family", form.family, [
        NO_CHOICE,
        ...Arr.map(WorkoutFamily.literals, (family) => [family, FAMILY_NAMES[family]] as const),
      ]),
      selectField(h, "shoeId", "Shoe", form.shoeId, [
        NO_CHOICE,
        ...shoeOptions(shoes, form.shoeId),
      ]),
      selectField(h, "effort", "Effort", form.effort, [
        NO_CHOICE,
        ...Arr.map(Arr.range(1, 5), (level) => [String(level), `${level} of 5`] as const),
      ]),
      selectField(h, "surface", "Surface", form.surface, [
        NO_CHOICE,
        ...Arr.map(RunSurface.literals, (surface) => [surface, SURFACE_NAMES[surface]] as const),
      ]),
      selectField(
        h,
        "powerSource",
        "Power source",
        form.powerSource,
        Arr.map(RunPowerSource.literals, (source) => [source, POWER_SOURCE_NAMES[source]] as const),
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
      h.div.class("rr-field").children(
        h.label.attr("for", "run-race").children("Race"),
        h.select
          .class("rr-select")
          .attrs({ id: "run-race", name: "race" })
          .on("change", ({ value }) =>
            isRaceChoice(value) ? ControlsMessage.ChoseRace({ race: value }) : undefined,
          )
          .children(
            Arr.map(RaceChoice.literals, (race) =>
              h.option
                .key(race)
                .attr("value", race)
                .selected(race === form.race)
                .children(RACE_NAMES[race]),
            ),
          ),
      ),
      h.div.class("rr-form-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet")
          .disabled(saving)
          .on("click", ControlsMessage.ClosedPanel())
          .children("Cancel"),
        h.button
          .attr("type", "submit")
          .class("rr-button")
          .disabled(saving || old)
          .children(saving ? "Saving" : "Save changes"),
      ),
    );

/** What the delete confirmation shows: the run, and the state of the delete. */
interface DeleteView {
  readonly userId: string;
  readonly run: RunSummary;
  readonly deleting: boolean;
  readonly old: boolean;
}

/** The delete confirmation of a run, with the values that the delete changes. */
const deleteConfirmation = (
  h: Html.H<ControlsMessage>,
  { userId, run, deleting, old }: DeleteView,
) =>
  h.div
    .class("rr-card", "rr-delete")
    .attrs({ role: "group", "aria-label": "Delete run" })
    .children(
      h.p.children(`Moves to Trash for ${RUN_TRASH_DAYS} days, then removed for good.`),
      DeleteEffect(h, {
        key: `delete-effect-${run.id}`,
        props: {
          userId,
          runId: run.id,
          shoeDistanceM: run.shoeId === undefined ? null : run.distanceM,
        },
      }),
      h.div.class("rr-dialog-actions").children(
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-quiet", "rr-button-sm")
          .disabled(deleting)
          .on("click", ControlsMessage.ClosedPanel())
          .children("Keep run"),
        h.button
          .attr("type", "button")
          .class("rr-button", "rr-button-danger", "rr-button-sm")
          .disabled(deleting || old)
          .on("click", ControlsMessage.ConfirmedDelete())
          .children(deleting ? "Deleting" : "Delete run"),
      ),
    );

type PanelTag = (typeof Panel.Type)["_tag"];

/** `true` while the edit form is open. */
const isEditing = (panel: PanelTag): boolean =>
  panel === "Editing" || panel === "Saving" || panel === "Conflicted";

/** `true` while a save or a delete waits for its answer. It cannot stop, so its panel stays open. */
const isWaiting = (panel: PanelTag): boolean => panel === "Saving" || panel === "Deleting";

/** What the head of the controls shows besides the panel. */
interface HeadView {
  readonly userId: string;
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

/** The button that opens the edit form, so a closed form gives the focus back. */
const EDIT_RUN_REF = Html.ref("EditRun", "button");

/**
 * The buttons of the controls, and the status after a save. A run without
 * GPS has no GPX export. Every run has the export of its original recording.
 */
const controlsHead = (h: Html.H<ControlsMessage>, panel: PanelTag, view: HeadView) =>
  h.div.class("rr-rv-actions").children(
    h.div.class("rr-actions").children(
      h.button
        .ref(EDIT_RUN_REF)
        .attrs({ type: "button", "aria-expanded": ariaFlag(isEditing(panel)) })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(isWaiting(panel))
        .on(
          "click",
          panel === "Editing" ? ControlsMessage.ClosedPanel() : ControlsMessage.OpenedEditor(),
        )
        .children(icon(h, "edit", 14), "Edit run"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(isWaiting(panel))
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
        .attrs({ href: runExportHref(view.runId, view.userId), download: "" })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .children(icon(h, "download", 14), "Export original"),
    ),
    view.saved ? h.p.attr("role", "status").class("rr-status").children("Run saved.") : null,
  );

/** The two versions of a run, so a conflict can take the focus. */
const VERSIONS_REF = Html.ref("RunVersions", "section");

/** The text of a value that a run can miss. */
const orMissing = (text: string | null | undefined): string => text ?? MISSING;

/** The text of each value of a form as the API stores it. */
const fieldTexts = (
  form: RunForm,
  shoes: ReadonlyArray<Shoe>,
): Readonly<Record<EditField, string>> => {
  const { family, surface, effort, shoeId, title, note, race, powerSource } = runValues(form);
  const shoe = Option.map(
    Arr.findFirst(shoes, ({ id }) => id === shoeId),
    shoeName,
  );
  return {
    title: orMissing(title),
    family: orMissing(family === null ? null : FAMILY_NAMES[family]),
    shoeId: orMissing(Option.getOrNull(shoe)),
    effort: orMissing(effort === null ? null : `${effort} of 5`),
    surface: orMissing(surface === null ? null : SURFACE_NAMES[surface]),
    powerSource: POWER_SOURCE_NAMES[powerSource],
    note: orMissing(note),
    race: RACE_NAMES[race],
  };
};

/** The fields that both the runner and another device changed, and the choice between them. */
const versionsCard = (
  h: Html.H<ControlsMessage>,
  edit: RunEdit,
  newer: RunSummary,
  shoes: ReadonlyArray<Shoe>,
) => {
  const contested = contestedFields(edit, newer);
  const mine = fieldTexts(edit.form, shoes);
  const theirs = fieldTexts(formOf(newer), shoes);
  return h.section
    .ref(VERSIONS_REF)
    .class("rr-card", "rr-form", "rr-rv-edit")
    .attrs({ "aria-label": "Changed elsewhere", tabindex: "-1" })
    .children(
      h.h2.class("rr-rv-edit-title").children("Changed elsewhere"),
      h.div.style({ gridColumn: "1 / -1" }).children(
        compareTable(h, {
          label: "Run versions",
          columns: ["Field", "Yours", "Newer"],
          strong: [0, 1],
          text: [0, 1],
          rows: Arr.map(
            Arr.filter(EDIT_FIELDS, ([field]) => Arr.contains(contested, field)),
            ([field, name]) => ({
              key: field,
              name,
              cells: [mine[field], theirs[field]],
            }),
          ),
        }),
      ),
      h.div
        .class("rr-form-actions")
        .children(
          h.button
            .attr("type", "button")
            .class("rr-button", "rr-button-quiet")
            .on("click", ControlsMessage.TookNewer())
            .children("Use newer values"),
          h.button
            .attr("type", "button")
            .class("rr-button")
            .on("click", ControlsMessage.KeptMine())
            .children("Use my change"),
        ),
    );
};

const ControlsModel = Schema.Struct({
  panel: Panel,
  edit: RunEdit,
  failure: Schema.NullOr(Schema.String),
  saved: Schema.Boolean,
  restoring: Schema.Boolean,
});

type ControlsModel = typeof ControlsModel.Type;

/** The run of the controls and its user. */
interface RunKey {
  readonly userId: string;
  readonly runId: string;
}

/** An edit that changes nothing yet. */
const editOf = (run: RunSummary): RunEdit => ({
  opened: formOf(run),
  base: run.changeSeq,
  form: formOf(run),
});

/** The controls that the history keeps: no command waits for an answer after Back or Forward. */
const keptControls = (model: ControlsModel): ControlsModel => {
  const { panel, restoring } = model;
  if (panel._tag !== "Saving" && panel._tag !== "Deleting" && !restoring) {
    return model;
  }
  return {
    ...model,
    panel:
      panel._tag === "Saving"
        ? Panel.Editing()
        : panel._tag === "Deleting"
          ? Panel.Confirming()
          : panel,
    restoring: false,
    failure: NO_ANSWER,
  };
};

/** The open part of the controls: the edit form, a conflict, the delete confirmation, or nothing. */
const panelBody = (
  h: Html.H<ControlsMessage>,
  { panel, edit }: ControlsModel,
  shoes: ReadonlyArray<Shoe>,
  { userId, run, old }: Omit<DeleteView, "deleting">,
) => {
  switch (panel._tag) {
    case "Editing":
    case "Saving":
      return editForm(h, edit.form, shoes, panel._tag === "Saving", old);
    case "Conflicted":
      return versionsCard(h, edit, panel.newer, shoes);
    case "Confirming":
    case "Deleting":
      return deleteConfirmation(h, { userId, run, deleting: panel._tag === "Deleting", old });
    case "Closed":
      return null;
  }
};

type ControlsStep<L> = Component.Step<
  ControlsModel,
  ControlsMessage,
  typeof ControlsEvents.Type,
  never,
  L
>;

/** The step that sends an edit, or closes the form when nothing is left to change. */
const saveEdit = <L>($: ControlsStep<L>, { userId, runId }: RunKey, edit: RunEdit) =>
  differingFields(edit.opened, edit.form).length === 0
    ? $.evolve({ panel: () => Panel.Closed(), edit: () => edit, failure: null }).run(
        HtmlCommand.focus(EDIT_RUN_REF, () => Component.noop),
      )
    : $.evolve({ panel: () => Panel.Saving(), edit: () => edit, failure: null }).run(
        UpdateRun.make({ writer: writerOf(userId), runId, edit }),
      );

/**
 * The controls of a run review: an edit form for the title, family, shoe,
 * effort, surface, power source, note and race mark, saved with `PATCH /runs/:runId`, a delete with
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
    range: RangeBase,
    canRestore: Schema.Boolean,
  }),
  model: ControlsModel,
  message: ControlsMessage,
  restore: keptControls,
  events: ControlsEvents,
  queries: { shoes: { query: ListShoes, args: userQueryArgs } },
})
  .make({
    init: ({ props }) => ({
      panel: Panel.Closed(),
      edit: editOf(props.run),
      failure: null,
      saved: false,
      restoring: false,
    }),
    update: {
      OpenedEditor: ($) =>
        isWaiting($.model.panel._tag)
          ? $.evolve({})
          : $.evolve({
              panel: Panel.Editing(),
              edit: editOf($.props.run),
              failure: null,
              saved: false,
            }),
      ClosedPanel: ($) =>
        isWaiting($.model.panel._tag)
          ? $.evolve({})
          : $.evolve({ panel: Panel.Closed(), failure: null }).run(
              HtmlCommand.focus(EDIT_RUN_REF, () => Component.noop),
            ),
      UpdatedField: ($, { field, text }) =>
        $.model.panel._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ edit: (edit) => ({ ...edit, form: { ...edit.form, [field]: text } }) }),
      ChoseRace: ($, { race }) =>
        $.model.panel._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ edit: (edit) => ({ ...edit, form: { ...edit.form, race } }) }),
      SubmittedEdit: ($) =>
        $.model.panel._tag === "Editing"
          ? saveEdit($, { userId: $.props.userId, runId: $.props.run.id }, $.model.edit)
          : $.evolve({}),
      SavedRun: ($, { run }) =>
        $.evolve({ panel: Panel.Closed(), saved: true })
          .run(focusWhenLost(EDIT_RUN_REF))
          .emit(ControlsEvents.ReceivedRun({ run })),
      ConflictedRun: ($, { newer }) =>
        $.evolve({ panel: Panel.Conflicted({ newer }) })
          .run(focusWhenLost(VERSIONS_REF))
          .emit(ControlsEvents.ReceivedRun({ run: newer })),
      TookNewer: ($) => {
        const { panel, edit } = $.model;
        if (panel._tag !== "Conflicted") {
          return $.evolve({});
        }
        const contested = contestedFields(edit, panel.newer);
        const mine = Arr.difference(missingFields(edit, panel.newer), contested);
        return saveEdit(
          $,
          { userId: $.props.userId, runId: $.props.run.id },
          onNewerRun(edit, panel.newer, mine),
        );
      },
      KeptMine: ($) => {
        const { panel, edit } = $.model;
        return panel._tag === "Conflicted"
          ? saveEdit(
              $,
              { userId: $.props.userId, runId: $.props.run.id },
              onNewerRun(edit, panel.newer, missingFields(edit, panel.newer)),
            )
          : $.evolve({});
      },
      AskedDelete: ($) =>
        isWaiting($.model.panel._tag)
          ? $.evolve({})
          : $.evolve({ panel: Panel.Confirming(), failure: null, saved: false }),
      ConfirmedDelete: ($) =>
        $.model.panel._tag === "Deleting"
          ? $.evolve({})
          : $.evolve({ panel: Panel.Deleting() }).run(
              DeleteRun.make({
                writer: writerOf($.props.userId),
                runId: $.props.run.id,
                baseChangeSeq: $.props.run.changeSeq,
              }),
            ),
      DeletedRun: ($, { changeSeq }) =>
        $.evolve({ panel: Panel.Closed() }).run(
          AppNavigation.Runs.push({
            search: changeSeq === null ? {} : { deleted: $.props.run.id, change: changeSeq },
          }).pipe(Command.asNoop),
        ),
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
              RestoreRun.make({
                writer: writerOf($.props.userId),
                runId: $.props.run.id,
                seen: $.props.range,
              }),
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
            userId: h.props.userId,
            runId: h.props.run.id,
            saved: model.saved,
            gpx: h.props.gpx,
          }),
          model.panel._tag === "Editing" ? oldBanner(h, [h.queries.shoes]) : null,
          h.props.canRestore ? trimRow(h, h.props.range.trim, model.restoring, h.props.old) : null,
          panelBody(h, model, shoes, h.props),
          model.failure === null
            ? null
            : h.p.attr("role", "alert").class("rr-alert").children(model.failure),
          unsavedChanges(
            h,
            h.props.shown &&
              isEditing(model.panel._tag) &&
              differingFields(model.edit.opened, model.edit.form).length > 0,
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(ListShoes.layer, UpdateRun.layer, DeleteRun.layer, RestoreRun.layer),
    ),
  );

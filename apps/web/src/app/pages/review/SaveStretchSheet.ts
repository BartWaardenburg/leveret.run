import { DistanceUnit as DistanceUnitSchema } from "@leveret/contract/Settings";
import { CreateStretchRequest, StretchSource } from "@leveret/contract/Stretches";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { formInput } from "../../forms.ts";
import { clockText, numberText } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import { LeveretClient, StretchesTag } from "../../leveret.ts";
import { PowerDisplayProps, powerNumber } from "../../units.ts";
import { Writer } from "../../pageUser.ts";
import {
  attemptAfter,
  attemptOf,
  isRepeat,
  MakeId,
  NO_ANSWER,
  send,
  writerOf,
} from "../../write.ts";
import { stretchDraft, stretchFromRange } from "../../rangeInspector.ts";
import { AppRoute } from "../../routes.ts";

/** The text fields of the sheet, and the unit of the distance. */
const Draft = Schema.Struct({
  unit: DistanceUnitSchema,
  name: Schema.String,
  distance: Schema.String,
  elevationGainM: Schema.String,
});

const DraftField = Schema.Literals(["name", "distance", "elevationGainM"]);

/** The sheet state: open, saving, open with the reason of a failure, or saved with the name. */
const SheetState = UiSchema.TaggedEnum({
  Open: {},
  Saving: {},
  Failed: { field: Schema.NullOr(DraftField), reason: Schema.String },
  Saved: { name: Schema.String },
});

const SheetMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: DraftField, text: Schema.String },
  Submitted: {},
  NamedStretch: { id: Schema.String, content: CreateStretchRequest },
  SavedStretch: { name: Schema.String },
  FailedStretch: { reason: Schema.String },
  Closed: {},
});

type SheetMessage = typeof SheetMessage.Type;

/** What the sheet tells the review: the runner closed it. */
const SheetEvents = UiSchema.TaggedEnum({ Closed: {} });

/** The input refs, so validation focuses the specific field that failed. */
const NAME_FIELD = Html.ref("StretchSheetName", "input");
const DISTANCE_FIELD = Html.ref("StretchSheetDistance", "input");
const GAIN_FIELD = Html.ref("StretchSheetGain", "input");

const fieldRef = (field: typeof DraftField.Type) =>
  field === "name" ? NAME_FIELD : field === "distance" ? DISTANCE_FIELD : GAIN_FIELD;

const fieldValidation = (
  state: typeof SheetState.Type,
  field: typeof DraftField.Type,
): { readonly describedBy: string } | undefined =>
  state._tag === "Failed" && state.field === field ? { describedBy: SHEET_ERROR_ID } : undefined;

/** The id of the validation error linked to the failing field. */
const SHEET_ERROR_ID = "stretch-sheet-error";

/** A new stretch that the runner sent. */
const StretchCreate = attemptOf(CreateStretchRequest);

/** Saves a Personal Stretch with `POST /stretches`. */
class CreateStretch extends Command.Service<CreateStretch>()("leveret/CreateRangeStretch", {
  args: { writer: Writer, attempt: StretchCreate },
  success: SheetMessage,
  invalidates: () => [StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, attempt: { id, content } }) =>
        send(writer, client.stretches.create({ payload: { ...content, id } }), {
          stored: ({ stretch }) => SheetMessage.SavedStretch({ name: stretch.name }),
          refused: (reason) => SheetMessage.FailedStretch({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The props of the sheet: the run and the numbers of the selected range, and the unit of the settings. */
const SheetProps = Schema.Struct({
  userId: Schema.String,
  unit: DistanceUnitSchema,
  display: PowerDisplayProps,
  old: Schema.Boolean,
  shown: Schema.Boolean,
  /** The selected range on the original recording. */
  source: StretchSource,
  durationSec: Schema.Finite,
  distanceM: Schema.NullOr(Schema.Finite),
  elevationGainM: Schema.NullOr(Schema.Finite),
  avgGradePct: Schema.NullOr(Schema.Finite),
  averagePowerW: Schema.NullOr(Schema.Finite),
  averageHeartRateBpm: Schema.NullOr(Schema.Finite),
});

/** The facts of the first attempt: its time, power, heart rate and grade. */
const attemptLine = (h: Html.H<SheetMessage>, props: typeof SheetProps.Type) =>
  h.p
    .class("rr-review-line")
    .style({ gridColumn: "1 / -1", margin: "0" })
    .children(
      h.span("First attempt ", h.b(clockText(props.durationSec))),
      props.averagePowerW === null
        ? null
        : h.span(h.b(powerNumber(props.averagePowerW, props.display)), ` ${props.display.unit}`),
      props.averageHeartRateBpm === null
        ? null
        : h.span(h.b(numberText(props.averageHeartRateBpm)), " bpm"),
      props.avgGradePct === null
        ? null
        : h.span("Grade ", h.b(`${numberText(props.avgGradePct, 1)}%`)),
    );

/** The confirmation after a save, with the link to the stretches. */
const savedView = (h: Html.H<SheetMessage>, name: string) =>
  h.div
    .class("rr-form-actions")
    .children(
      h.p.attr("role", "status").class("rr-status").children(`Saved: ${name}`),
      h.a
        .attr("href", AppRoute.Prepare.href({ search: { tab: "stretches" } }))
        .children("Open Stretches in Prepare"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .on("click", SheetMessage.Closed())
        .children("Close"),
    );

/**
 * The Save as Stretch sheet of a selected range: a name, the distance and
 * the climb of the range, and the range as the first attempt. The name field
 * takes the focus when the sheet opens, and the browser scrolls it into
 * view. A save posts the stretch with `POST /stretches` and links to the
 * stretches.
 */
export const SaveStretchSheet = Html.component({
  name: "SaveStretchSheet",
  props: SheetProps,
  model: Schema.Struct({
    draft: Draft,
    state: SheetState,
    /** The last stretch that the sheet sent. */
    attempt: Schema.NullOr(StretchCreate),
  }),
  message: SheetMessage,
  // After Back or Forward, no command waits for the answer of a save.
  restore: ({ state, ...model }) => ({
    ...model,
    state: state._tag === "Saving" ? SheetState.Failed({ field: null, reason: NO_ANSWER }) : state,
  }),
  events: SheetEvents,
})
  .make({
    init: ($) =>
      $.set({
        draft: stretchDraft($.props, $.props.unit),
        state: SheetState.Open(),
        attempt: null,
      }).run(HtmlCommand.focus(NAME_FIELD, () => Component.noop)),
    update: {
      UpdatedField: ($, { field, text }) =>
        $.model.state._tag === "Saving"
          ? $.evolve({})
          : $.evolve({ draft: (draft) => ({ ...draft, [field]: text }) }),
      Submitted: ($) => {
        if ($.model.state._tag === "Saving") {
          return $.evolve({});
        }
        const checked = stretchFromRange($.model.draft, $.props, $.props.source);
        if (!checked.ok) {
          return $.evolve({
            state: SheetState.Failed({ field: checked.field, reason: checked.reason }),
          }).run(HtmlCommand.focus(fieldRef(checked.field), () => Component.noop));
        }
        const content = checked.request;
        const next = $.evolve({ state: SheetState.Saving() });
        const { attempt } = $.model;
        return isRepeat(attempt, content)
          ? next.run(CreateStretch.make({ writer: writerOf($.props.userId), attempt }))
          : next.run(
              MakeId.make().pipe(Command.map((id) => SheetMessage.NamedStretch({ id, content }))),
            );
      },
      NamedStretch: ($, { id, content }) =>
        $.evolve({ attempt: () => ({ id, content }) }).run(
          CreateStretch.make({ writer: writerOf($.props.userId), attempt: { id, content } }),
        ),
      SavedStretch: ($, { name }) =>
        $.evolve({ state: SheetState.Saved({ name }), attempt: () => null }),
      FailedStretch: ($, { reason }) =>
        $.evolve({
          state: SheetState.Failed({ field: null, reason }),
          attempt: (attempt) => attemptAfter(attempt, reason),
        }),
      Closed: ($) => $.evolve({}).emit(SheetEvents.Closed()),
    },
    view: (h, model) =>
      h.section
        .class("rr-card", "rr-card-pad", "rr-sheet")
        .attr("aria-label", "Save as stretch")
        .children(
          h.div
            .class("rr-card-head")
            .children(h.h2.class("rr-card-title").children("Save as stretch")),
          unsavedChanges(
            h,
            h.props.shown &&
              model.state._tag !== "Saved" &&
              !Equal.equals(model.draft, stretchDraft(h.props, model.draft.unit)),
          ),
          model.state._tag === "Saved"
            ? savedView(h, model.state.name)
            : h.form
                .class("rr-form")
                .attrs({ "aria-label": "New stretch from range", novalidate: "" })
                .on("submit", () => SheetMessage.Submitted())
                .children(
                  formInput(
                    h,
                    { name: "name", label: "Name", numeric: false },
                    model.draft.name,
                    (text) => SheetMessage.UpdatedField({ field: "name", text }),
                    NAME_FIELD,
                    fieldValidation(model.state, "name"),
                  ),
                  formInput(
                    h,
                    { name: "distance", label: `Distance (${model.draft.unit})`, numeric: true },
                    model.draft.distance,
                    (text) => SheetMessage.UpdatedField({ field: "distance", text }),
                    DISTANCE_FIELD,
                    fieldValidation(model.state, "distance"),
                  ),
                  formInput(
                    h,
                    { name: "elevationGainM", label: "Gain (m)", numeric: true },
                    model.draft.elevationGainM,
                    (text) => SheetMessage.UpdatedField({ field: "elevationGainM", text }),
                    GAIN_FIELD,
                    fieldValidation(model.state, "elevationGainM"),
                  ),
                  attemptLine(h, h.props),
                  h.div.class("rr-form-actions").children(
                    h.button
                      .attr("type", "submit")
                      .class("rr-button")
                      .disabled(h.props.old || model.state._tag === "Saving")
                      .children(model.state._tag === "Saving" ? "Saving" : "Save stretch"),
                    h.button
                      .attr("type", "button")
                      .class("rr-button", "rr-button-quiet")
                      .on("click", SheetMessage.Closed())
                      .children("Cancel"),
                    model.state._tag === "Failed"
                      ? h.p
                          .attrs({ id: SHEET_ERROR_ID, role: "alert" })
                          .class("rr-alert")
                          .children(model.state.reason)
                      : null,
                  ),
                ),
        ),
  })
  .pipe(Component.provide(CreateStretch.layer));

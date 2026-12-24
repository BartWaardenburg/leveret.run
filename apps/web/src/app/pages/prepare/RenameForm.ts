/**
 * The form that gives a saved route or a Personal Stretch another name. It
 * takes the place of the actions of the item, and tells its owner when it is
 * done.
 */
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { formActions, formInput, FormState, keptForm } from "../../forms.ts";
import { focusWhenLost } from "../../focus.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import { LeveretClient, RoutesTag, StretchesTag } from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { send, writerOf } from "../../write.ts";

/** The items that the form can rename. */
const RenamedKind = Schema.Literals(["route", "stretch"]);

/** The name that a rename stored, with the change number of the item. */
export const StoredName = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  changeSeq: Schema.Int,
});

export type StoredName = typeof StoredName.Type;

/**
 * The items of a list with the names that the runner stored. The answer of a
 * rename arrives before the page has read the list again. An item with a
 * higher change number changed after the rename, so it keeps its own name.
 */
export const withStoredNames = <A extends StoredName>(
  items: ReadonlyArray<A>,
  names: ReadonlyArray<StoredName>,
): ReadonlyArray<A> =>
  Arr.map(items, (item) =>
    Option.match(
      Arr.findLast(names, ({ id, changeSeq }) => id === item.id && changeSeq > item.changeSeq),
      { onNone: () => item, onSome: ({ name, changeSeq }) => ({ ...item, name, changeSeq }) },
    ),
  );

const RenameMessage = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Submitted: {},
  Cancelled: {},
  Renamed: { stored: StoredName },
  Failed: { reason: Schema.String },
});

/** What the form tells its owner: it is done, with the new name when the server stored one. */
const RenameEvents = UiSchema.TaggedEnum({ Closed: { stored: Schema.NullOr(StoredName) } });

/** The message of a stored rename, from the item in the answer. */
const renamed = ({ id, name, changeSeq }: StoredName) =>
  RenameMessage.Renamed({ stored: { id, name, changeSeq } });

/** Renames one item. The item keeps its name when another device changed it first. */
class RenameItem extends Command.Service<RenameItem>()("leveret/RenameItem", {
  args: {
    writer: Writer,
    kind: RenamedKind,
    id: Schema.String,
    name: Schema.String,
    baseChangeSeq: Schema.Int,
  },
  success: RenameMessage,
  invalidates: ({ kind }) => [kind === "route" ? RoutesTag : StretchesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, kind, id, name, baseChangeSeq }) => {
        const payload = { name, baseChangeSeq };
        const refused = (reason: string) => RenameMessage.Failed({ reason });
        return kind === "route"
          ? send(writer, client.routes.update({ params: { routeId: id }, payload }), {
              stored: ({ route }) => renamed(route),
              refused,
            })
          : send(writer, client.stretches.update({ params: { stretchId: id }, payload }), {
              stored: ({ stretch }) => renamed(stretch),
              refused,
            });
      };
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

const NAME_FIELD = Html.ref("RenameName", "input");

/** The rename form of one item. The name field takes the focus when the form opens. */
export const RenameForm = Html.component({
  name: "RenameForm",
  props: Schema.Struct({
    userId: Schema.String,
    kind: RenamedKind,
    id: Schema.String,
    name: Schema.String,
    changeSeq: Schema.Int,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({ text: Schema.String, state: FormState }),
  message: RenameMessage,
  // After Back or Forward, no command waits for the answer of a rename.
  restore: (model) => ({ ...model, state: keptForm(model.state) }),
  events: RenameEvents,
})
  .make({
    init: ($) =>
      $.set({ text: $.props.name, state: FormState.Open() }).run(
        HtmlCommand.focus(NAME_FIELD, () => Component.noop),
      ),
    update: {
      Typed: ($, { text }) => ($.model.state._tag === "Saving" ? $.evolve({}) : $.evolve({ text })),
      Submitted: ($) => {
        const name = Str.trim($.model.text);
        if ($.model.state._tag === "Saving") {
          return $.evolve({});
        }
        if (name === "") {
          return $.evolve({ state: FormState.Failed({ reason: "Enter a name." }) }).run(
            HtmlCommand.focus(NAME_FIELD, () => Component.noop),
          );
        }
        const { userId, kind, id, changeSeq } = $.props;
        return name === $.props.name
          ? $.evolve({}).emit(RenameEvents.Closed({ stored: null }))
          : $.evolve({ state: FormState.Saving() }).run(
              RenameItem.make({
                writer: writerOf(userId),
                kind,
                id,
                name,
                baseChangeSeq: changeSeq,
              }),
            );
      },
      Cancelled: ($) => $.evolve({}).emit(RenameEvents.Closed({ stored: null })),
      Renamed: ($, { stored }) => $.evolve({}).emit(RenameEvents.Closed({ stored })),
      Failed: ($, { reason }) =>
        $.evolve({ state: FormState.Failed({ reason }) }).run(focusWhenLost(NAME_FIELD)),
    },
    view: (h, { text, state }) =>
      h.form
        .class("rr-form", "rr-prep-rename")
        .attrs({ "aria-label": `Rename ${h.props.name}`, novalidate: "" })
        .on("submit", () => RenameMessage.Submitted())
        .children(
          formInput(
            h,
            { name: "name", label: "Name", numeric: false },
            text,
            (typed) => RenameMessage.Typed({ text: typed }),
            NAME_FIELD,
          ),
          formActions(h, state, "Save name", RenameMessage.Cancelled()),
          unsavedChanges(h, h.props.shown && text !== h.props.name),
        ),
  })
  .pipe(Component.provide(RenameItem.layer));

/**
 * The passkeys card of the account tab: each passkey with its dates, a new
 * passkey, another name and a removal. A new passkey and a removal need a
 * recent passkey check. The last passkey stays, because no other sign-in
 * method exists.
 */
import type { AccountPasskey, AccountPasskeysDocument } from "@leveret/contract/Auth";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type Renderer, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import { shortDayText } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  AccountTag,
  isOld,
  keptResult,
  LeveretClient,
  ListPasskeys,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { PasskeyCheck } from "../../passkeyCheck.ts";
import { NO_PASSKEY } from "../../passkeys.ts";
import { NO_ANSWER, send, writerOf } from "../../write.ts";
import { ariaFlag, loading, oldBanner, readFailure } from "../../view.ts";
import { glyph, settingsTitle, statusNotice } from "./settingsView.ts";

/** What the card does: one thing at a time, on one passkey. */
const Step = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Adding", {}),
  Schema.TaggedStruct("Naming", { id: Schema.String, text: Schema.String }),
  Schema.TaggedStruct("SavingName", { id: Schema.String, text: Schema.String }),
  Schema.TaggedStruct("Asking", { id: Schema.String }),
  Schema.TaggedStruct("Removing", { id: Schema.String }),
]);

type Step = typeof Step.Type;

const IDLE: Step = { _tag: "Idle" };

/** Tells if a request is on its way, so no other action can start. */
const isBusy = (step: Step): boolean =>
  step._tag === "Adding" || step._tag === "SavingName" || step._tag === "Removing";

/**
 * Tells if no other action can start: a request is on its way, or the form of a
 * passkey in the list holds a name. Another action would drop that name. A
 * passkey that left the list has no form, so its name holds nothing back.
 */
const isLocked = (step: Step, passkeys: ReadonlyArray<AccountPasskey>): boolean =>
  isBusy(step) || (step._tag === "Naming" && Arr.some(passkeys, ({ id }) => id === step.id));

/** The step after a request that changed nothing. An open form and an open question stay open. */
const afterRefusal = (step: Step): Step => {
  switch (step._tag) {
    case "Adding":
      return IDLE;
    case "SavingName":
      return { ...step, _tag: "Naming" };
    case "Removing":
      return { ...step, _tag: "Asking" };
    default:
      return step;
  }
};

const ADD_BUTTON = Html.ref("AddPasskeyButton", "button");
const LABEL_FIELD = Html.ref("PasskeyLabelField", "input");
const KEEP_BUTTON = Html.ref("KeepPasskeyButton", "button");
const CONFIRM_BUTTON = Html.ref("ConfirmPasskeyRemovalButton", "button");

const renameButton = (id: string): Renderer.Ref<HTMLButtonElement> =>
  Html.ref(`RenamePasskey-${id}`, "button");
const removeButton = (id: string): Renderer.Ref<HTMLButtonElement> =>
  Html.ref(`RemovePasskey-${id}`, "button");

/** Gives the focus to the control that sent a request that changed nothing. */
const focusAfterRefusal = (step: Step) => {
  switch (step._tag) {
    case "SavingName":
      return focusWhenLost(LABEL_FIELD);
    case "Removing":
      return focusWhenLost(CONFIRM_BUTTON);
    default:
      return focusWhenLost(ADD_BUTTON);
  }
};

const PasskeysMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  AddedPasskey: { label: Schema.String },
  ClickedRename: { id: Schema.String, label: Schema.String },
  TypedLabel: { text: Schema.String },
  SubmittedLabel: {},
  SavedLabel: {},
  CancelledRename: {},
  ClickedRemove: { id: Schema.String },
  ConfirmedRemoval: {},
  KeptPasskey: {},
  RemovedPasskey: {},
  /** Another device removed the other passkeys first. */
  KeptLastPasskey: {},
  DismissedPasskey: {},
  Failed: { reason: Schema.String },
});

type PasskeysMessage = typeof PasskeysMessage.Type;

/** Adds a passkey with `POST /account/passkeys/options`, the browser and `POST /account/passkeys`. */
class AddPasskey extends Command.Service<AddPasskey>()("leveret/AddPasskey", {
  args: { writer: Writer },
  success: PasskeysMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const { sendRegistration } = yield* PasskeyCheck;
      return ({ writer }) =>
        sendRegistration(
          writer,
          client.account.addPasskeyOptions(),
          (payload) => client.account.addPasskey({ payload }),
          {
            stored: ({ passkey }) => PasskeysMessage.AddedPasskey({ label: passkey.label }),
            conflicted: () => PasskeysMessage.Failed({ reason: "This passkey already exists." }),
            refused: (reason) => PasskeysMessage.Failed({ reason }),
            dismissed: () => PasskeysMessage.DismissedPasskey(),
          },
        );
    }),
  ).pipe(Layer.provide([LeveretClient.layer, PasskeyCheck.layer]));
}

/** Renames a passkey with `PATCH /account/passkeys/:passkeyId`. */
class RenamePasskey extends Command.Service<RenamePasskey>()("leveret/RenamePasskey", {
  args: { writer: Writer, passkeyId: Schema.String, label: Schema.String },
  success: PasskeysMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, passkeyId, label }) =>
        send(writer, client.account.renamePasskey({ params: { passkeyId }, payload: { label } }), {
          stored: () => PasskeysMessage.SavedLabel(),
          refused: (reason) => PasskeysMessage.Failed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Removes a passkey with `DELETE /account/passkeys/:passkeyId`. */
class RemovePasskey extends Command.Service<RemovePasskey>()("leveret/RemovePasskey", {
  args: { writer: Writer, passkeyId: Schema.String },
  success: PasskeysMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const { sendChecked } = yield* PasskeyCheck;
      return ({ writer, passkeyId }) =>
        sendChecked(writer, client.account.removePasskey({ params: { passkeyId } }), {
          stored: () => PasskeysMessage.RemovedPasskey(),
          missing: () => PasskeysMessage.RemovedPasskey(),
          conflicted: () => PasskeysMessage.KeptLastPasskey(),
          refused: (reason) => PasskeysMessage.Failed({ reason }),
          dismissed: () => PasskeysMessage.DismissedPasskey(),
        });
    }),
  ).pipe(Layer.provide([LeveretClient.layer, PasskeyCheck.layer]));
}

/** The passkeys that the card shows. */
const listed = (
  result: AsyncResult.AsyncResult<AccountPasskeysDocument, unknown>,
): ReadonlyArray<AccountPasskey> => shownValue(result)?.passkeys ?? [];

/** The key glyph of a passkey row, on a 20 px grid. */
const KEY_PATHS: ReadonlyArray<string> = [
  "M7 4a3.5 3.5 0 1 1 0 7a3.5 3.5 0 0 1 0-7z",
  "M9.5 10l6.5 6M13 13.2l-1.6 1.7M15 15l-1.4 1.5",
];

/** The form with the name of a passkey. */
const labelForm = (
  h: Html.H<PasskeysMessage>,
  passkey: AccountPasskey,
  text: string,
  busy: boolean,
) =>
  h.form
    .class("rr-set-passkey-form")
    .attrs({ "aria-label": `Rename ${passkey.label}`, novalidate: "" })
    .on("submit", () => PasskeysMessage.SubmittedLabel())
    .children(
      h.div.class("rr-set-field").children(
        h.label.class("rr-set-field-name").attr("for", "passkey-label").children("Label"),
        h.span.class("rr-set-well").children(
          h.input
            .ref(LABEL_FIELD)
            .attrs({ id: "passkey-label", type: "text", autocomplete: "off", maxlength: "64" })
            .value(text)
            .disabled(busy)
            .on("input", ({ value }) => PasskeysMessage.TypedLabel({ text: value })),
        ),
      ),
      h.div.class("rr-set-actions-end").children(
        h.button
          .attr("type", "button")
          .class("rr-set-btn", "rr-set-btn-sm")
          .disabled(busy)
          .on("click", PasskeysMessage.CancelledRename())
          .children("Cancel"),
        h.button
          .attr("type", "submit")
          .class("rr-set-btn", "rr-set-btn-sm", "rr-set-btn-solid")
          .disabled(busy)
          .children(busy ? "Saving" : "Save label"),
      ),
    );

/** The question before a removal. */
const removalQuestion = (
  h: Html.H<PasskeysMessage>,
  passkey: AccountPasskey,
  busy: boolean,
  old: boolean,
) =>
  h.div
    .class("rr-set-passkey-form")
    .attrs({ role: "group", "aria-label": `Remove ${passkey.label}` })
    .children(
      h.p.children(`Remove ${passkey.label}?`),
      h.div.class("rr-set-actions-end").children(
        h.button
          .ref(KEEP_BUTTON)
          .attr("type", "button")
          .class("rr-set-btn", "rr-set-btn-sm")
          .disabled(busy)
          .on("click", PasskeysMessage.KeptPasskey())
          .children("Keep"),
        h.button
          .ref(CONFIRM_BUTTON)
          .attr("type", "button")
          .class("rr-set-btn", "rr-set-btn-sm", "rr-set-btn-danger")
          .disabled(busy || old)
          .on("click", PasskeysMessage.ConfirmedRemoval())
          .children(busy ? "Removing" : "Remove passkey"),
      ),
    );

/** The form or the question that is open under a row, or `null`. */
const rowPanel = (
  h: Html.H<PasskeysMessage>,
  passkey: AccountPasskey,
  step: Step,
  isLast: boolean,
  old: boolean,
) => {
  switch (step._tag) {
    case "Naming":
    case "SavingName":
      return step.id === passkey.id
        ? labelForm(h, passkey, step.text, step._tag === "SavingName")
        : null;
    case "Asking":
    case "Removing":
      return step.id === passkey.id && !isLast
        ? removalQuestion(h, passkey, step._tag === "Removing", old)
        : null;
    default:
      return null;
  }
};

/** One passkey: its name, the two actions, and its dates in two columns. */
const passkeyRow = (
  h: Html.H<PasskeysMessage>,
  passkey: AccountPasskey,
  step: Step,
  isLast: boolean,
  old: boolean,
  locked: boolean,
) => {
  const { id, label } = passkey;
  const isOpen = (...tags: ReadonlyArray<Step["_tag"]>): boolean =>
    "id" in step && step.id === id && Arr.contains(tags, step._tag);
  const isOff = old || locked;
  return h.li
    .key(id)
    .class("rr-set-passkey")
    .children(
      h.span.class("rr-set-item-glyph").children(glyph(h, KEY_PATHS)),
      h.span
        .class("rr-set-session-name")
        .children(
          h.span.class("rr-set-row-name").children(label),
          isLast ? h.span.class("rr-set-tag").children("Only passkey") : null,
        ),
      h.span.class("rr-set-passkey-actions").children(
        h.button
          .ref(renameButton(id))
          .attrs({
            type: "button",
            "aria-label": `Rename ${label}`,
            "aria-expanded": ariaFlag(isOpen("Naming", "SavingName")),
          })
          .disabled(isOff)
          .on("click", PasskeysMessage.ClickedRename({ id, label }))
          .children("Rename"),
        h.button
          .ref(removeButton(id))
          .attrs({
            type: "button",
            "aria-label": `Remove ${label}`,
            "aria-expanded": ariaFlag(!isLast && isOpen("Asking", "Removing")),
            "data-verb": "remove",
          })
          .disabled(isOff || isLast)
          .on("click", PasskeysMessage.ClickedRemove({ id }))
          .children("Remove"),
      ),
      h.span
        .class("rr-set-passkey-dates")
        .children(
          h.span(`Added ${shortDayText(passkey.createdAt)}`),
          passkey.lastUsedAt === null ? null : h.span(`Used ${shortDayText(passkey.lastUsedAt)}`),
        ),
      rowPanel(h, passkey, step, isLast, old),
    );
};

/** The passkeys of `GET /account/passkeys`, with the add, the rename and the removal of one. */
export const PasskeysCard = Html.component({
  name: "PasskeysCard",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    step: Step,
    /** The result of the last action, for the status line. */
    notice: Schema.String,
    failure: Schema.NullOr(Schema.String),
  }),
  message: PasskeysMessage,
  // After Back or Forward, no command waits for the answer of a write.
  restore: ({ step, failure }) => ({
    step: afterRefusal(step),
    notice: "",
    failure: isBusy(step) ? NO_ANSWER : failure,
  }),
  queries: { passkeys: { query: ListPasskeys, args: userQueryArgs } },
})
  .make({
    init: () => ({ step: IDLE, notice: "", failure: null }),
    update: {
      ClickedAdd: ($) =>
        isLocked($.model.step, listed($.queries.passkeys))
          ? $.evolve({})
          : $.set({ step: { _tag: "Adding" }, notice: "", failure: null }).run(
              AddPasskey.make({ writer: writerOf($.props.userId) }),
            ),
      AddedPasskey: ($, { label }) =>
        $.set({ step: IDLE, notice: `${label} added`, failure: null }).run(
          focusWhenLost(ADD_BUTTON),
        ),
      ClickedRename: ($, { id, label }) =>
        isLocked($.model.step, listed($.queries.passkeys))
          ? $.evolve({})
          : $.set({ step: { _tag: "Naming", id, text: label }, notice: "", failure: null }).run(
              HtmlCommand.focus(LABEL_FIELD, () => Component.noop),
            ),
      TypedLabel: ($, { text }) => {
        const { step } = $.model;
        return step._tag === "Naming"
          ? $.evolve({ step: () => ({ ...step, text }) })
          : $.evolve({});
      },
      SubmittedLabel: ($) => {
        const { step } = $.model;
        if (step._tag !== "Naming") {
          return $.evolve({});
        }
        const label = Str.trim(step.text);
        if (label === "") {
          return $.evolve({ failure: "Enter a label." }).run(
            HtmlCommand.focus(LABEL_FIELD, () => Component.noop),
          );
        }
        const passkeys = listed($.queries.passkeys);
        if (Arr.some(passkeys, (passkey) => passkey.id === step.id && passkey.label === label)) {
          return $.set({ step: IDLE, notice: "", failure: null }).run(
            HtmlCommand.focus(renameButton(step.id), () => Component.noop),
          );
        }
        return $.set({ step: { ...step, _tag: "SavingName" }, notice: "", failure: null }).run(
          RenamePasskey.make({ writer: writerOf($.props.userId), passkeyId: step.id, label }),
        );
      },
      SavedLabel: ($) => {
        const { step } = $.model;
        const next = $.set({ step: IDLE, notice: "Label saved", failure: null });
        return "id" in step ? next.run(focusWhenLost(renameButton(step.id))) : next;
      },
      CancelledRename: ($) => {
        const { step } = $.model;
        return step._tag === "Naming"
          ? $.set({ step: IDLE, notice: "", failure: null }).run(
              HtmlCommand.focus(renameButton(step.id), () => Component.noop),
            )
          : $.evolve({});
      },
      ClickedRemove: ($, { id }) =>
        isLocked($.model.step, listed($.queries.passkeys))
          ? $.evolve({})
          : $.set({ step: { _tag: "Asking", id }, notice: "", failure: null }).run(
              HtmlCommand.focus(KEEP_BUTTON, () => Component.noop),
            ),
      ConfirmedRemoval: ($) => {
        const { step } = $.model;
        return step._tag === "Asking"
          ? $.set({ step: { ...step, _tag: "Removing" }, notice: "", failure: null }).run(
              RemovePasskey.make({ writer: writerOf($.props.userId), passkeyId: step.id }),
            )
          : $.evolve({});
      },
      KeptPasskey: ($) => {
        const { step } = $.model;
        return step._tag === "Asking"
          ? $.set({ step: IDLE, notice: "", failure: null }).run(
              HtmlCommand.focus(removeButton(step.id), () => Component.noop),
            )
          : $.evolve({});
      },
      RemovedPasskey: ($) =>
        $.set({ step: IDLE, notice: "Passkey removed", failure: null }).run(
          focusWhenLost(ADD_BUTTON),
        ),
      KeptLastPasskey: ($) =>
        $.set({ step: IDLE, notice: "", failure: "The last passkey cannot be removed." }).run(
          focusWhenLost(ADD_BUTTON),
        ),
      DismissedPasskey: ($) => {
        const { step } = $.model;
        return $.set({
          step: afterRefusal(step),
          notice: step._tag === "Adding" ? "No passkey was added." : NO_PASSKEY,
          failure: null,
        }).run(focusAfterRefusal(step));
      },
      Failed: ($, { reason }) =>
        $.set({ step: afterRefusal($.model.step), notice: "", failure: reason }).run(
          focusAfterRefusal($.model.step),
        ),
    },
    view: (h, { step, notice, failure }) => {
      const passkeys = listed(h.queries.passkeys);
      const locked = isLocked(step, passkeys);
      const old = isOld(h.queries.passkeys);
      return h.section
        .class("rr-set-card")
        .attr("aria-label", "Passkeys")
        .children(
          h.div
            .class("rr-set-card-head")
            .children(
              settingsTitle(h, "Passkeys"),
              passkeys.length === 0
                ? null
                : h.span
                    .class("rr-set-row-detail")
                    .children(
                      `${passkeys.length} ${passkeys.length === 1 ? "passkey" : "passkeys"}`,
                    ),
            ),
          oldBanner(h, [h.queries.passkeys], "passkeys-old"),
          unsavedChanges(
            h,
            h.props.shown &&
              step._tag === "Naming" &&
              Arr.some(passkeys, ({ id, label }) => id === step.id && label !== step.text),
          ),
          AsyncResult.match(keptResult(h.queries.passkeys), {
            onInitial: () => loading(h),
            onFailure: (error) => readFailure(h, AsyncResult.error(error), "passkeys"),
            onSuccess: ({ value }) =>
              h.ul
                .class("rr-set-sessions")
                .attr("aria-label", "Passkeys")
                .children(
                  Arr.map(value.passkeys, (passkey) =>
                    passkeyRow(h, passkey, step, value.passkeys.length === 1, old, locked),
                  ),
                ),
          }),
          failure === null
            ? null
            : h.p.attr("role", "alert").class("rr-alert", "rr-set-flush").children(failure),
          statusNotice(h, notice),
          h.div.class("rr-set-passkeys-foot").children(
            h.button
              .ref(ADD_BUTTON)
              .attr("type", "button")
              .class("rr-set-btn")
              .disabled(locked)
              .on("click", PasskeysMessage.ClickedAdd())
              .children(step._tag === "Adding" ? "Adding" : "Add passkey"),
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListPasskeys.layer,
        AddPasskey.layer,
        RenamePasskey.layer,
        RemovePasskey.layer,
      ),
    ),
  );

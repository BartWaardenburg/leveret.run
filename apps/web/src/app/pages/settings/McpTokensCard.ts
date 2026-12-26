/**
 * The MCP server card of the account tab: the tokens that let an assistant
 * read runs and the plan through `POST /mcp`, the creation of a token with
 * its scopes, and the audit trail of the recent calls. A new token shows its
 * text once; the API keeps only a hash.
 */
import { type McpAuditEntry, McpScope, type McpToken } from "@leveret/contract/Mcp";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import { shortDayText, timeText } from "../../format.ts";
import { unsavedChanges } from "../../leaveGuard.ts";
import {
  AccountTag,
  isOld,
  keptResult,
  LeveretClient,
  ListMcpTokens,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { PasskeyCheck } from "../../passkeyCheck.ts";
import { attemptOf, isRepeat, MakeId, NO_ANSWER, send, writerOf } from "../../write.ts";
import { headCell, loading, oldBanner, readFailure, rowHead } from "../../view.ts";
import { passkeyNotice, settingsTitle } from "./settingsView.ts";

/** The scopes of a new token when the runner changes nothing: read only. */
const INITIAL_SCOPES: ReadonlyArray<McpScope> = ["read_runs", "read_plan"];

/** The name and the reach of each scope. */
const SCOPE_TEXT: Readonly<Record<McpScope, { readonly name: string; readonly detail: string }>> = {
  read_runs: { name: "Read runs", detail: "Runs, fitness and critical power" },
  read_plan: { name: "Read plan", detail: "Goal race, block weeks and adaptations" },
  write_plan: { name: "Write plan", detail: "Replace the training plan" },
};

const RESULT_TEXT: Readonly<Record<McpAuditEntry["outcome"], string>> = {
  ok: "Done",
  denied: "Refused",
  error: "Failed",
};

/** The request in flight: none, a new token, or the revoke of one token. */
const Busy = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Creating", {}),
  Schema.TaggedStruct("Revoking", { tokenId: Schema.String }),
]);

/** The button of the new token form. It is off during the request, so it loses the focus. */
const CREATE_BUTTON = Html.ref("CreateMcpTokenButton", "button");

/** The name and the scopes of a new token. */
const TokenContent = Schema.Struct({ label: Schema.String, scopes: Schema.Array(McpScope) });

/** A new token that the runner sent. */
const TokenAttempt = attemptOf(TokenContent);

const McpMessage = UiSchema.TaggedEnum({
  UpdatedLabel: { text: Schema.String },
  ToggledScope: { scope: McpScope, on: Schema.Boolean },
  SubmittedToken: {},
  NamedToken: { id: Schema.String, content: TokenContent },
  CreatedToken: { label: Schema.String, plaintext: Schema.String },
  /** The API stored the token before, and it cannot give the text again. */
  LostToken: { label: Schema.String },
  ClickedRevoke: { tokenId: Schema.String },
  RevokedToken: {},
  ClickedCopy: {},
  Copied: {},
  ClosedSecret: {},
  DismissedPasskey: {},
  Failed: { reason: Schema.String },
});

type McpMessage = typeof McpMessage.Type;

/** Creates a token with `POST /account/mcp-tokens`. */
class CreateMcpToken extends Command.Service<CreateMcpToken>()("leveret/CreateMcpToken", {
  args: { writer: Writer, attempt: TokenAttempt },
  success: McpMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const { sendChecked } = yield* PasskeyCheck;
      return ({ writer, attempt: { id, content } }) =>
        sendChecked(writer, client.account.createMcpToken({ payload: { ...content, id } }), {
          stored: (created) =>
            McpMessage.CreatedToken({ label: created.token.label, plaintext: created.plaintext }),
          conflicted: () => McpMessage.LostToken({ label: content.label }),
          refused: (reason) => McpMessage.Failed({ reason }),
          dismissed: () => McpMessage.DismissedPasskey(),
        });
    }),
  ).pipe(Layer.provide([LeveretClient.layer, PasskeyCheck.layer]));
}

/** Revokes a token with `DELETE /account/mcp-tokens/:tokenId`. */
class RevokeMcpToken extends Command.Service<RevokeMcpToken>()("leveret/RevokeMcpToken", {
  args: { writer: Writer, tokenId: Schema.String },
  success: McpMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, tokenId }) =>
        send(writer, client.account.revokeMcpToken({ params: { tokenId } }), {
          stored: () => McpMessage.RevokedToken(),
          missing: () => McpMessage.RevokedToken(),
          refused: (reason) => McpMessage.Failed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Writes the new token to the clipboard of the browser. */
class CopyToken extends Command.Service<CopyToken>()("leveret/CopyToken", {
  args: { text: Schema.String },
  success: McpMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ text }: { readonly text: string }) =>
      Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
        Effect.match({
          onSuccess: () => McpMessage.Copied(),
          onFailure: () =>
            McpMessage.Failed({
              reason: "The browser did not copy the token. Select it and copy.",
            }),
        }),
      ),
    ),
  );
}

/** The stored prefix of a token with the rest hidden. */
const maskedToken = (token: McpToken): string => `${token.prefix}********`;

/** The scopes of a token, as `Read runs, Read plan`. */
const scopesText = (scopes: ReadonlyArray<McpScope>): string =>
  Arr.join(
    Arr.map(scopes, (scope) => SCOPE_TEXT[scope].name),
    ", ",
  );

/** The banner of a new token: its text, shown once, with copy and done. */
const secretBanner = (
  h: Html.H<McpMessage>,
  secret: { readonly label: string; readonly plaintext: string },
  copied: boolean,
) =>
  h.div
    .class("rr-set-secret")
    .attrs({ role: "status", "aria-label": `New token ${secret.label}` })
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          h.span.class("rr-set-row-name").children(`New token ${secret.label}`),
          h.span.class("rr-set-row-detail").children("Shown once"),
        ),
      h.code.class("rr-set-secret-text").children(secret.plaintext),
      h.div.class("rr-set-actions-end").children(
        h.button
          .attr("type", "button")
          .class("rr-set-btn", "rr-set-btn-solid")
          .on("click", McpMessage.ClickedCopy())
          .children(copied ? "Copied" : "Copy"),
        h.button
          .attr("type", "button")
          .class("rr-set-btn")
          .on("click", McpMessage.ClosedSecret())
          .children("Done"),
      ),
    );

/** One scope switch of the new token form. */
const scopeRow = (h: Html.H<McpMessage>, scope: McpScope, on: boolean) => {
  const nameId = `mcp-scope-${scope}`;
  return h.div
    .key(scope)
    .class("rr-set-row")
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          h.span.class("rr-set-row-name").attr("id", nameId).children(SCOPE_TEXT[scope].name),
          h.span.class("rr-set-row-detail").children(SCOPE_TEXT[scope].detail),
        ),
      h.input
        .class("rr-set-switch")
        .attrs({ type: "checkbox", role: "switch", "aria-labelledby": nameId })
        .checked(on)
        .on("change", ({ checked }) => McpMessage.ToggledScope({ scope, on: checked })),
    );
};

/** One token row: the label, the masked token, the scopes, the use, and a revoke. */
const tokenRow = (h: Html.H<McpMessage>, token: McpToken, revoking: string | null, old: boolean) =>
  h.li
    .key(token.id)
    .class("rr-set-session")
    .attr("data-revoked", token.revokedAt === null ? "false" : "true")
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          h.span
            .class("rr-set-session-name")
            .children(
              h.span.class("rr-set-row-name").children(token.label),
              h.code.class("rr-set-tag").children(maskedToken(token)),
            ),
          h.span
            .class("rr-set-row-detail")
            .children(
              h.span(scopesText(token.scopes)),
              " ",
              h.span(
                token.lastUsedAt === null
                  ? `Added ${shortDayText(token.createdAt)}`
                  : `Last used ${shortDayText(token.lastUsedAt)}`,
              ),
            ),
        ),
      token.revokedAt === null
        ? h.button
            .attrs({ type: "button", "aria-label": `Revoke ${token.label}` })
            .class("rr-set-session-end")
            .disabled(old || revoking !== null)
            .on("click", McpMessage.ClickedRevoke({ tokenId: token.id }))
            .children(revoking === token.id ? "Revoking" : "Revoke")
        : h.span.class("rr-set-session-end").children("Revoked"),
    );

/** The audit trail: one row per call, newest first. */
const auditTable = (h: Html.H<McpMessage>, audit: ReadonlyArray<McpAuditEntry>) =>
  audit.length === 0
    ? h.p.class("rr-set-card-note").children("No calls yet")
    : h.div
        .class("rr-table-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": "MCP audit trail" })
        .children(
          h.table
            .class("rr-table")
            .attr("aria-label", "MCP calls")
            .children(
              h.thead(
                h.tr(
                  headCell(h, "Date", false),
                  headCell(h, "Time", true),
                  headCell(h, "Call", false),
                  headCell(h, "Token", false),
                  headCell(h, "Result", false),
                ),
              ),
              h.tbody(
                Arr.map(audit, (entry) =>
                  h.tr
                    .key(entry.id)
                    .attr("data-outcome", entry.outcome)
                    .children(
                      rowHead(h).children(shortDayText(entry.createdAt)),
                      h.td.class("rr-num").children(timeText(entry.createdAt)),
                      h.td.children(h.code(entry.tool)),
                      h.td.children(entry.tokenLabel),
                      h.td.children(RESULT_TEXT[entry.outcome]),
                    ),
                ),
              ),
            ),
        );

/**
 * The MCP server card: the tokens of `GET /account/mcp-tokens`, the form of
 * a new token with the write scopes off, and the recent calls.
 */
export const McpTokensCard = Html.component({
  name: "McpTokensCard",
  props: Schema.Struct({ userId: Schema.String, shown: Schema.Boolean }),
  model: Schema.Struct({
    label: Schema.String,
    scopes: Schema.Array(McpScope),
    busy: Busy,
    secret: Schema.NullOr(Schema.Struct({ label: Schema.String, plaintext: Schema.String })),
    copied: Schema.Boolean,
    /** The passkey check of the last token gave no passkey. */
    noPasskey: Schema.Boolean,
    failure: Schema.NullOr(Schema.String),
    /** The last token that the form sent. */
    attempt: Schema.NullOr(TokenAttempt),
  }),
  message: McpMessage,
  // The browser keeps this state in its history, which must never hold the
  // text of a token. After Back or Forward, no command waits for the answer of
  // a write.
  restore: (model) => ({
    ...model,
    secret: null,
    copied: false,
    noPasskey: false,
    ...(model.busy._tag === "Idle" ? {} : { busy: { _tag: "Idle" as const }, failure: NO_ANSWER }),
  }),
  queries: { tokens: { query: ListMcpTokens, args: userQueryArgs } },
})
  .make({
    init: () => ({
      label: "",
      scopes: INITIAL_SCOPES,
      busy: { _tag: "Idle" as const },
      secret: null,
      copied: false,
      noPasskey: false,
      failure: null,
      attempt: null,
    }),
    update: {
      UpdatedLabel: ($, { text }) =>
        $.model.busy._tag === "Creating" ? $.evolve({}) : $.evolve({ label: text }),
      ToggledScope: ($, { scope, on }) =>
        $.model.busy._tag === "Creating"
          ? $.evolve({})
          : $.evolve({
              scopes: (scopes) =>
                on
                  ? Arr.filter(
                      McpScope.literals,
                      (value) => value === scope || Arr.contains(scopes, value),
                    )
                  : Arr.filter(scopes, (value) => value !== scope),
            }),
      SubmittedToken: ($) => {
        const label = Str.trim($.model.label);
        if ($.model.busy._tag !== "Idle") {
          return $.evolve({});
        }
        if (label === "") {
          return $.evolve({ failure: "Enter a name for the token." });
        }
        if ($.model.scopes.length === 0) {
          return $.evolve({ failure: "Choose at least one permission." });
        }
        const content = { label, scopes: $.model.scopes };
        const next = $.evolve({
          busy: { _tag: "Creating" },
          failure: null,
          noPasskey: false,
          secret: null,
        });
        const { attempt } = $.model;
        return isRepeat(attempt, content)
          ? next.run(CreateMcpToken.make({ writer: writerOf($.props.userId), attempt }))
          : next.run(
              MakeId.make().pipe(Command.map((id) => McpMessage.NamedToken({ id, content }))),
            );
      },
      NamedToken: ($, { id, content }) =>
        $.evolve({ attempt: () => ({ id, content }) }).run(
          CreateMcpToken.make({ writer: writerOf($.props.userId), attempt: { id, content } }),
        ),
      LostToken: ($, { label }) =>
        $.evolve({
          busy: { _tag: "Idle" },
          failure: `Token ${label} exists, its text is lost.`,
          attempt: () => null,
        }),
      CreatedToken: ($, { label, plaintext }) =>
        $.evolve({
          busy: { _tag: "Idle" },
          secret: { label, plaintext },
          copied: false,
          label: "",
          scopes: INITIAL_SCOPES,
          attempt: () => null,
        }),
      ClickedRevoke: ($, { tokenId }) =>
        $.model.busy._tag === "Idle"
          ? $.evolve({
              busy: { _tag: "Revoking", tokenId },
              failure: null,
              noPasskey: false,
            }).run(RevokeMcpToken.make({ writer: writerOf($.props.userId), tokenId }))
          : $.evolve({}),
      RevokedToken: ($) => $.evolve({ busy: { _tag: "Idle" } }),
      ClickedCopy: ($) =>
        $.model.secret === null
          ? $.evolve({})
          : $.evolve({}).run(CopyToken.make({ text: $.model.secret.plaintext })),
      Copied: ($) => $.evolve({ copied: true }),
      ClosedSecret: ($) => $.evolve({ secret: null, copied: false }),
      DismissedPasskey: ($) =>
        $.evolve({ busy: { _tag: "Idle" }, noPasskey: true }).run(focusWhenLost(CREATE_BUTTON)),
      Failed: ($, { reason }) => {
        const next = $.evolve({ busy: { _tag: "Idle" }, failure: reason });
        return $.model.busy._tag === "Creating" ? next.run(focusWhenLost(CREATE_BUTTON)) : next;
      },
    },
    view: (h, model) => {
      const revoking = model.busy._tag === "Revoking" ? model.busy.tokenId : null;
      return h.section
        .class("rr-set-card")
        .attr("aria-label", "MCP server")
        .children(
          h.div
            .class("rr-set-card-head")
            .children(settingsTitle(h, "MCP server"), h.span.class("rr-set-chip").children("Beta")),
          model.secret === null ? null : secretBanner(h, model.secret, model.copied),
          oldBanner(h, [h.queries.tokens]),
          unsavedChanges(
            h,
            h.props.shown &&
              (Str.trim(model.label) !== "" || !Equal.equals(model.scopes, INITIAL_SCOPES)),
          ),
          AsyncResult.match(keptResult(h.queries.tokens), {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) => [
              value.tokens.length === 0
                ? null
                : h.ul
                    .class("rr-set-sessions")
                    .attr("aria-label", "MCP tokens")
                    .children(
                      Arr.map(value.tokens, (token) =>
                        tokenRow(h, token, revoking, isOld(h.queries.tokens)),
                      ),
                    ),
              h.form
                .class("rr-set-fields")
                .attrs({ "aria-label": "New MCP token", novalidate: "" })
                .on("submit", () => McpMessage.SubmittedToken())
                .children(
                  h.div.class("rr-set-field").children(
                    h.label
                      .class("rr-set-field-name")
                      .attr("for", "mcp-token-label")
                      .children("Token name"),
                    h.span.class("rr-set-well").children(
                      h.input
                        .attrs({
                          id: "mcp-token-label",
                          type: "text",
                          autocomplete: "off",
                          maxlength: "64",
                        })
                        .value(model.label)
                        .on("input", ({ value: text }) => McpMessage.UpdatedLabel({ text })),
                    ),
                  ),
                  h.div
                    .attrs({ role: "group", "aria-label": "Permissions" })
                    .children(
                      Arr.map(McpScope.literals, (scope) =>
                        scopeRow(h, scope, Arr.contains(model.scopes, scope)),
                      ),
                    ),
                  model.failure === null
                    ? null
                    : h.p
                        .attr("role", "alert")
                        .class("rr-alert", "rr-set-flush")
                        .children(model.failure),
                  passkeyNotice(h, model.noPasskey),
                  h.button
                    .ref(CREATE_BUTTON)
                    .attr("type", "submit")
                    .class("rr-set-btn", "rr-set-btn-solid", "rr-set-btn-wide")
                    .disabled(model.busy._tag === "Creating")
                    .children(model.busy._tag === "Creating" ? "Creating" : "Create token"),
                ),
              h.div
                .class("rr-set-list-head")
                .children(
                  h.h3.attr("id", "mcp-audit").children("Audit trail"),
                  h.span(`${value.audit.length} ${value.audit.length === 1 ? "call" : "calls"}`),
                ),
              auditTable(h, value.audit),
            ],
          }),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListMcpTokens.layer,
        CreateMcpToken.layer,
        RevokeMcpToken.layer,
        CopyToken.layer,
      ),
    ),
  );

/**
 * The account, data and security card of the settings: the active
 * sessions with a revoke, the export of all data, and the scheduled
 * deletion of the account with its 14-day grace period.
 */
import {
  type AccountDeletionCounts,
  AccountDeletionStatus,
  type AccountSession,
} from "@leveret/contract/Account";
import { icon } from "@leveret/ui/components/icons";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { shortDayText } from "../../format.ts";
import {
  ACCOUNT_EXPORT_HREF,
  AccountTag,
  GetAccountDeletion,
  LeveretClient,
  ListAccountSessions,
  userQueryArgs,
  writeFailureText,
} from "../../leveret.ts";
import { cardHeading, loading, readFailure } from "../../view.ts";

/** The file name of the data export. */
const EXPORT_FILENAME = "leveret-export.json";

/** The deletion part of the card: no question, the open confirmation, or a request in flight. */
const DeletionStep = Schema.Literals(["idle", "confirming", "scheduling", "cancelling"]);

type DeletionStep = typeof DeletionStep.Type;

const AccountMessage = UiSchema.TaggedEnum({
  ClickedRevoke: { sessionId: Schema.String },
  RevokedSession: {},
  AskedDeletion: {},
  KeptAccount: {},
  ConfirmedDeletion: {},
  ClickedCancelDeletion: {},
  ChangedDeletion: { status: AccountDeletionStatus },
  Failed: { reason: Schema.String },
});

type AccountMessage = typeof AccountMessage.Type;

/** Revokes one session of another device with `DELETE /account/sessions/:sessionId`. */
class RevokeSession extends Command.Service<RevokeSession>()("leveret/RevokeSession", {
  args: { sessionId: Schema.String },
  success: AccountMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ sessionId }) =>
        client.account.revokeSession({ params: { sessionId } }).pipe(
          Effect.match({
            onSuccess: () => AccountMessage.RevokedSession(),
            onFailure: (error) => AccountMessage.Failed({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Schedules the deletion of the account with `POST /account/deletion`, or
 * cancels it with `DELETE /account/deletion`, and writes the new state into
 * the cache.
 */
class ChangeDeletion extends Command.Service<ChangeDeletion>()("leveret/ChangeDeletion", {
  args: { userId: Schema.String, schedule: Schema.Boolean },
  success: AccountMessage,
  invalidates: () => [AccountTag],
  writes: (message, { userId }) =>
    message._tag === "ChangedDeletion" ? [GetAccountDeletion.set({ userId }, message.status)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ schedule }) =>
        (schedule ? client.account.scheduleDeletion() : client.account.cancelDeletion()).pipe(
          Effect.match({
            onSuccess: (status) => AccountMessage.ChangedDeletion({ status }),
            onFailure: (error) => AccountMessage.Failed({ reason: writeFailureText(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The name of each session scope. */
const SCOPE_NAMES: Readonly<Record<AccountSession["scope"], string>> = {
  full: "Full",
  watch: "Watch",
};

/** The day of an ISO timestamp as `31 Dec 2026` in UTC, or the text itself when it does not parse. */
const isoDayText = (iso: string): string =>
  Option.match(DateTime.make(iso), {
    onNone: () => iso,
    onSome: (date) => shortDayText(DateTime.toEpochMillis(date)),
  });

/** One session row: the device, its scope, `This device`, the created day, and a revoke. */
const sessionRow = (h: Html.H<AccountMessage>, session: AccountSession, revoking: string | null) =>
  h.li
    .key(session.id)
    .class("rr-session")
    .attr("data-current", session.current ? "true" : "false")
    .children(
      h.div
        .class("rr-session-main")
        .children(
          h.span
            .class("rr-session-name")
            .children(icon(h, session.scope === "watch" ? "watch" : "device", 16), session.label),
          h.span
            .class("rr-session-meta")
            .children(
              h.span
                .class("rr-type")
                .attr("data-type", "scope")
                .children(SCOPE_NAMES[session.scope]),
              session.current
                ? h.span.class("rr-type").attr("data-type", "current").children("This device")
                : null,
              h.span.class("rr-muted").children(`Added ${shortDayText(session.createdAt)}`),
            ),
        ),
      session.current
        ? null
        : h.button
            .attrs({ type: "button", "aria-label": `Revoke ${session.label}` })
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .disabled(revoking !== null)
            .on("click", AccountMessage.ClickedRevoke({ sessionId: session.id }))
            .children(revoking === session.id ? "Revoking" : "Revoke"),
    );

/** The sessions part: one row per active session, the current one first. */
const sessionsPart = (
  h: Html.H<AccountMessage>,
  sessions: ReadonlyArray<AccountSession>,
  revoking: string | null,
) => {
  const current = Arr.filter(sessions, (session) => session.current);
  const others = Arr.filter(sessions, (session) => !session.current);
  return h.div.class("rr-account-part").children(
    h.h3.class("rr-account-title").attr("id", "account-sessions").children("Devices and sessions"),
    h.ul
      .class("rr-sessions")
      .attr("aria-labelledby", "account-sessions")
      .children(Arr.map([...current, ...others], (session) => sessionRow(h, session, revoking))),
  );
};

/** The export part: one download of all data as a JSON archive. */
const exportPart = <M>(h: Html.H<M>) =>
  h.div.class("rr-account-part").children(
    h.h3.class("rr-account-title").children("Export data"),
    h.div.class("rr-account-row").children(
      h.span
        .class("rr-muted")
        .children("Settings, shoes, routes, stretches, plan and runs as JSON"),
      h.a
        .attrs({ href: ACCOUNT_EXPORT_HREF, download: EXPORT_FILENAME })
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .children(icon(h, "download", 14), "Export all data"),
    ),
  );

/** The counts of the data that a deletion removes, as `12 runs · 3 routes · ...`. */
export const deletionCountsText = (counts: AccountDeletionCounts): string =>
  Arr.join(
    [
      `${counts.runs} ${counts.runs === 1 ? "run" : "runs"}`,
      `${counts.routes} ${counts.routes === 1 ? "route" : "routes"}`,
      `${counts.stretches} ${counts.stretches === 1 ? "stretch" : "stretches"}`,
      `${counts.shoes} ${counts.shoes === 1 ? "shoe" : "shoes"}`,
      `${counts.sessions} ${counts.sessions === 1 ? "session" : "sessions"}`,
    ],
    " · ",
  );

/** The confirmation of a deletion: the grace period and the schedule and keep actions. */
const deletionConfirmation = (h: Html.H<AccountMessage>, step: DeletionStep) =>
  h.div
    .class("rr-confirm")
    .attrs({ role: "group", "aria-label": "Delete account" })
    .children(
      h.b("Delete the account and all its data after 14 days?"),
      h.p
        .class("rr-muted")
        .style({ margin: "0", flexBasis: "100%" })
        .children(
          "Watch and other device sessions are signed out immediately and are not restored if deletion is cancelled.",
        ),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-danger", "rr-button-sm")
        .disabled(step === "scheduling")
        .on("click", AccountMessage.ConfirmedDeletion())
        .children(step === "scheduling" ? "Scheduling" : "Schedule deletion (14-day grace)"),
      h.button
        .attr("type", "button")
        .class("rr-button", "rr-button-quiet", "rr-button-sm")
        .disabled(step === "scheduling")
        .on("click", AccountMessage.KeptAccount())
        .children("Keep account"),
    );

/**
 * The deletion part: the counts of the data, the export first link, and
 * the two-step schedule. A scheduled deletion shows its day and a cancel.
 */
const deletionPart = (
  h: Html.H<AccountMessage>,
  status: AccountDeletionStatus,
  step: DeletionStep,
) =>
  h.div.class("rr-account-part").children(
    h.h3.class("rr-account-title").children("Delete account"),
    h.p
      .class("rr-deletion-counts")
      .attr("data-counts", "")
      .children(deletionCountsText(status.counts)),
    status.scheduledFor === null
      ? h.div.class("rr-actions").children(
          h.a
            .attrs({ href: ACCOUNT_EXPORT_HREF, download: EXPORT_FILENAME })
            .class("rr-button", "rr-button-quiet", "rr-button-sm")
            .children(icon(h, "download", 14), "Export first"),
          step === "idle"
            ? h.button
                .attrs({ type: "button", "aria-expanded": "false" })
                .class("rr-button", "rr-button-quiet", "rr-button-sm")
                .on("click", AccountMessage.AskedDeletion())
                .children(icon(h, "trash", 14), "Delete account")
            : null,
        )
      : h.div
          .class("rr-account-row")
          .attr("data-deletion", "scheduled")
          .children(
            h.p
              .attr("role", "status")
              .class("rr-deletion-date")
              .children(`Deletion scheduled for ${isoDayText(status.scheduledFor)}`),
            h.button
              .attr("type", "button")
              .class("rr-button", "rr-button-sm")
              .disabled(step === "cancelling")
              .on("click", AccountMessage.ClickedCancelDeletion())
              .children(step === "cancelling" ? "Cancelling" : "Cancel deletion"),
          ),
    status.scheduledFor === null && (step === "confirming" || step === "scheduling")
      ? deletionConfirmation(h, step)
      : null,
  );

/**
 * The account, data and security card: the devices and sessions of
 * `GET /account/sessions` with a revoke for each other device, the export
 * of all data from `GET /account/export`, and the deletion of the account
 * with the counts of `GET /account/deletion`. A deletion needs two steps
 * and keeps a 14-day grace period, in which the runner can cancel it.
 */
export const AccountCard = Html.component({
  name: "AccountCard",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    revoking: Schema.NullOr(Schema.String),
    step: DeletionStep,
    failure: Schema.NullOr(Schema.String),
  }),
  message: AccountMessage,
  queries: {
    sessions: { query: ListAccountSessions, args: userQueryArgs },
    deletion: { query: GetAccountDeletion, args: userQueryArgs },
  },
})
  .make({
    init: () => ({ revoking: null, step: "idle" as const, failure: null }),
    update: {
      ClickedRevoke: ($, { sessionId }) =>
        $.model.revoking === null
          ? $.evolve({ revoking: sessionId, failure: null }).run(RevokeSession.make({ sessionId }))
          : $.evolve({}),
      RevokedSession: ($) => $.evolve({ revoking: null }),
      AskedDeletion: ($) => $.evolve({ step: "confirming", failure: null }),
      KeptAccount: ($) => $.evolve({ step: "idle" }),
      ConfirmedDeletion: ($) =>
        $.model.step === "confirming"
          ? $.evolve({ step: "scheduling", failure: null }).run(
              ChangeDeletion.make({ userId: $.props.userId, schedule: true }),
            )
          : $.evolve({}),
      ClickedCancelDeletion: ($) =>
        $.model.step === "idle"
          ? $.evolve({ step: "cancelling", failure: null }).run(
              ChangeDeletion.make({ userId: $.props.userId, schedule: false }),
            )
          : $.evolve({}),
      ChangedDeletion: ($) => $.evolve({ step: "idle" }),
      Failed: ($, { reason }) =>
        $.evolve({
          revoking: null,
          failure: reason,
          step: $.model.step === "scheduling" ? "confirming" : "idle",
        }),
    },
    view: (h, model) =>
      h.section
        .class("rr-card", "rr-card-pad", "rr-account")
        .attr("aria-label", "Account, data and security")
        .children(
          h.div.class("rr-card-head").children(cardHeading(h, "Account, data and security")),
          AsyncResult.match(h.queries.sessions, {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) => sessionsPart(h, value.sessions, model.revoking),
          }),
          exportPart(h),
          AsyncResult.match(h.queries.deletion, {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure)),
            onSuccess: ({ value }) => deletionPart(h, value, model.step),
          }),
          model.failure === null
            ? null
            : h.p
                .attr("role", "alert")
                .class("rr-alert")
                .style({ margin: "0" })
                .children(model.failure),
        ),
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListAccountSessions.layer,
        GetAccountDeletion.layer,
        RevokeSession.layer,
        ChangeDeletion.layer,
      ),
    ),
  );

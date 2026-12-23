/**
 * The account tab of the settings: the passkey and the active sessions
 * with a sign out for each other device, the privacy summary with the
 * export of all data and the archives of the recordings, and the scheduled deletion of the account with its
 * 14-day grace period.
 */
import {
  type AccountDeletionCounts,
  AccountDeletionStatus,
  type AccountSession,
} from "@leveret/contract/Account";
import type { ExportArchive, OversizedRun } from "@leveret/contract/AccountExport";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { focusWhenLost } from "../../focus.ts";
import { fileSizeText, shortDayText } from "../../format.ts";
import {
  accountExportHref,
  AccountTag,
  exportArchiveHref,
  GetAccountDeletion,
  GetSession,
  isOld,
  keptResult,
  LeveretClient,
  ListAccountSessions,
  ListExportArchives,
  shownValue,
  userQueryArgs,
} from "../../leveret.ts";
import { Writer } from "../../pageUser.ts";
import { PasskeyCheck } from "../../passkeyCheck.ts";
import { NO_ANSWER, send, writerOf } from "../../write.ts";
import { changesSession } from "../../sessionMarker.ts";
import { loading, oldBanner, readFailure } from "../../view.ts";
import { passkeyNotice, settingsTitle } from "./settingsView.ts";

/** The file name of the data export. */
const EXPORT_FILENAME = "leveret-export.json";

/** The deletion part of the card: no question, the open confirmation, or a request in flight. */
const DeletionStep = Schema.Literals(["idle", "confirming", "scheduling", "cancelling"]);

type DeletionStep = typeof DeletionStep.Type;

/** The step after a request that changed nothing. An open question stays open. */
const STEP_AFTER_REFUSAL: Readonly<Record<DeletionStep, DeletionStep>> = {
  idle: "idle",
  confirming: "confirming",
  scheduling: "confirming",
  cancelling: "idle",
};

/** The cards with an action that can need a passkey check. */
const CheckedCard = Schema.Literals(["privacy", "deletion"]);

type CheckedCard = typeof CheckedCard.Type;

/** The button that schedules the deletion. It is off during the request, so it loses the focus. */
const SCHEDULE_BUTTON = Html.ref("ScheduleDeletionButton", "button");

const AccountMessage = UiSchema.TaggedEnum({
  ClickedRevoke: { sessionId: Schema.String },
  RevokedSession: {},
  AskedDeletion: {},
  OpenedDeletion: { now: Schema.Finite },
  KeptAccount: {},
  ConfirmedDeletion: {},
  ClickedCancelDeletion: {},
  ChangedDeletion: { status: AccountDeletionStatus },
  ClickedDownload: { card: CheckedCard, href: Schema.String, filename: Schema.String },
  StartedDownload: {},
  DismissedPasskey: {},
  Failed: { reason: Schema.String },
});

type AccountMessage = typeof AccountMessage.Type;

/** Reads the time of the question, from which the confirmation shows the day of the deletion. */
const OpenDeletion = Command.make("leveret/OpenDeletion", {}, () =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => AccountMessage.OpenedDeletion({ now }))),
);

/**
 * The time between the schedule and the deletion of the data, as the API sets it. The API counts
 * from the schedule and not from the question, so the day before the schedule is an estimate.
 */
const GRACE_PERIOD_MS = 14 * 24 * 60 * 60 * 1000;

/** Revokes one session of another device with `DELETE /account/sessions/:sessionId`. */
class RevokeSession extends Command.Service<RevokeSession>()("leveret/RevokeSession", {
  args: { writer: Writer, sessionId: Schema.String },
  success: AccountMessage,
  invalidates: () => [AccountTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, sessionId }) =>
        send(writer, client.account.revokeSession({ params: { sessionId } }), {
          stored: () => AccountMessage.RevokedSession(),
          missing: () => AccountMessage.RevokedSession(),
          refused: (reason) => AccountMessage.Failed({ reason }),
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Schedules the deletion of the account with `POST /account/deletion`, or
 * cancels it with `DELETE /account/deletion`, and writes the new state into
 * the cache. The API ends other sessions of the user when it schedules a
 * deletion, so each tab of the browser checks its session again.
 */
class ChangeDeletion extends Command.Service<ChangeDeletion>()("leveret/ChangeDeletion", {
  args: { writer: Writer, schedule: Schema.Boolean },
  success: AccountMessage,
  invalidates: () => [AccountTag, GetSession],
  writes: (message, { writer: { userId } }) =>
    message._tag === "ChangedDeletion" ? [GetAccountDeletion.set({ userId }, message.status)] : [],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const { sendChecked } = yield* PasskeyCheck;
      const ends = {
        stored: (status: AccountDeletionStatus) => AccountMessage.ChangedDeletion({ status }),
        refused: (reason: string) => AccountMessage.Failed({ reason }),
      };
      return ({ writer, schedule }) =>
        (schedule
          ? sendChecked(writer, client.account.scheduleDeletion(), {
              ...ends,
              dismissed: () => AccountMessage.DismissedPasskey(),
            })
          : send(writer, client.account.cancelDeletion(), ends)
        ).pipe(changesSession);
    }),
  ).pipe(Layer.provide([LeveretClient.layer, PasskeyCheck.layer]));
}

/** Starts a download of the account, after the passkey check that it can need. */
class StartDownload extends Command.Service<StartDownload>()("leveret/StartDownload", {
  args: { writer: Writer, href: Schema.String, filename: Schema.String },
  success: AccountMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { linkIsOpen, sendChecked } = yield* PasskeyCheck;
      return ({ writer, href, filename }) =>
        sendChecked(writer, Effect.andThen(linkIsOpen, followDownload(href, filename)), {
          stored: () => AccountMessage.StartedDownload(),
          refused: (reason) => AccountMessage.Failed({ reason }),
          dismissed: () => AccountMessage.DismissedPasskey(),
        });
    }),
  ).pipe(Layer.provide(PasskeyCheck.layer));
}

/** Lets the browser download a path of this origin, as a click on a link does. */
const followDownload = (href: string, filename: string): Effect.Effect<void> =>
  Effect.sync(() => {
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.click();
  });

/**
 * A link that starts a download. The link keeps its address, and a click goes
 * through the passkey check. Without a filename the server names the file.
 */
const downloadLink = (
  h: Html.H<AccountMessage>,
  card: CheckedCard,
  href: string,
  filename: string,
) =>
  h.a
    .attrs({ href, download: filename })
    .on("click", AccountMessage.ClickedDownload({ card, href, filename }), {
      preventDefault: true,
    });

/** The access of each session scope. */
const SCOPE_NAMES: Readonly<Record<AccountSession["scope"], string>> = {
  full: "Full access",
  watch: "Watch access",
};

/** The day of an ISO timestamp as `31 Dec 2026` in UTC, or the text itself when it does not parse. */
const isoDayText = (iso: string): string =>
  Option.match(DateTime.make(iso), {
    onNone: () => iso,
    onSome: (date) => shortDayText(DateTime.toEpochMillis(date)),
  });

/** The kind of device of a session, from its scope and its label. */
const deviceKind = (session: AccountSession): "watch" | "phone" | "computer" => {
  if (session.scope === "watch") {
    return "watch";
  }
  return /iphone|ipad|phone|android/iu.test(session.label) ? "phone" : "computer";
};

/** The outline of each kind of device, from the session rows of the Paper design. */
const DEVICE_PATHS: Readonly<Record<"watch" | "phone" | "computer", ReadonlyArray<string>>> = {
  computer: [
    "M4.5 4h11A1.5 1.5 0 0 1 17 5.5V12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 12V5.5A1.5 1.5 0 0 1 4.5 4z",
    "M1.5 16h17",
  ],
  phone: ["M7.5 2h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", "M9 15.5h2"],
  watch: [
    "M7.5 5h5A2.5 2.5 0 0 1 15 7.5v5a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 5 12.5v-5A2.5 2.5 0 0 1 7.5 5z",
    "M7.5 5V2.5h5V5M7.5 15v2.5h5V15",
  ],
};

/** A 16 px line glyph on a 20 px grid. */
const glyph = <M>(h: Html.H<M>, paths: ReadonlyArray<string>, size = 16) =>
  h.svg
    .attrs({
      viewBox: "0 0 20 20",
      width: String(size),
      height: String(size),
      "aria-hidden": "true",
    })
    .children(
      Arr.map(paths, (d) =>
        h.path.key(d).attrs({
          d,
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      ),
    );

/** The verb that ends a session of another device: sign out a phone or computer, unpair a watch. */
const endVerb = (session: AccountSession, busy: boolean): string => {
  if (session.scope === "watch") {
    return busy ? "Unpairing" : "Unpair";
  }
  return busy ? "Signing out" : "Sign out";
};

/** One session row: the device, `This device`, the access and the day, and the end action. */
const sessionRow = (
  h: Html.H<AccountMessage>,
  session: AccountSession,
  revoking: string | null,
  old: boolean,
) =>
  h.li
    .key(session.id)
    .class("rr-set-session")
    .attr("data-current", session.current ? "true" : "false")
    .children(
      h.span.class("rr-set-item-glyph").children(glyph(h, DEVICE_PATHS[deviceKind(session)])),
      h.div
        .class("rr-set-row-text")
        .children(
          h.span
            .class("rr-set-session-name")
            .children(
              h.span.class("rr-set-row-name").children(session.label),
              session.current ? h.span.class("rr-set-tag").children("This device") : null,
            ),
          h.span
            .class("rr-set-row-detail")
            .children(
              h.span(SCOPE_NAMES[session.scope]),
              " ",
              h.span(`Added ${shortDayText(session.createdAt)}`),
            ),
        ),
      session.current
        ? h.span.class("rr-set-session-end").children("Current")
        : h.button
            .attrs({ type: "button", "aria-label": `${endVerb(session, false)} ${session.label}` })
            .class("rr-set-session-end")
            .disabled(old || revoking !== null)
            .on("click", AccountMessage.ClickedRevoke({ sessionId: session.id }))
            .children(endVerb(session, revoking === session.id)),
    );

/** The passkey glyph of the sign-in summary. */
const PASSKEY_PATHS: ReadonlyArray<string> = [
  "M6.5 3H5a2 2 0 0 0-2 2v1.5M13.5 3H15a2 2 0 0 1 2 2v1.5M6.5 17H5a2 2 0 0 1-2-2v-1.5M13.5 17H15a2 2 0 0 0 2-2v-1.5",
  "M7.5 7.5v1M12.5 7.5v1M10 7.5v3.5H9M7.5 13.2c1.4 1 3.6 1 5 0",
];

/** The sign-in card: the passkey, and one row per active session, the current one first. */
const signInCard = (
  h: Html.H<AccountMessage>,
  sessions: ReadonlyArray<AccountSession>,
  revoking: string | null,
  old: boolean,
) => {
  const current = Arr.filter(sessions, (session) => session.current);
  const others = Arr.filter(sessions, (session) => !session.current);
  return [
    h.div
      .class("rr-set-identity")
      .children(
        h.span.class("rr-set-identity-glyph").children(glyph(h, PASSKEY_PATHS, 20)),
        h.div
          .class("rr-set-row-text")
          .children(h.span.class("rr-set-identity-name").children("Signed in with a passkey")),
      ),
    h.div
      .class("rr-set-list-head")
      .children(
        h.h3.attr("id", "account-sessions").children("Active sessions"),
        h.span(`${sessions.length} ${sessions.length === 1 ? "device" : "devices"}`),
      ),
    h.ul
      .class("rr-set-sessions")
      .attr("aria-labelledby", "account-sessions")
      .children(
        Arr.map([...current, ...others], (session) => sessionRow(h, session, revoking, old)),
      ),
  ];
};

/** The download glyph of the export. */
const DOWNLOAD_PATHS: ReadonlyArray<string> = [
  "M10 3v9.5M6 8.5l4 4 4-4M3.5 14.5v1A1.5 1.5 0 0 0 5 17h10a1.5 1.5 0 0 0 1.5-1.5v-1",
];

/** One count with its noun, as `1 run` or `12 runs`. No line breaks between the two. */
const countText = (count: number, one: string, many: string): string =>
  `${count}\u00A0${count === 1 ? one : many}`;

/** The counts of the stored data, one text per kind. */
const storedParts = (counts: AccountDeletionCounts): ReadonlyArray<string> => [
  countText(counts.runs, "run", "runs"),
  countText(counts.routes, "route", "routes"),
  countText(counts.workouts, "workout", "workouts"),
  countText(counts.scheduledRuns, "scheduled run", "scheduled runs"),
  countText(counts.stretches, "stretch", "stretches"),
  countText(counts.shoes, "shoe", "shoes"),
];

/** The counts of the stored data, as `12 runs, 3 routes, 9 workouts`. */
const storedText = (counts: AccountDeletionCounts): string => Arr.join(storedParts(counts), ", ");

/** The name of an archive, as `Recordings 1 of 3`, or `Recordings` for the only one. */
const archiveName = (archive: ExportArchive, count: number): string =>
  count === 1 ? "Recordings" : `Recordings ${archive.index + 1} of ${count}`;

/** One download link for each archive of the recordings, with its size. */
const archiveLinks = (
  h: Html.H<AccountMessage>,
  archives: ReadonlyArray<ExportArchive>,
  userId: string,
) =>
  Arr.isReadonlyArrayEmpty(archives)
    ? null
    : h.ul
        .class("rr-set-archives")
        .children(
          Arr.map(archives, (archive) =>
            h.li
              .key(String(archive.index))
              .children(
                downloadLink(h, "privacy", exportArchiveHref(archive, userId), "").children(
                  glyph(h, DOWNLOAD_PATHS),
                  h.b(archiveName(archive, archives.length)),
                  h.span(fileSizeText(archive.bytes)),
                ),
              ),
          ),
        );

/** The runs whose files no archive can hold, with the size of these files. */
const oversizedFact = <M>(h: Html.H<M>, runs: ReadonlyArray<OversizedRun>) =>
  Arr.isReadonlyArrayEmpty(runs)
    ? null
    : h.dl
        .class("rr-set-facts")
        .children(
          h.div(
            h.dt("Too large to download"),
            h.dd(
              `${countText(runs.length, "run", "runs")}, ${fileSizeText(Arr.reduce(runs, 0, (sum, { bytes }) => sum + bytes))}`,
            ),
          ),
        );

/** The privacy card: the stored data and the export of all data. */
const privacyCard = (
  h: Html.H<AccountMessage>,
  userId: string,
  counts: AccountDeletionCounts | null,
  archives: View.Content<AccountMessage> | null,
  oversizedRuns: ReadonlyArray<OversizedRun>,
  noPasskey: boolean,
) =>
  h.section
    .class("rr-set-card")
    .attr("aria-label", "Privacy & data")
    .children(
      settingsTitle(h, "Privacy & data"),
      counts === null
        ? null
        : h.dl.class("rr-set-facts").children(h.div(h.dt("Stored"), h.dd(storedText(counts)))),
      downloadLink(h, "privacy", accountExportHref(userId), EXPORT_FILENAME)
        .class("rr-set-export")
        .children(
          h.span.class("rr-set-export-glyph").children(glyph(h, DOWNLOAD_PATHS)),
          h.span
            .class("rr-set-row-text")
            .children(
              h.b("Export data"),
              h.span("JSON file: runs, routes, workouts, plan and shoes"),
            ),
        ),
      archives,
      passkeyNotice(h, noPasskey),
      oversizedFact(h, oversizedRuns),
    );

/** The counts of the data that a deletion removes, as `12 runs, 3 routes, ...`. */
export const deletionCountsText = (counts: AccountDeletionCounts): string =>
  Arr.join([...storedParts(counts), countText(counts.sessions, "session", "sessions")], ", ");

/** One numbered step of the deletion: the number, the name and detail, and an action. */
const deletionStep = <M>(
  h: Html.H<M>,
  step: 1 | 2,
  name: string,
  detail: string,
  action: Html.Element<M, never, Html.Events, HTMLAnchorElement, "a"> | null,
) =>
  h.li
    .key(String(step))
    .class("rr-set-step")
    .attr("data-step", String(step))
    .children(
      h.span.class("rr-set-step-number").attr("aria-hidden", "true").children(String(step)),
      h.div
        .class("rr-set-row-text")
        .children(
          h.span.class("rr-set-row-name").children(name),
          h.span.class("rr-set-row-detail").children(detail),
        ),
      action,
    );

/** The confirmation of a deletion: what ends at once, the day of the deletion, and the actions. */
const deletionConfirmation = (
  h: Html.H<AccountMessage>,
  step: DeletionStep,
  askedAt: number | null,
  old: boolean,
) =>
  h.div
    .class("rr-set-confirm")
    .attrs({ role: "group", "aria-label": "Delete account" })
    .children(
      h.dl
        .class("rr-set-facts")
        .children(
          h.div(h.dt("Ends now"), h.dd("Watch, other sessions, MCP tokens")),
          h.div(h.dt("After a cancel"), h.dd("Sign in and pair again")),
          askedAt === null
            ? null
            : h.div(h.dt("Estimated deletion"), h.dd(shortDayText(askedAt + GRACE_PERIOD_MS))),
        ),
      h.button
        .ref(SCHEDULE_BUTTON)
        .attr("type", "button")
        .class("rr-set-btn", "rr-set-btn-danger", "rr-set-btn-wide")
        .disabled(old || step === "scheduling")
        .on("click", AccountMessage.ConfirmedDeletion())
        .children(step === "scheduling" ? "Scheduling" : "Schedule deletion"),
      h.button
        .attr("type", "button")
        .class("rr-set-btn", "rr-set-btn-wide")
        .disabled(step === "scheduling")
        .on("click", AccountMessage.KeptAccount())
        .children("Keep account"),
    );

/**
 * The deletion card: the counts of the data, the export first, and the
 * two-step schedule. A scheduled deletion shows its day and a cancel.
 */
const deletionCard = (
  h: Html.H<AccountMessage>,
  userId: string,
  status: AccountDeletionStatus,
  step: DeletionStep,
  askedAt: number | null,
  old: boolean,
  noPasskey: boolean,
) =>
  h.section
    .class("rr-set-card", "rr-set-danger-card")
    .attr("aria-label", "Delete account")
    .children(
      h.div
        .class("rr-set-row-text")
        .children(
          settingsTitle(h, "Delete account"),
          h.p
            .class("rr-set-row-detail")
            .attr("data-counts", "")
            .children(deletionCountsText(status.counts)),
        ),
      h.ol
        .class("rr-set-steps")
        .children(
          deletionStep(
            h,
            1,
            "Export data",
            "JSON file, recordings above",
            downloadLink(h, "deletion", accountExportHref(userId), EXPORT_FILENAME)
              .class("rr-set-btn", "rr-set-btn-sm")
              .children("Download"),
          ),
          status.scheduledFor === null
            ? deletionStep(h, 2, "Schedule deletion", "14-day grace period", null)
            : null,
        ),
      status.scheduledFor === null
        ? step === "confirming" || step === "scheduling"
          ? deletionConfirmation(h, step, askedAt, old)
          : h.button
              .attrs({ type: "button", "aria-expanded": "false" })
              .class("rr-set-btn", "rr-set-btn-danger", "rr-set-btn-wide")
              .on("click", AccountMessage.AskedDeletion())
              .children("Delete account")
        : h.div
            .class("rr-set-scheduled")
            .attr("data-deletion", "scheduled")
            .children(
              h.p
                .attr("role", "status")
                .children(`Deletion scheduled for ${isoDayText(status.scheduledFor)}`),
              h.button
                .attr("type", "button")
                .class("rr-set-btn", "rr-set-btn-wide")
                .disabled(old || step === "cancelling")
                .on("click", AccountMessage.ClickedCancelDeletion())
                .children(step === "cancelling" ? "Cancelling" : "Cancel deletion"),
            ),
      passkeyNotice(h, noPasskey),
    );

/**
 * The account tab: the passkey and the sessions of `GET /account/sessions`
 * with a sign out or unpair for each other device, the export
 * of all data from `GET /account/export` with its archives, and the deletion of the account
 * with the counts of `GET /account/deletion`. A deletion needs two steps
 * and keeps a 14-day grace period, in which the runner can cancel it.
 */
export const AccountCard = Html.component({
  name: "AccountCard",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({
    revoking: Schema.NullOr(Schema.String),
    step: DeletionStep,
    /** The time at which the runner opened the confirmation last. */
    askedAt: Schema.NullOr(Schema.Finite),
    /** The card of the download that waits for its passkey check. */
    downloading: Schema.NullOr(CheckedCard),
    /** The card of the last action, when its passkey check gave no passkey. */
    noPasskey: Schema.NullOr(CheckedCard),
    failure: Schema.NullOr(Schema.String),
  }),
  message: AccountMessage,
  // After Back or Forward, no command waits for the answer of a write.
  restore: ({ revoking, step, askedAt, failure }) => {
    const isWaiting = revoking !== null || step === "scheduling" || step === "cancelling";
    return {
      revoking: null,
      step: isWaiting ? "idle" : step,
      askedAt,
      downloading: null,
      noPasskey: null,
      failure: isWaiting ? NO_ANSWER : failure,
    };
  },
  queries: {
    sessions: { query: ListAccountSessions, args: userQueryArgs },
    deletion: { query: GetAccountDeletion, args: userQueryArgs },
    archives: { query: ListExportArchives, args: userQueryArgs },
  },
})
  .make({
    init: () => ({
      revoking: null,
      step: "idle" as const,
      askedAt: null,
      downloading: null,
      noPasskey: null,
      failure: null,
    }),
    update: {
      ClickedRevoke: ($, { sessionId }) =>
        $.model.revoking === null
          ? $.evolve({ revoking: sessionId, failure: null }).run(
              RevokeSession.make({ writer: writerOf($.props.userId), sessionId }),
            )
          : $.evolve({}),
      RevokedSession: ($) => $.evolve({ revoking: null }),
      AskedDeletion: ($) => $.evolve({ failure: null, noPasskey: null }).run(OpenDeletion.make({})),
      OpenedDeletion: ($, { now }) => $.evolve({ step: "confirming", askedAt: now }),
      KeptAccount: ($) => $.evolve({ step: "idle", noPasskey: null }),
      ConfirmedDeletion: ($) =>
        $.model.step === "confirming"
          ? $.evolve({ step: "scheduling", failure: null, noPasskey: null }).run(
              ChangeDeletion.make({ writer: writerOf($.props.userId), schedule: true }),
            )
          : $.evolve({}),
      ClickedCancelDeletion: ($) =>
        $.model.step === "idle"
          ? $.evolve({ step: "cancelling", failure: null }).run(
              ChangeDeletion.make({ writer: writerOf($.props.userId), schedule: false }),
            )
          : $.evolve({}),
      ChangedDeletion: ($) => $.evolve({ step: "idle" }),
      ClickedDownload: ($, { card, href, filename }) =>
        $.model.downloading !== null
          ? $.evolve({})
          : $.evolve({ downloading: card, failure: null, noPasskey: null }).run(
              StartDownload.make({ writer: writerOf($.props.userId), href, filename }),
            ),
      StartedDownload: ($) => $.evolve({ downloading: null }),
      DismissedPasskey: ($) => {
        const next = $.evolve({
          downloading: null,
          noPasskey: $.model.downloading ?? "deletion",
          step: STEP_AFTER_REFUSAL[$.model.step],
        });
        return $.model.step === "scheduling" ? next.run(focusWhenLost(SCHEDULE_BUTTON)) : next;
      },
      Failed: ($, { reason }) => {
        const next = $.evolve({
          revoking: null,
          downloading: null,
          failure: reason,
          step: STEP_AFTER_REFUSAL[$.model.step],
        });
        return $.model.step === "scheduling" ? next.run(focusWhenLost(SCHEDULE_BUTTON)) : next;
      },
    },
    view: (h, model) => {
      const counts = shownValue(h.queries.deletion)?.counts ?? null;
      return h.div.class("rr-set-account").children(
        h.div.class("rr-set-stack").children(
          h.section
            .class("rr-set-card")
            .attr("aria-label", "Account & sign-in")
            .children(
              h.div
                .class("rr-set-card-head")
                .children(
                  settingsTitle(h, "Account & sign-in"),
                  h.span.class("rr-set-chip").children("Passkey"),
                ),
              oldBanner(h, [h.queries.sessions], "sessions-old"),
              AsyncResult.match(keptResult(h.queries.sessions), {
                onInitial: () => loading(h),
                onFailure: (failure) => readFailure(h, AsyncResult.error(failure), "sessions"),
                onSuccess: ({ value }) =>
                  signInCard(h, value.sessions, model.revoking, isOld(h.queries.sessions)),
              }),
            ),
        ),
        h.div.class("rr-set-stack").children(
          privacyCard(
            h,
            h.props.userId,
            counts,
            AsyncResult.match(keptResult(h.queries.archives), {
              onInitial: () => loading(h),
              onFailure: (failure) => readFailure(h, AsyncResult.error(failure), "archives"),
              onSuccess: ({ value }) => archiveLinks(h, value.archives, h.props.userId),
            }),
            shownValue(h.queries.archives)?.oversizedRuns ?? [],
            model.noPasskey === "privacy",
          ),
          oldBanner(h, [h.queries.deletion, h.queries.archives], "data-old"),
          AsyncResult.match(keptResult(h.queries.deletion), {
            onInitial: () => loading(h),
            onFailure: (failure) => readFailure(h, AsyncResult.error(failure), "deletion"),
            onSuccess: ({ value }) =>
              deletionCard(
                h,
                h.props.userId,
                value,
                model.step,
                model.askedAt,
                isOld(h.queries.deletion),
                model.noPasskey === "deletion",
              ),
          }),
          model.failure === null
            ? null
            : h.p.attr("role", "alert").class("rr-alert", "rr-set-flush").children(model.failure),
        ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        ListAccountSessions.layer,
        GetAccountDeletion.layer,
        ListExportArchives.layer,
        RevokeSession.layer,
        ChangeDeletion.layer,
        StartDownload.layer,
      ),
    ),
  );

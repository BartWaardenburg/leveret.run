import { BadRequestError, TooManyRequestsError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { fieldError, formAlert } from "../alertView.ts";
import { focusWhenLost } from "../focus.ts";
import { LeveretClient } from "../leveret.ts";
import { Writer } from "../pageUser.ts";
import { send, writerOf } from "../write.ts";
import { AppRoute } from "../routes.ts";
import { ariaFlag } from "../view.ts";
import { stepCard, watchEmblem } from "./onboardingView.ts";

/** The length of a watch pairing code. */
const WATCH_CODE_LENGTH = 6;

/** The characters of a watch pairing code, as the API makes them. */
const WATCH_CODE_PATTERN = /^[2-9A-HJKMNP-Z]{6}$/u;

/**
 * The code as the runner typed it, cut to the code length. The Watch shows
 * the code in two groups, such as `482-973`, and the API reads it without
 * spaces or hyphens and in capitals, so the page shows it that way.
 */
export const normalizeWatchCode = (text: string): string =>
  Str.slice(0, WATCH_CODE_LENGTH)(Str.toUpperCase(Str.replace(/[\s-]+/gu, "")(text)));

/** The state of the pairing form. */
const PairingState = UiSchema.TaggedEnum({
  Idle: {},
  Claiming: { code: Schema.String },
  Paired: { deviceLabel: Schema.String },
  Invalid: {},
  Malformed: {},
  RateLimited: {},
  SignedOut: {},
  Unavailable: {},
});

type PairingState = typeof PairingState.Type;

const WatchMessage = UiSchema.TaggedEnum({
  UpdatedCode: { text: Schema.String },
  SubmittedCode: {},
  ClickedPairAnother: {},
  Claimed: { deviceLabel: Schema.String },
  RejectedCode: {},
  RateLimited: {},
  SignedOut: {},
  FailedClaim: {},
});

/** Sends one pairing code to the API. The signed-in user becomes the owner of the watch. */
class ClaimWatchCode extends Command.Service<ClaimWatchCode>()("leveret/ClaimWatchCode", {
  args: { writer: Writer, code: Schema.String },
  success: WatchMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ writer, code }) =>
        send(writer, client.auth.watchClaim({ payload: { code } }), {
          stored: ({ deviceLabel }) => WatchMessage.Claimed({ deviceLabel }),
          refused: (_reason, error) => {
            if (Schema.is(BadRequestError)(error)) {
              return WatchMessage.RejectedCode();
            }
            if (Schema.is(TooManyRequestsError)(error)) {
              return WatchMessage.RateLimited();
            }
            return Schema.is(Unauthorized)(error)
              ? WatchMessage.SignedOut()
              : WatchMessage.FailedClaim();
          },
        });
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** Why a pairing failed: the code is wrong, or the request did not get through. */
type Problem =
  | { readonly at: "code"; readonly text: string }
  | { readonly at: "form"; readonly text: string };

/** The problem of each failed state, or `null` for a state without one. */
const problemOf = (state: PairingState): Problem | null => {
  switch (state._tag) {
    case "Invalid":
      return { at: "code", text: "Code not valid or expired." };
    case "Malformed":
      return {
        at: "code",
        text: `Enter the ${WATCH_CODE_LENGTH} characters that the watch shows.`,
      };
    case "RateLimited":
      return { at: "form", text: "Too many attempts. Wait one minute and try again." };
    case "SignedOut":
      return { at: "form", text: "Signed out." };
    case "Unavailable":
      return { at: "form", text: "Leveret does not answer." };
    case "Idle":
    case "Claiming":
    case "Paired":
      return null;
  }
};

/** The ids of the hint and of the error that describe the code field. */
const CODE_HINT = "watch-code-hint";
const CODE_ERROR = "watch-code-error";

/** The code field, which takes the focus when the runner pairs another watch. */
const CODE_REF = Html.ref("WatchCode", "input");

/** The link to the runs, which takes the focus when the form goes away. */
const RUNS_REF = Html.ref("WatchPairedRuns", "a");

/** The form for the code that the watch shows. */
const pairingForm = (
  h: Html.H<typeof WatchMessage.Type>,
  { code, state }: { readonly code: string; readonly state: PairingState },
) => {
  const problem = problemOf(state);
  const claiming = state._tag === "Claiming";
  const wrongCode = problem?.at === "code";
  return h.form
    .key("form")
    .class("rr-onb-code")
    .attrs({ "aria-label": "Pair watch", novalidate: "" })
    .on("submit", () => WatchMessage.SubmittedCode())
    .children(
      h.p
        .attr("id", CODE_HINT)
        .class("rr-onb-hint")
        .children(`Enter the ${WATCH_CODE_LENGTH}-character code shown on your Watch`),
      h.label.class("rr-onb-code-panel").children(
        h.span.class("rr-onb-code-label").children("Pairing code"),
        h.input
          .ref(CODE_REF)
          .class("rr-onb-code-input")
          .attrs({
            type: "text",
            name: "code",
            autocomplete: "off",
            autocapitalize: "characters",
            spellcheck: "false",
            placeholder: "______",
            "aria-invalid": ariaFlag(wrongCode),
            "aria-describedby": wrongCode ? `${CODE_ERROR} ${CODE_HINT}` : CODE_HINT,
          })
          .value(code)
          .on("input", ({ value }) => WatchMessage.UpdatedCode({ text: value })),
      ),
      problem === null
        ? null
        : problem.at === "code"
          ? fieldError(h, CODE_ERROR, problem.text)
          : formAlert(h, problem.text),
      h.button
        .attr("type", "submit")
        .class("rr-onb-primary")
        .disabled(claiming)
        .children(claiming ? "Pairing" : "Pair watch"),
    );
};

/** What the card shows after a pairing: the watch, the way to the runs, and another pairing. */
const pairedView = (h: Html.H<typeof WatchMessage.Type>, deviceLabel: string) =>
  h.div
    .key("paired")
    .class("rr-onb-code")
    .children(
      h.p
        .attrs({ id: "watch-paired", role: "status" })
        .class("rr-onb-paired")
        .children(h.i.attr("aria-hidden", "true"), `Paired: ${deviceLabel}`),
      h.a
        .ref(RUNS_REF)
        .attrs({ href: AppRoute.Runs.href(), "aria-describedby": "watch-paired" })
        .class("rr-onb-primary")
        .children("Go to runs"),
      h.button
        .attr("type", "button")
        .class("rr-onb-secondary")
        .on("click", WatchMessage.ClickedPairAnother())
        .children("Pair another watch"),
    );

/**
 * The pairing of an Apple Watch: the runner types the code that the watch
 * shows, and the API gives the watch a session of the runner.
 */
export const WatchPage = Html.component({
  name: "WatchPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ code: Schema.String, state: PairingState }),
  message: WatchMessage,
  // After Back or Forward, no command waits for the answer of a claim.
  restore: (model) =>
    model.state._tag === "Claiming" ? { ...model, state: PairingState.Unavailable() } : model,
})
  .make({
    init: () => ({ code: "", state: PairingState.Idle() }),
    update: {
      UpdatedCode: ($, { text }) => $.evolve({ code: normalizeWatchCode(text) }),
      SubmittedCode: ($) => {
        if ($.model.state._tag === "Claiming") {
          return $.evolve({});
        }
        const code = $.model.code;
        return WATCH_CODE_PATTERN.test(code)
          ? $.evolve({ state: PairingState.Claiming({ code }) }).run(
              ClaimWatchCode.make({ writer: writerOf($.props.userId), code }),
            )
          : $.evolve({ state: PairingState.Malformed() });
      },
      Claimed: ($, { deviceLabel }) =>
        $.evolve({ code: "", state: PairingState.Paired({ deviceLabel }) }).run(
          focusWhenLost(RUNS_REF),
        ),
      ClickedPairAnother: ($) =>
        $.evolve({ code: "", state: PairingState.Idle() }).run(focusWhenLost(CODE_REF)),
      RejectedCode: ($) => $.evolve({ state: PairingState.Invalid() }),
      RateLimited: ($) => $.evolve({ state: PairingState.RateLimited() }),
      SignedOut: ($) => $.evolve({ state: PairingState.SignedOut() }),
      FailedClaim: ($) => $.evolve({ state: PairingState.Unavailable() }),
    },
    head: () => [Head.title("Watch")],
    view: (h, model) =>
      h.section.class("rr-page", "rr-onb", "rr-onb-single").children(
        stepCard(h, {
          step: 3,
          heading: "h1",
          state: model.state._tag === "Paired" ? "done" : "todo",
          emblem: watchEmblem(h),
          title: "Pair your Watch",
          body:
            model.state._tag === "Paired"
              ? pairedView(h, model.state.deviceLabel)
              : pairingForm(h, model),
        }),
      ),
  })
  .pipe(Component.provide(ClaimWatchCode.layer));

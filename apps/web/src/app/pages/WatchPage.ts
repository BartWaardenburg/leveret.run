import { BadRequestError, TooManyRequestsError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LeveretClient } from "../leveret.ts";
import { asUser } from "../pageUser.ts";
import { AppRoute } from "../routes.ts";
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
  Claimed: { deviceLabel: Schema.String },
  RejectedCode: {},
  RateLimited: {},
  SignedOut: {},
  FailedClaim: {},
});

/** Sends one pairing code to the API. The signed-in user becomes the owner of the watch. */
class ClaimWatchCode extends Command.Service<ClaimWatchCode>()("leveret/ClaimWatchCode", {
  args: { userId: Schema.String, code: Schema.String },
  success: WatchMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return ({ userId, code }) =>
        client.auth.watchClaim({ payload: { code } }).pipe(
          Effect.match({
            onSuccess: (result) => WatchMessage.Claimed({ deviceLabel: result.deviceLabel }),
            onFailure: (error) => {
              if (Schema.is(BadRequestError)(error)) {
                return WatchMessage.RejectedCode();
              }
              if (Schema.is(TooManyRequestsError)(error)) {
                return WatchMessage.RateLimited();
              }
              if (Schema.is(Unauthorized)(error)) {
                return WatchMessage.SignedOut();
              }
              return WatchMessage.FailedClaim();
            },
          }),
          asUser(userId),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The alert text of each failed state, or `null` for a state without an alert. */
const alertText = (state: PairingState): string | null => {
  switch (state._tag) {
    case "Invalid":
      return "Code not valid or expired.";
    case "Malformed":
      return `Enter the ${WATCH_CODE_LENGTH} characters that the watch shows.`;
    case "RateLimited":
      return "Too many attempts. Wait one minute and try again.";
    case "SignedOut":
      return "Signed out.";
    case "Unavailable":
      return "The API does not answer.";
    case "Idle":
    case "Claiming":
    case "Paired":
      return null;
  }
};

/**
 * The pairing of an Apple Watch: the runner types the code that the watch
 * shows, and the API gives the watch a session of the runner.
 */
export const WatchPage = Html.component({
  name: "WatchPage",
  props: Schema.Struct({ userId: Schema.String }),
  model: Schema.Struct({ code: Schema.String, state: PairingState }),
  message: WatchMessage,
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
              ClaimWatchCode.make({ userId: $.props.userId, code }),
            )
          : $.evolve({ state: PairingState.Malformed() });
      },
      Claimed: ($, { deviceLabel }) =>
        $.evolve({ code: "", state: PairingState.Paired({ deviceLabel }) }),
      RejectedCode: ($) => $.evolve({ state: PairingState.Invalid() }),
      RateLimited: ($) => $.evolve({ state: PairingState.RateLimited() }),
      SignedOut: ($) => $.evolve({ state: PairingState.SignedOut() }),
      FailedClaim: ($) => $.evolve({ state: PairingState.Unavailable() }),
    },
    head: () => [Head.title("Watch")],
    view: (h, model) => {
      const alert = alertText(model.state);
      const claiming = model.state._tag === "Claiming";
      const paired = model.state._tag === "Paired" ? model.state.deviceLabel : null;
      return h.section.class("rr-page", "rr-onb", "rr-onb-single").children(
        stepCard(h, {
          step: 3,
          heading: "h1",
          state: paired === null ? "todo" : "done",
          emblem: watchEmblem(h),
          title: "Pair your Watch",
          sentence: "Open Leveret on your Apple Watch and enter the code it shows.",
          body: [
            h.form
              .class("rr-onb-code")
              .attrs({ "aria-label": "Pair watch", novalidate: "" })
              .on("submit", () => WatchMessage.SubmittedCode())
              .children(
                h.label.class("rr-onb-code-panel").children(
                  h.span.class("rr-onb-code-label").children("Pairing code"),
                  h.input
                    .class("rr-onb-code-input")
                    .attrs({
                      type: "text",
                      name: "code",
                      autocomplete: "off",
                      autocapitalize: "characters",
                      spellcheck: "false",
                      placeholder: "482973",
                      "aria-invalid": `${alert !== null && model.state._tag !== "SignedOut"}`,
                    })
                    .value(model.code)
                    .on("input", ({ value }) => WatchMessage.UpdatedCode({ text: value })),
                  paired === null
                    ? null
                    : h.span
                        .attr("role", "status")
                        .class("rr-onb-paired")
                        .children(h.i.attr("aria-hidden", "true"), `Paired: ${paired}`),
                ),
                h.button
                  .attr("type", "submit")
                  .class("rr-onb-primary")
                  .disabled(claiming)
                  .children(claiming ? "Pairing" : "Pair watch"),
              ),
            alert === null ? null : h.p.attr("role", "alert").class("rr-onb-alert").children(alert),
          ],
          foot:
            paired === null
              ? "The code works for a few minutes. The Watch makes a new one."
              : h.a.attr("href", AppRoute.Runs.href()).children("Go to runs"),
        }),
      );
    },
  })
  .pipe(Component.provide(ClaimWatchCode.layer));

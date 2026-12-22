import * as Schema from "effect/Schema";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { RunPasskeyCeremony } from "./passkeyCeremony.ts";

const AgainMessage = UiSchema.TaggedEnum({
  ClickedSignIn: {},
  SucceededPasskey: {},
  FailedPasskey: { message: Schema.String },
});

/**
 * The banner of a page whose session ended while it was open. The sign-in
 * runs in the page, without a navigation, so the App keeps the page and its
 * unsaved changes for the same user.
 */
export const SignInAgain = Html.component({
  name: "SignInAgain",
  model: Schema.Struct({ working: Schema.Boolean, failure: Schema.NullOr(Schema.String) }),
  message: AgainMessage,
})
  .make({
    init: () => ({ working: false, failure: null }),
    update: {
      ClickedSignIn: ($) =>
        $.evolve({ working: true, failure: null }).run(
          RunPasskeyCeremony.make({ action: "signIn" }).pipe(
            Command.map((result) =>
              result._tag === "SucceededPasskey"
                ? AgainMessage.SucceededPasskey()
                : AgainMessage.FailedPasskey({ message: result.message }),
            ),
          ),
        ),
      SucceededPasskey: ($) => $.evolve({ working: false }),
      FailedPasskey: ($, { message }) => $.evolve({ working: false, failure: message }),
    },
    view: (h, model) =>
      h.div
        .attrs({ role: "alert", "data-state": "signed-out" })
        .class("rr-banner")
        .children(
          h.b("Signed out."),
          model.failure === null ? null : h.span.children(model.failure),
          h.button
            .attr("type", "button")
            .disabled(model.working)
            .on("click", AgainMessage.ClickedSignIn())
            .children(model.working ? "Signing in" : "Sign in with passkey"),
        ),
  })
  .pipe(Component.provide(RunPasskeyCeremony.layer));

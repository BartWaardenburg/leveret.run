import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { formAlert } from "../alertView.ts";
import { GetSession, sessionUserId } from "../leveret.ts";
import { RunPasskeyCeremony } from "../passkeyCeremony.ts";
import { AppRoute } from "../routes.ts";
import { apiAlert, loading } from "../view.ts";
import { optionCard, stepCard, syncEmblem, watchEmblem } from "./onboardingView.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The passkey ceremony: a status shows below the buttons, and a failure above them. */
const SignInModel = UiSchema.TaggedEnum({
  Idle: {},
  Working: { action: Schema.Literals(["register", "signIn"]) },
  Failed: { message: Schema.String },
});

const SignInMessage = UiSchema.TaggedEnum({
  ClickedRegister: {},
  ClickedSignIn: {},
  SucceededPasskey: {},
  FailedPasskey: { message: Schema.String },
});

const statusLine = <M>(h: Html.H<M>, model: typeof SignInModel.Type) =>
  SignInModel.match(model, {
    Idle: () => null,
    Working: ({ action }) =>
      h.p
        .attr("role", "status")
        .class("rr-onb-status")
        .children(action === "register" ? "Creating account" : "Signing in"),
    Failed: () => null,
  });

/**
 * The onboarding in three steps: passkey sign-in and account creation, the
 * import of earlier runs, and the pairing of the Watch. A success goes to
 * the runs. A signed-in user sees no ceremony buttons, so a second account
 * is never created by mistake. The import and the pairing need a session,
 * so their links show only for a signed-in user. `checking` is `true` while
 * the App does not know if another tab changed the session. No button shows
 * then, so a click never makes a second account.
 */
export const SignInPage = Html.component({
  name: "SignInPage",
  props: Schema.Struct({ checking: Schema.Boolean }),
  model: SignInModel,
  message: SignInMessage,
  // After Back or Forward, no command waits for the passkey any more.
  restore: (model) => (model._tag === "Working" ? SignInModel.Idle() : model),
  queries: { session: { query: GetSession, args: () => ({}) } },
})
  .make({
    init: () => SignInModel.Idle(),
    update: {
      ClickedRegister: ($) =>
        $.set(SignInModel.Working({ action: "register" })).run(
          RunPasskeyCeremony.make({ action: "register" }),
        ),
      ClickedSignIn: ($) =>
        $.set(SignInModel.Working({ action: "signIn" })).run(
          RunPasskeyCeremony.make({ action: "signIn" }),
        ),
      SucceededPasskey: ($) =>
        $.set(SignInModel.Idle()).run(AppNavigation.Runs.push({ search: {} }).pipe(Command.asNoop)),
      FailedPasskey: ($, { message }) => $.set(SignInModel.Failed({ message })),
    },
    head: () => [Head.title("Sign in")],
    view: (h, model) => {
      const working = model._tag === "Working";
      const checking = h.props.checking;
      const signedIn =
        !checking &&
        AsyncResult.isSuccess(h.queries.session) &&
        sessionUserId(h.queries.session.value) !== null;
      return h.section.class("rr-page", "rr-onb").children(
        h.div.class("rr-onb-head").children(h.h1.children("Welcome to Leveret")),
        h.div.class("rr-onb-steps").children(
          stepCard(h, {
            step: 1,
            heading: "h2",
            state: signedIn ? "done" : "todo",
            emblem: leveretMark(h, 56),
            title: "Sign in",
            body: checking
              ? loading(h)
              : AsyncResult.match(h.queries.session, {
                  onInitial: () => loading(h),
                  onFailure: () => apiAlert(h),
                  onSuccess: ({ value }) =>
                    sessionUserId(value) === null
                      ? [
                          model._tag === "Failed" ? formAlert(h, model.message) : null,
                          h.button
                            .attr("type", "button")
                            .class("rr-onb-primary")
                            .disabled(working)
                            .on("click", SignInMessage.ClickedSignIn())
                            .children(icon(h, "passkey", 18), "Sign in with passkey"),
                          h.button
                            .attr("type", "button")
                            .class("rr-onb-secondary")
                            .disabled(working)
                            .on("click", SignInMessage.ClickedRegister())
                            .children("Create account with passkey"),
                          statusLine(h, model),
                        ]
                      : [
                          h.a
                            .attr("href", AppRoute.Runs.href())
                            .class("rr-onb-primary")
                            .children("Go to runs"),
                          h.p
                            .attr("data-state", "signed-in")
                            .class("rr-onb-note")
                            .children(icon(h, "check", 16), "Signed in"),
                        ],
                }),
          }),
          stepCard(h, {
            step: 2,
            heading: "h2",
            state: "todo",
            emblem: syncEmblem(h),
            title: "Bring in your recent runs",
            body: signedIn
              ? optionCard(h, AppRoute.Import.href(), icon(h, "import", 20), "Upload .fit files")
              : null,
          }),
          stepCard(h, {
            step: 3,
            heading: "h2",
            state: "todo",
            emblem: watchEmblem(h),
            title: "Pair your Watch",
            body: signedIn
              ? optionCard(h, AppRoute.Watch.href(), icon(h, "watch", 20), "Enter the Watch code")
              : null,
          }),
        ),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetSession.layer, RunPasskeyCeremony.layer)));

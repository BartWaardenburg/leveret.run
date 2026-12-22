import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetSession } from "../leveret.ts";
import { RunPasskeyCeremony } from "../passkeyCeremony.ts";
import { AppRoute } from "../routes.ts";
import { apiAlert, loading } from "../view.ts";
import { faceGlyph, optionCard, stepCard, syncEmblem, watchEmblem } from "./onboardingView.ts";

const AppNavigation = Router.navigable(AppRoute);

/** What the sign-in page shows below the buttons. */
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
    Failed: ({ message }) => h.p.attr("role", "alert").class("rr-onb-alert").children(message),
  });

/**
 * The onboarding in three steps: passkey sign-in and account creation, the
 * import of earlier runs, and the pairing of the Watch. A success goes to
 * the runs. A signed-in user sees no ceremony buttons, so a second account
 * is never created by mistake. The import and the pairing need a session,
 * so their links show only for a signed-in user.
 */
export const SignInPage = Html.component({
  name: "SignInPage",
  model: SignInModel,
  message: SignInMessage,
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
        $.set(SignInModel.Idle()).run(AppNavigation.Runs.push().pipe(Command.asNoop)),
      FailedPasskey: ($, { message }) => $.set(SignInModel.Failed({ message })),
    },
    head: () => [Head.title("Sign in")],
    view: (h, model) => {
      const working = model._tag === "Working";
      const signedIn = AsyncResult.isSuccess(h.queries.session) && h.queries.session.value !== null;
      return h.section.class("rr-page", "rr-onb").children(
        h.div
          .class("rr-onb-head")
          .children(
            h.h1.children("Three short steps, then you run."),
            h.p.children("It takes about a minute.", h.br, "You can change everything later."),
          ),
        h.div.class("rr-onb-steps").children(
          stepCard(h, {
            step: 1,
            heading: "h2",
            state: signedIn ? "done" : "todo",
            emblem: leveretMark(h, 56),
            title: "Welcome to Leveret",
            sentence: "Your plan, your runs and your Watch in one calm place. Sign in to begin.",
            body: AsyncResult.match(h.queries.session, {
              onInitial: () => loading(h),
              onFailure: () => apiAlert(h),
              onSuccess: ({ value }) =>
                value === null
                  ? [
                      h.button
                        .attr("type", "button")
                        .class("rr-onb-primary")
                        .disabled(working)
                        .on("click", SignInMessage.ClickedSignIn())
                        .children(icon(h, "passkey", 18), "Sign in with passkey"),
                      h.p
                        .class("rr-onb-note")
                        .children(faceGlyph(h), "Face ID, Touch ID or a security key"),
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
            foot: "No password to make or remember.",
          }),
          stepCard(h, {
            step: 2,
            heading: "h2",
            state: "todo",
            emblem: syncEmblem(h),
            title: "Bring in your recent runs",
            sentence: "Runs from your Watch arrive on their own. Older runs come in as .fit files.",
            body: signedIn
              ? optionCard(
                  h,
                  AppRoute.Import.href(),
                  icon(h, "import", 20),
                  "Upload .fit files",
                  "Each file becomes one run.",
                )
              : null,
            foot: ".fit files up to 12 MB each.",
          }),
          stepCard(h, {
            step: 3,
            heading: "h2",
            state: "todo",
            emblem: watchEmblem(h),
            title: "Pair your Watch",
            sentence: "Open Leveret on your Apple Watch. It shows a six-character code.",
            body: signedIn
              ? optionCard(
                  h,
                  AppRoute.Watch.href(),
                  icon(h, "watch", 20),
                  "Enter the Watch code",
                  "The Watch joins this account.",
                )
              : null,
            foot: "The code works for a few minutes. The Watch makes a new one.",
          }),
        ),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetSession.layer, RunPasskeyCeremony.layer)));

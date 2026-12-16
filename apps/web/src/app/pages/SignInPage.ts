import { leveretMark } from "@leveret/ui/components/LeveretMark";
import { BadRequestError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetSession, LeveretClient, RunsTag, SessionTag, verifyPasskey } from "../leveret.ts";
import { PasskeyFailed, Passkeys } from "../passkeys.ts";
import { AppRoute } from "../routes.ts";
import { apiAlert, loading } from "../view.ts";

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

/** The text of a failed ceremony. */
const failureMessage = (error: unknown): string => {
  if (Schema.is(PasskeyFailed)(error) || Schema.is(BadRequestError)(error)) {
    return error.message;
  }
  if (Schema.is(Unauthorized)(error)) {
    return "The passkey was not accepted.";
  }
  return "The API does not answer.";
};

/** The two passkey ceremonies of the page. */
const PasskeyAction = Schema.Literals(["register", "signIn"]);

/**
 * Runs one passkey ceremony: options from the API, the ceremony of the
 * browser, then the check by the API, which sets the session cookie. The
 * page reads no session token: the `/api` proxy keeps it from the browser.
 */
class RunPasskeyCeremony extends Command.Service<RunPasskeyCeremony>()(
  "leveret/RunPasskeyCeremony",
  {
    args: { action: PasskeyAction },
    success: SignInMessage,
    invalidates: () => [SessionTag, RunsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      const passkeys = yield* Passkeys;
      const http = yield* HttpClient.HttpClient;
      const verify = (
        action: "register" | "signIn",
        challengeId: string,
        response: Record<string, unknown>,
      ) =>
        verifyPasskey(action, { challengeId, response }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
      const register = Effect.gen(function* () {
        const options = yield* client.auth.registerOptions({ payload: {} });
        const response = yield* passkeys.register(options.options);
        yield* verify("register", options.challengeId, response);
      });
      const signIn = Effect.gen(function* () {
        const options = yield* client.auth.loginOptions();
        const response = yield* passkeys.authenticate(options.options);
        yield* verify("signIn", options.challengeId, response);
      });
      return ({ action }) =>
        (action === "register" ? register : signIn).pipe(
          Effect.match({
            onSuccess: () => SignInMessage.SucceededPasskey(),
            onFailure: (error) => SignInMessage.FailedPasskey({ message: failureMessage(error) }),
          }),
        );
    }),
  );
}

const statusLine = <M>(h: Html.H<M>, model: typeof SignInModel.Type) =>
  SignInModel.match(model, {
    Idle: () => null,
    Working: ({ action }) =>
      h.p
        .attr("role", "status")
        .class("rr-muted")
        .style({ margin: "0" })
        .children(action === "register" ? "Creating account" : "Signing in"),
    Failed: ({ message }) =>
      h.p.attr("role", "alert").class("rr-alert").style({ margin: "0" }).children(message),
  });

/**
 * Passkey sign-in and account creation. A success goes to the runs. A
 * signed-in user sees no ceremony buttons, so a second account is never
 * created by mistake.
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
        $.set(SignInModel.Idle()).run(AppNavigation.Home.push().pipe(Command.asNoop)),
      FailedPasskey: ($, { message }) => $.set(SignInModel.Failed({ message })),
    },
    head: () => [Head.title("Sign in")],
    view: (h, model) => {
      const working = model._tag === "Working";
      return h.section.class("rr-page", "rr-center").children(
        h.div.class("rr-card", "rr-auth-card").children(
          leveretMark(h, 48),
          h.h1("Sign in"),
          AsyncResult.match(h.queries.session, {
            onInitial: () => loading(h),
            onFailure: () => apiAlert(h),
            onSuccess: ({ value }) =>
              value === null
                ? h.div
                    .class("rr-auth-actions")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("rr-button")
                        .disabled(working)
                        .on("click", SignInMessage.ClickedSignIn())
                        .children("Sign in with passkey"),
                      h.button
                        .attr("type", "button")
                        .class("rr-button", "rr-button-quiet")
                        .disabled(working)
                        .on("click", SignInMessage.ClickedRegister())
                        .children("Create account with passkey"),
                      statusLine(h, model),
                    )
                : h.p
                    .attr("data-state", "signed-in")
                    .class("rr-muted")
                    .children(
                      "Signed in. ",
                      h.a
                        .attr("href", AppRoute.Home.href())
                        .style({ fontWeight: "500" })
                        .children("Go to runs"),
                      ". Use Sign out to change account.",
                    ),
          }),
        ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetSession.layer, RunPasskeyCeremony.layer).pipe(
        Layer.provide([LeveretClient.layer, Passkeys.layerBrowser]),
      ),
    ),
  );

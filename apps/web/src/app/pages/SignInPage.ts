import { icon } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Arr from "effect/Array";
import { BadRequestError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema, type View } from "effect/ui";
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

/** The number of steps of the onboarding. */
const STEP_COUNT = 3;

/** The head of a step card: `Step 2 of 3` and the progress bar of the three steps. */
const stepTop = <M>(h: Html.H<M>, step: number) =>
  h.div.class("rr-step-top").children(
    h.span(`Step ${step} of ${STEP_COUNT}`),
    h.span
      .class("rr-progress")
      .attr("aria-hidden", "true")
      .children(
        Arr.makeBy(STEP_COUNT, (index) =>
          h.span.key(String(index)).attr("data-on", index < step ? "true" : "false"),
        ),
      ),
  );

/** One card of the onboarding: the step, a mark, the title, the body and a quiet foot line. */
const stepCard = <M>(
  h: Html.H<M>,
  step: number,
  state: "todo" | "done",
  mark: View.Content<M>,
  title: string,
  lead: string,
  body: View.Content<M>,
  foot: string,
) =>
  h.article
    .key(String(step))
    .class("rr-card", "rr-step-card")
    .attrs({ "data-state": state, "aria-labelledby": `step-${step}` })
    .children(
      stepTop(h, step),
      h.div
        .style({ display: "grid", gap: "8px" })
        .children(
          h.span.class("rr-step-icon").attr("aria-hidden", "true").children(mark),
          h.h2.attr("id", `step-${step}`).children(title),
          h.p(lead),
        ),
      h.div.style({ display: "grid", alignContent: "start", gap: "10px" }).children(body),
      h.p.class("rr-step-foot").children(foot),
    );

/**
 * The onboarding in three steps: passkey sign-in and account creation, the
 * import of earlier runs, and the pairing of the Watch. A success goes to
 * the runs. A signed-in user sees no ceremony buttons, so a second account
 * is never created by mistake.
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
      const signedIn = AsyncResult.isSuccess(h.queries.session) && h.queries.session.value !== null;
      return h.section.class("rr-page").children(
        h.div
          .class("rr-page-head")
          .children(h.h1.class("rr-page-title").children("Three short steps, then you run")),
        h.div.class("rr-steps3").children(
          stepCard(
            h,
            1,
            signedIn ? "done" : "todo",
            leveretMark(h, 40),
            "Sign in",
            "Your runs and your Watch in one calm place.",
            AsyncResult.match(h.queries.session, {
              onInitial: () => loading(h),
              onFailure: () => apiAlert(h),
              onSuccess: ({ value }) =>
                value === null
                  ? h.div.class("rr-auth-actions").children(
                      h.button
                        .attr("type", "button")
                        .class("rr-button")
                        .disabled(working)
                        .on("click", SignInMessage.ClickedSignIn())
                        .children(icon(h, "passkey", 17), "Sign in with passkey"),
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
                        h.span.class("rr-done").children(icon(h, "check", 15), "Signed in. "),
                        h.a
                          .attr("href", AppRoute.Home.href())
                          .style({ fontWeight: "500" })
                          .children("Go to runs"),
                        ". Use Sign out to change account.",
                      ),
            }),
            "Face ID, Touch ID or your security key. No password.",
          ),
          stepCard(
            h,
            2,
            "todo",
            icon(h, "sync", 36),
            "Bring in your runs",
            "Runs from your Watch arrive on their own. Older runs come in as .fit files.",
            h.a
              .class("rr-button", "rr-button-quiet")
              .attr("href", AppRoute.Import.href())
              .children(icon(h, "import", 17), "Upload .fit files"),
            ".fit files up to 12 MB each.",
          ),
          stepCard(
            h,
            3,
            "todo",
            icon(h, "watch", 36),
            "Pair your Watch",
            "Open Leveret on your Apple Watch. It shows a six-character code.",
            h.a
              .class("rr-button", "rr-button-quiet")
              .attr("href", AppRoute.Watch.href())
              .children(icon(h, "watch", 17), "Enter the Watch code"),
            "The code works for a few minutes. The Watch makes a new one.",
          ),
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

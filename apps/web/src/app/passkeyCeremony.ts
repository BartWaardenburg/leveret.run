import { BadRequestError, TooManyRequestsError, Unauthorized } from "@leveret/contract/Errors";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Command, UiSchema } from "effect/ui";
import {
  ApiUnavailable,
  GetSession,
  LeveretClient,
  verifyPasskey,
  withAnswerLimit,
  writeFailureText,
} from "./leveret.ts";
import { PasskeyDismissed, PasskeyFailed, Passkeys } from "./passkeys.ts";
import { changesSession } from "./sessionMarker.ts";

/** The result of a passkey ceremony. */
const CeremonyResult = UiSchema.TaggedEnum({
  SucceededPasskey: {},
  FailedPasskey: { message: Schema.String },
});

/**
 * The text of a new account without an answer. The account can exist, and a
 * second registration makes a second one. The sign-in tells which it is.
 */
const UNSURE_ACCOUNT = "Leveret does not answer. Try to sign in with the new passkey first.";

/** The text of a failed ceremony. */
const failureMessage = (error: unknown): string => {
  if (Schema.is(Schema.Union([PasskeyFailed, PasskeyDismissed, BadRequestError]))(error)) {
    return error.message;
  }
  if (Schema.is(Unauthorized)(error)) {
    return "The passkey was not accepted.";
  }
  if (Schema.is(TooManyRequestsError)(error)) {
    return writeFailureText(error);
  }
  return "Leveret does not answer.";
};

/** The two passkey ceremonies. */
const PasskeyAction = Schema.Literals(["register", "signIn"]);

/**
 * Runs one passkey ceremony: options from the API, the ceremony of the
 * browser, then the check by the API, which sets the session cookie. The
 * page reads no session token: the `/api` proxy keeps it from the browser. The
 * App reads the data of the pages again after the answer for the new session.
 * Each request has a time limit. The dialog has none here: the browser applies
 * the limit that is in the options of the API.
 */
export class RunPasskeyCeremony extends Command.Service<RunPasskeyCeremony>()(
  "leveret/RunPasskeyCeremony",
  {
    args: { action: PasskeyAction },
    success: CeremonyResult,
    invalidates: () => [GetSession],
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
          withAnswerLimit(),
          Effect.provideService(HttpClient.HttpClient, http),
          changesSession,
        );
      const register = Effect.gen(function* () {
        const options = yield* client.auth.registerOptions({ payload: {} }).pipe(withAnswerLimit());
        const response = yield* passkeys.register(options.options);
        yield* verify("register", options.challengeId, response).pipe(
          Effect.catchIf(Schema.is(ApiUnavailable), () =>
            Effect.fail(new PasskeyFailed({ message: UNSURE_ACCOUNT })),
          ),
        );
      });
      const signIn = Effect.gen(function* () {
        const options = yield* client.auth.loginOptions().pipe(withAnswerLimit());
        const response = yield* passkeys.authenticate(options.options);
        yield* verify("signIn", options.challengeId, response);
      });
      return ({ action }) =>
        (action === "register" ? register : signIn).pipe(
          Effect.match({
            onSuccess: () => CeremonyResult.SucceededPasskey(),
            onFailure: (error) => CeremonyResult.FailedPasskey({ message: failureMessage(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide([LeveretClient.layer, Passkeys.layerBrowser]));
}

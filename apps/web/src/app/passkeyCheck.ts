/**
 * The passkey check before a sensitive action (ADR 0009). The API refuses the
 * action with `PasskeyCheckRequired` when the last check of the session is too
 * old. `sendChecked` then asks for the passkey and sends the action again, so
 * the runner clicks one time.
 */
import { PasskeyCheckRequired, TooManyRequestsError } from "@leveret/contract/Errors";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Subscription } from "effect/ui";
import { LeveretClient, withAnswerLimit } from "./leveret.ts";
import type { Writer } from "./pageUser.ts";
import { NO_PASSKEY, PasskeyDismissed, PasskeyFailed, Passkeys } from "./passkeys.ts";
import { type Ends, sendUnlimited } from "./write.ts";

const LIMIT_TEXT = "Too many passkey checks. Try again later, or sign out and sign in again.";

const makePasskeyCheck = Effect.gen(function* () {
  const client = yield* LeveretClient;
  const passkeys = yield* Passkeys;
  /** The number of times that the runner left a page with sensitive actions. */
  const leaves = yield* SubscriptionRef.make(0);

  /** Asks for a passkey of the user of the session. The runner can take as long as the browser allows. */
  const confirm = Effect.gen(function* () {
    const { challengeId, options } = yield* client.auth.checkOptions().pipe(withAnswerLimit());
    const response = yield* passkeys.authenticate(options);
    yield* client.auth.checkVerify({ payload: { challengeId, response } }).pipe(withAnswerLimit());
  }).pipe(
    // A new sign-in is a check too, so it works before the limit ends.
    Effect.catchIf(Schema.is(TooManyRequestsError), () =>
      Effect.fail(new PasskeyFailed({ message: LIMIT_TEXT })),
    ),
  );

  /** Fails when the runner leaves the page after leave number `count`, also when that already happened. */
  const leftSince = (count: number) =>
    SubscriptionRef.changes(leaves).pipe(
      Stream.filter((now) => now !== count),
      Stream.runHead,
      Effect.andThen(Effect.fail(new PasskeyDismissed({ message: NO_PASSKEY }))),
    );

  /**
   * Runs a request, and runs it one more time after the check that the API
   * asked for. When the runner leaves the page before the end of the check,
   * the dialog closes and the request does not run again.
   */
  const guard = <A, E, R>(request: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const count = yield* SubscriptionRef.get(leaves);
      const limited = withAnswerLimit()(request);
      return yield* Effect.catchIf(limited, Schema.is(PasskeyCheckRequired), () =>
        Effect.andThen(Effect.raceFirst(leftSince(count), confirm), limited),
      );
    });

  /**
   * `send` for a sensitive action. `dismissed` is its end when the check gave
   * no passkey, or when the runner left the page: nothing changed on the server.
   */
  const sendChecked = <A, E, R, Stored, Refused, Dismissed, Conflicted = never>(
    writer: Writer,
    request: Effect.Effect<A, E, R>,
    {
      dismissed,
      ...ends
    }: Ends<A, unknown, Stored, Refused, Conflicted, never> & {
      readonly dismissed: () => Dismissed;
    },
  ): Effect.Effect<Stored | Refused | Dismissed | Conflicted, never, R> =>
    sendUnlimited(
      writer,
      guard(request).pipe(
        Effect.map(ends.stored),
        Effect.catchIf(Schema.is(PasskeyDismissed), () => Effect.sync(dismissed)),
      ),
      { ...ends, stored: (end) => end },
    );

  /** Fails with `PasskeyCheckRequired` when a link needs a check first, because a link cannot read the error. */
  const linkIsOpen = Effect.flatMap(client.auth.checkStatus(), ({ needed }) =>
    needed
      ? Effect.fail(new PasskeyCheckRequired({ message: "This download needs a passkey check." }))
      : Effect.void,
  );

  return { sendChecked, linkIsOpen, leave: SubscriptionRef.update(leaves, (count) => count + 1) };
});

/** The passkey check of the session of the page. */
export class PasskeyCheck extends Context.Service<
  PasskeyCheck,
  Effect.Success<typeof makePasskeyCheck>
>()("@leveret/web/PasskeyCheck") {
  static readonly layer = Layer.effect(PasskeyCheck, makePasskeyCheck).pipe(
    Layer.provide([LeveretClient.layer, Passkeys.layerBrowser]),
  );
}

/**
 * Closes an open passkey check. The settings run it while the account tab does
 * not show, so no action starts from a tab that the runner left. The cards of
 * the tab get the same `PasskeyCheck` from its layer.
 */
export const closedPasskeyCheck: Subscription.Subscription<never, PasskeyCheck> = Subscription.make(
  "leveret/closedPasskeyCheck",
  Stream.unwrap(Effect.map(PasskeyCheck, ({ leave }) => Stream.fromEffectDrain(leave))),
);

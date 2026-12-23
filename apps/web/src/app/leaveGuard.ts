/**
 * The guard of a page with unsaved changes. Each form marks its changes with
 * `unsavedChanges`. While a form does, the router stops each navigation of
 * the runner, and the browser warns before the page closes. The runner stays
 * on the page, or leaves without the changes.
 */
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Router, Subscription, UiAtom, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

/** The choices of the dialog. */
interface LeaveChoices<M> {
  readonly stay: M;
  readonly leave: M;
}

/** The dialog for a runner who leaves unsaved changes, open as a modal while `open`. Escape stays. */
export const leaveDialog = <M>(
  h: Html.H<M>,
  open: boolean,
  choices: LeaveChoices<M>,
): Html.Element<M, never, Html.EventsOf<"dialog">, HTMLDialogElement, "dialog"> =>
  h.dialog
    .class("rr-dialog")
    .attr("aria-label", "Unsaved changes")
    .modal(open)
    .on("cancel", () => choices.stay, { preventDefault: true })
    .children(
      open
        ? h.div
            .class("rr-dialog-body")
            .children(
              h.h2("Unsaved changes"),
              h.div
                .class("rr-dialog-actions")
                .children(
                  h.button
                    .attr("type", "button")
                    .class("rr-button", "rr-button-quiet")
                    .on("click", choices.leave)
                    .children("Leave"),
                  h.button
                    .attr("type", "button")
                    .class("rr-button")
                    .attr("autofocus", "")
                    .on("click", choices.stay)
                    .children("Stay"),
                ),
            )
        : null,
    );

/** The number of forms with unsaved changes on the page that shows. */
const unsavedForms = Atom.make(0).pipe(Atom.keepAlive);

/** The number of unsaved forms, for a component that asks the question itself. */
export const UnsavedForms = UiAtom.share(unsavedForms, {
  name: "UnsavedForms",
  schema: Schema.Int,
});

/** Counts a form as long as the subscription runs. */
const countForm = Subscription.make(
  "leveret/countForm",
  Stream.callback<never, never, AtomRegistry.AtomRegistry>(() =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      yield* Effect.acquireRelease(
        Effect.sync(() => registry.update(unsavedForms, (forms) => forms + 1)),
        () => Effect.sync(() => registry.update(unsavedForms, (forms) => forms - 1)),
      );
    }),
  ),
);

/** The mark of a form with unsaved changes. It shows nothing. */
const UnsavedMark = Html.component({
  name: "UnsavedMark",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: () => [countForm],
  view: (h) => h.span.attr("hidden", ""),
});

/**
 * The mark of a form while it has unsaved changes, else nothing. A hidden
 * page gives no mark: its changes stay there while the runner signs in again.
 */
export const unsavedChanges = <M>(
  h: Html.H<M>,
  active: boolean,
): ReturnType<typeof UnsavedMark<M>> | null => (active ? UnsavedMark(h, { key: "unsaved" }) : null);

const LeaveMessage = UiSchema.TaggedEnum({
  Stopped: { attempt: Router.Attempt },
  Stayed: {},
  Left: {},
  Retried: {},
  WaitedForPage: {},
});

/** The time in which the browser leaves the page or moves in its history. */
const LEAVE_TIME = "1 second";

const WaitForPage = Command.make("leveret/WaitForPage", { args: {} }, () =>
  Effect.sleep(LEAVE_TIME),
);

/** The number of guards that the router still has. */
const heldGuards = Atom.make(0).pipe(Atom.keepAlive);

/**
 * Stops each navigation as long as the subscription runs. The scope closes in
 * reverse order, so `heldGuards` counts a guard until the router let it go.
 */
const holdGuard = Subscription.make(
  "leveret/holdGuard",
  Stream.callback<Router.Attempt, never, AtomRegistry.AtomRegistry | Router.Router>((attempts) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const router = yield* Router.Router;
      yield* Effect.acquireRelease(
        Effect.sync(() => registry.update(heldGuards, (guards) => guards + 1)),
        () => Effect.sync(() => registry.update(heldGuards, (guards) => guards - 1)),
      );
      yield* router.block("unsaved-changes", (attempt) => Queue.offerUnsafe(attempts, attempt));
    }),
  ).pipe(Stream.map((attempt) => LeaveMessage.Stopped({ attempt }))),
);

/**
 * Waits until the router has no guard. A guard goes away some renders and
 * some tasks of the browser after its form has no changes, and their number
 * depends on the time that each render takes.
 */
const guardsReleased = (registry: AtomRegistry.AtomRegistry): Effect.Effect<void> =>
  AtomRegistry.toStream(registry, heldGuards).pipe(
    Stream.takeUntil((guards) => guards === 0),
    Stream.runDrain,
  );

/** Sends a stopped navigation again after the guard that stopped it is gone. */
class RetryAfterGuard extends Command.Service<RetryAfterGuard>()("leveret/RetryAfterGuard", {
  args: { attempt: Router.Attempt },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const router = yield* Router.Router;
      return ({ attempt }) => Effect.andThen(guardsReleased(registry), router.retry(attempt));
    }),
  );
}

/** Sends the stopped navigation again. The router follows a link at once, and the browser does the others later. */
const retry = (attempt: Router.Attempt) =>
  RetryAfterGuard.make({ attempt }).pipe(
    Command.map(() =>
      attempt._tag === "Navigate" ? LeaveMessage.WaitedForPage() : LeaveMessage.Retried(),
    ),
  );

/**
 * Guards the page while it is mounted. After `Leave` the guard is off for the
 * stopped navigation only. A navigation that keeps the page keeps its changes.
 */
const LeaveQuestion = Html.component({
  name: "LeaveQuestion",
  model: Schema.Struct({ attempt: Schema.NullOr(Router.Attempt), off: Schema.Boolean }),
  message: LeaveMessage,
})
  .make({
    init: () => ({ attempt: null, off: false }),
    update: {
      Stopped: ($, { attempt }) => $.evolve({ attempt: () => attempt }),
      Stayed: ($) => $.evolve({ attempt: () => null }),
      Left: ($) =>
        $.model.attempt === null
          ? $.evolve({})
          : $.set({ attempt: null, off: true }).run(retry($.model.attempt)),
      Retried: ($) =>
        $.evolve({}).run(
          WaitForPage.make({}).pipe(Command.map(() => LeaveMessage.WaitedForPage())),
        ),
      WaitedForPage: ($) => $.evolve({ off: false }),
    },
    subscriptions: ({ model }) => [!model.off && holdGuard],
    view: (h, model) =>
      leaveDialog(h, model.attempt !== null, {
        stay: LeaveMessage.Stayed(),
        leave: LeaveMessage.Left(),
      }),
  })
  .pipe(Component.provide(RetryAfterGuard.layer));

/**
 * The guard of the App. It is outside the pages, so the question also shows
 * for a form in a hidden tab, and one question covers all forms of a page.
 */
export const LeaveGuard = Html.component({
  name: "LeaveGuard",
  model: Schema.Null,
  message: Schema.Never,
  reads: { forms: UnsavedForms },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => h.div.children(h.reads.forms > 0 ? LeaveQuestion(h, { key: "question" }) : null),
});

/** Waits until no guard stops a navigation. A component that uses `afterGuard` provides its layer. */
export class WaitForGuard extends Command.Service<WaitForGuard>()("leveret/WaitForGuard", {
  args: {},
}) {
  static readonly layer = this.toLayer(
    Effect.map(AtomRegistry.AtomRegistry, (registry) => () => guardsReleased(registry)),
  );
}

/**
 * Sends the message of `f` when the guard is gone. The update that asks for it
 * must leave no form with unsaved changes. A page that leaves after a save or
 * a sign-out navigates on this message: the guard would stop a navigation of
 * the same update.
 */
export const afterGuard = <M>(
  f: () => M,
): Command.Mapped<ReturnType<typeof WaitForGuard.make>, M> => Command.map(WaitForGuard.make({}), f);

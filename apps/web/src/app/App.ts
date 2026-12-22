import { Unauthorized } from "@leveret/contract/Errors";
import { AppShell } from "@leveret/ui/components/AppShell";
import { icon, type RailIconName } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription, UiSchema, type View } from "effect/ui";
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html";
import { GetSession, LeveretClient, RunsTag, sessionUserId, SessionTag } from "./leveret.ts";
import { FitnessPage } from "./pages/FitnessPage.ts";
import { ImportPage } from "./pages/ImportPage.ts";
import { PlanPage } from "./pages/PlanPage.ts";
import { PreparePage } from "./pages/PreparePage.ts";
import { RunReviewPage } from "./pages/RunReviewPage.ts";
import { RunRibbon } from "./pages/review/RunRibbon.ts";
import { RunsPage } from "./pages/RunsPage.ts";
import { SettingsPage } from "./pages/SettingsPage.ts";
import { SignInPage } from "./pages/SignInPage.ts";
import { WatchPage } from "./pages/WatchPage.ts";
import { SessionEnd } from "./pageUser.ts";
import { AppRoute } from "./routes.ts";
import { PlanRibbon } from "./PlanRibbon.ts";
import { SignInAgain } from "./SignInAgain.ts";
import { TelemetryRibbon } from "./TelemetryRibbon.ts";
import { apiAlert, loading, pageHeading, signInPrompt } from "./view.ts";

const AppNavigation = Router.navigable(AppRoute);

/** One link of the icon rail. */
interface RailLink {
  readonly href: string;
  readonly label: string;
  readonly icon: RailIconName;
}

/** The links at the top of the icon rail, in the order of the Paper design. */
const NAV_LINKS: ReadonlyArray<RailLink> = [
  { href: AppRoute.Plan.href(), label: "Plan", icon: "plan" },
  { href: AppRoute.Prepare.href(), label: "Prepare", icon: "routes" },
  { href: AppRoute.Runs.href(), label: "Runs", icon: "runs" },
  { href: AppRoute.Fitness.href(), label: "Fitness", icon: "fitness" },
];

/** The link at the foot of the rail: the watch glyph opens the settings, as in the Paper design. */
const FOOT_LINKS: ReadonlyArray<RailLink> = [
  { href: AppRoute.Settings.href(), label: "Settings", icon: "watch" },
];

/**
 * The rail link that a route highlights. A run review and the FIT import
 * belong to the runs. The watch pairing belongs to the settings.
 */
const currentLink = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => AppRoute.Runs.href(),
    Runs: () => AppRoute.Runs.href(),
    RunReview: () => AppRoute.Runs.href(),
    Import: () => AppRoute.Runs.href(),
    Fitness: () => AppRoute.Fitness.href(),
    Prepare: () => AppRoute.Prepare.href(),
    RouteBuilder: () => AppRoute.Prepare.href(),
    Plan: () => AppRoute.Plan.href(),
    Settings: () => AppRoute.Settings.href(),
    Watch: () => AppRoute.Settings.href(),
    SignIn: () => AppRoute.SignIn.href(),
    NotFound: () => "",
  });

/** The state of the sign-out button. A failure keeps the session and offers a retry. */
const SignOutState = UiSchema.TaggedEnum({
  Idle: {},
  Working: {},
  Failed: {},
});

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  OpenedSession: { userId: Schema.String },
  EndedSession: {},
  CheckedSession: {},
  ChangedVisibility: { visible: Schema.Boolean },
  FocusedWindow: {},
  ClickedSignOut: {},
  SignedOut: {},
  FailedSignOut: {},
});

/**
 * Ends the session of the browser. A 401 means that the session already
 * ended. A success writes the signed-out session into the cache at once, so
 * no protected page shows the data of the user while the session refetches.
 * Any other failure keeps the session.
 */
class SignOut extends Command.Service<SignOut>()("leveret/SignOut", {
  success: AppMessage,
  invalidates: () => [SessionTag, RunsTag],
  writes: (message) => (message._tag === "SignedOut" ? [GetSession.set({}, null)] : []),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        client.auth.logout().pipe(
          Effect.match({
            onSuccess: () => AppMessage.SignedOut(),
            onFailure: (error) =>
              Schema.is(Unauthorized)(error) ? AppMessage.SignedOut() : AppMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Reads the session again: after an API answer that the session ended, and
 * when the runner comes back to a page of a user. Another tab can change the
 * session in the meantime.
 */
class CheckSession extends Command.Service<CheckSession>()("leveret/CheckSession", {
  success: AppMessage,
  invalidates: () => [GetSession],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() => Effect.succeed(AppMessage.CheckedSession())),
  );
}

/** Each API answer that the session of the browser ended. */
const endedSessions = Subscription.make(
  "ended-sessions",
  Stream.unwrap(
    Effect.map(SessionEnd, (ended) =>
      Stream.map(Stream.fromPubSub(ended), () => AppMessage.EndedSession()),
    ),
  ),
);

/** The moments at which the runner comes back to the page: it becomes visible, or it gets the focus. */
const returnsToPage = [
  HtmlSubscription.onVisibility((visible) => AppMessage.ChangedVisibility({ visible })),
  HtmlSubscription.onWindow("focus", AppMessage.FocusedWindow()),
];

/** The title of a page that shows the data of one user, or `null` for a public page. */
const protectedTitle = (route: AppRoute): string | null =>
  AppRoute.match(route, {
    Home: () => "Runs",
    Runs: () => "Runs",
    RunReview: () => "Run",
    Import: () => "Import",
    Fitness: () => "Fitness",
    Prepare: () => "Prepare",
    RouteBuilder: () => "New route",
    Plan: () => "Plan",
    Settings: () => "Settings",
    Watch: () => "Watch",
    SignIn: () => null,
    NotFound: () => null,
  });

/**
 * The telemetry ribbon of a page that shows the data of one user, or
 * `null` on a public page, without a session, and on the settings, whose
 * head shows the CP instead. The plan page and the review of a run have
 * their own ribbons, and the Fitness page has the fitness cells, as in the
 * Paper design. The prepare page and the route builder render their own
 * ribbons, because their cells follow the chosen tab and the draft.
 */
const ribbonFor = <M>(h: Html.H<M>, userId: string | null, route: AppRoute) => {
  if (
    userId === null ||
    protectedTitle(route) === null ||
    route._tag === "Prepare" ||
    route._tag === "RouteBuilder"
  ) {
    return null;
  }
  switch (route._tag) {
    case "Settings":
      return null;
    case "Plan":
      return PlanRibbon(h, { key: `plan-ribbon-${userId}`, props: { userId } });
    case "RunReview":
      return RunRibbon(h, {
        key: `ribbon-${userId}-${route.params.runId}`,
        props: { userId, runId: route.params.runId },
      });
    case "Fitness":
      return TelemetryRibbon(h, {
        key: `ribbon-${userId}`,
        props: { userId, variant: "fitness" },
      });
    default:
      return TelemetryRibbon(h, { key: `ribbon-${userId}`, props: { userId } });
  }
};

/** The session of the browser as the `session` query holds it. */
type SessionResult = AsyncResult.AsyncResult<
  typeof GetSession.success.Type,
  typeof GetSession.error.Type
>;

/**
 * The user of the active session, or `null` while there is none. A check
 * that gets no answer keeps the user of the last answer, so a page stays
 * open while the device is offline.
 */
const activeUserId = (session: SessionResult): string | null =>
  Option.match(AsyncResult.value(session), {
    onNone: () => null,
    onSome: sessionUserId,
  });

/**
 * Tells if a session ended while its page was open: after the page opened in
 * this tab, or during the server render. The runner then signs in on the page.
 */
const sessionEnded = (session: SessionResult, lastUserId: string | null): boolean =>
  lastUserId !== null || Option.contains(AsyncResult.value(session), "ended");

/** The notice of a protected page without an active session, or `null` with one. */
const sessionNotice = <M>(h: Html.H<M>, session: SessionResult, ended: boolean) =>
  AsyncResult.match(session, {
    onInitial: () => null,
    onFailure: () => apiAlert(h),
    onSuccess: ({ value }) => {
      if (sessionUserId(value) !== null) {
        return null;
      }
      return ended ? SignInAgain(h, { key: "sign-in-again" }) : signInPrompt(h);
    },
  });

/**
 * A page that shows the data of one user. It shows only for the user of the
 * active session. Each user gets a separate instance and separate cache
 * entries, so no page shows the data of a previous user.
 *
 * `lastUserId` is the user whose session ended without a sign-out in this
 * tab. The page of that user stays mounted and hidden, so its unsaved
 * changes are there when the same user signs in again. A sign-in of another
 * user removes the page.
 */
const signedInPage = <M, R>(
  h: Html.H<M>,
  session: SessionResult,
  lastUserId: string | null,
  title: string,
  page: (userId: string) => View.Content<M, R>,
) => {
  const active = activeUserId(session);
  const userId = active ?? lastUserId;
  return h.div.children(
    active === null
      ? h.div
          .key("notice")
          .class("rr-page")
          .children(
            sessionNotice(h, session, sessionEnded(session, lastUserId)),
            pageHeading(h, title),
            AsyncResult.isInitial(session) ? loading(h) : null,
          )
      : null,
    userId === null
      ? null
      : h.div
          .key("page")
          .attr("hidden", active === null ? "" : undefined)
          .children(page(userId)),
  );
};

/**
 * The sign-out action: the button, and the alert of a failed sign-out. The
 * rail shows it as an icon with a tooltip, the onboarding top bar as text.
 */
const signOutAction = (
  h: Html.H<typeof AppMessage.Type>,
  signOut: typeof SignOutState.Type,
  variant: "rr-rail-action" | "rr-onb-signout",
) =>
  h.div.style({ position: "relative" }).children(
    h.button
      .attr("type", "button")
      .class(variant)
      .disabled(signOut._tag === "Working")
      .on("click", AppMessage.ClickedSignOut())
      .children(
        variant === "rr-rail-action" ? icon(h, "signOut", 18) : null,
        variant === "rr-rail-action"
          ? h.span.class("rr-rail-tip").children("Sign out")
          : "Sign out",
      ),
    signOut._tag === "Failed"
      ? h.p
          .attr("role", "alert")
          .class("rr-rail-alert")
          .children("Sign out failed. You are still signed in. Try again.")
      : null,
  );

/**
 * The top bar of the onboarding as in the Paper design: the Leveret lockup,
 * and the sign-out of a signed-in user. The onboarding has no rail.
 */
const onboardingBar = (
  h: Html.H<typeof AppMessage.Type>,
  action: View.Content<typeof AppMessage.Type> | null,
) =>
  h.header
    .class("rr-onb-bar")
    .children(
      h.a
        .attr("href", AppRoute.Home.href())
        .class("rr-onb-lockup")
        .children(leveretMark(h, 28), h.span("Leveret")),
      action,
    );

/**
 * The root of the web application: the icon rail shell around the page of
 * the current route, with the telemetry ribbon above a page of a signed-in
 * user. The entry module provides only the platform services: the Router,
 * the `HttpClient` and the Atom registry. A component that reads an Atom,
 * such as the saved power zones, fails when the registry is not ready at its
 * mount. A Layer that the App provides is still in build at that time on a
 * slow device, so the registry must come from above the App.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    signOut: SignOutState,
    /** The user of the last session, or `null` before a session and after a sign-out. */
    lastUserId: Schema.NullOr(Schema.String),
    /** Tells if the page is on the screen. A browser tab in the background hides it. */
    visible: Schema.Boolean,
  }),
  message: AppMessage,
  queries: { session: { query: GetSession, args: () => ({}) } },
})
  .make({
    init: ($) => ({
      route: $.props.route,
      signOut: SignOutState.Idle(),
      lastUserId: null,
      visible: true,
    }),
    update: {
      ChangedRoute: ($, { route }) => $.evolve({ route }),
      OpenedSession: ($, { userId }) => $.evolve({ lastUserId: userId }),
      EndedSession: ($) => $.evolve({}).run(CheckSession.make()),
      CheckedSession: ($) => $.evolve({}),
      ChangedVisibility: ($, { visible }) => {
        const next = $.evolve({ visible });
        return visible && !$.model.visible ? next.run(CheckSession.make()) : next;
      },
      FocusedWindow: ($) => $.evolve({}).run(CheckSession.make()),
      ClickedSignOut: ($) => $.evolve({ signOut: SignOutState.Working() }).run(SignOut.make()),
      SignedOut: ($) =>
        $.evolve({ signOut: SignOutState.Idle(), lastUserId: null }).run(
          AppNavigation.SignIn.push().pipe(Command.asNoop),
        ),
      FailedSignOut: ($) => $.evolve({ signOut: SignOutState.Failed() }),
    },
    subscriptions: ({ model, queries }) => {
      const userId = activeUserId(queries.session);
      return [
        Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
        endedSessions,
        ...(model.lastUserId === null ? [] : returnsToPage),
        ...(userId === null
          ? []
          : [
              Subscription.make("open-session", userId, (id) =>
                Stream.succeed(AppMessage.OpenedSession({ userId: id })),
              ),
            ]),
      ];
    },
    head: ({ model, queries }) => {
      const title = protectedTitle(model.route);
      return [
        Head.titleTemplate((text) => `Leveret: ${text}`),
        HtmlHead.lang("en"),
        ...(model.route._tag === "NotFound" ? [Head.title("Not found")] : []),
        ...(title !== null && activeUserId(queries.session) === null ? [Head.title(title)] : []),
      ];
    },
    view: (h, { route, signOut, lastUserId }) => {
      const session = h.queries.session;
      const key = (userId: string, page: AppRoute) => `${userId}${AppRoute.printPath(page)}`;
      if (route._tag === "SignIn") {
        return h.div
          .class("rr-onb-frame")
          .children(
            onboardingBar(
              h,
              activeUserId(session) === null ? null : signOutAction(h, signOut, "rr-onb-signout"),
            ),
            h.main.class("rr-onb-main").children(SignInPage(h, { key: AppRoute.printPath(route) })),
          );
      }
      return AppShell(h, {
        props: { links: NAV_LINKS, footLinks: FOOT_LINKS, current: currentLink(route) },
        slots: {
          actions:
            activeUserId(session) !== null
              ? signOutAction(h, signOut, "rr-rail-action")
              : sessionEnded(session, lastUserId)
                ? null
                : h.a
                    .attrs({
                      href: AppRoute.SignIn.href(),
                      "aria-current":
                        currentLink(route) === AppRoute.SignIn.href() ? "page" : undefined,
                    })
                    .class("rr-rail-action")
                    .children(
                      icon(h, "signIn", 18),
                      h.span.class("rr-rail-tip").children("Sign in"),
                    ),
          ribbon: ribbonFor(h, activeUserId(session), route),
          content: h.div(
            AppRoute.match(route, {
              Home: (page) =>
                signedInPage(h, session, lastUserId, "Runs", (userId) =>
                  RunsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Runs: (page) =>
                signedInPage(h, session, lastUserId, "Runs", (userId) =>
                  RunsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              RunReview: (page) =>
                signedInPage(h, session, lastUserId, "Run", (userId) =>
                  RunReviewPage(h, {
                    key: key(userId, page),
                    props: { userId, runId: page.params.runId },
                  }),
                ),
              Import: (page) =>
                signedInPage(h, session, lastUserId, "Import", (userId) =>
                  ImportPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Fitness: (page) =>
                signedInPage(h, session, lastUserId, "Fitness", (userId) =>
                  FitnessPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Prepare: (page) =>
                signedInPage(h, session, lastUserId, "Prepare", (userId) =>
                  PreparePage(h, {
                    key: key(userId, page),
                    props: { userId, builder: false, saved: page.search.saved ?? null },
                  }),
                ),
              RouteBuilder: (page) =>
                signedInPage(h, session, lastUserId, "New route", (userId) =>
                  PreparePage(h, {
                    key: key(userId, page),
                    props: { userId, builder: true, saved: null },
                  }),
                ),
              Plan: (page) =>
                signedInPage(h, session, lastUserId, "Plan", (userId) =>
                  PlanPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Settings: (page) =>
                signedInPage(h, session, lastUserId, "Settings", (userId) =>
                  SettingsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Watch: (page) =>
                signedInPage(h, session, lastUserId, "Watch", (userId) =>
                  WatchPage(h, { key: key(userId, page), props: { userId } }),
                ),
              SignIn: (page) => SignInPage(h, { key: AppRoute.printPath(page) }),
              NotFound: () =>
                h.div
                  .class("rr-page")
                  .children(
                    pageHeading(h, "Not found"),
                    h.p.class("rr-muted").children("Page not found."),
                  ),
            }),
          ),
        },
      });
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetSession.layer, SignOut.layer, CheckSession.layer, SessionEnd.layer),
    ),
  );

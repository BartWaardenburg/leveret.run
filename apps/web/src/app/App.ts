import { Unauthorized } from "@leveret/contract/Errors";
import { AppShell } from "@leveret/ui/components/AppShell";
import { icon, type RailIconName } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema, type View } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { GetSession, LeveretClient, RunsTag, SessionTag } from "./leveret.ts";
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
import { AppRoute } from "./routes.ts";
import { PlanRibbon } from "./PlanRibbon.ts";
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

/** The user of the active session, or `null` while there is none. */
const activeUserId = (session: SessionResult): string | null =>
  AsyncResult.isSuccess(session) && session.value !== null ? session.value.userId : null;

/**
 * A page that shows the data of one user. It renders only for the user of
 * the active session. Each user gets a separate instance and separate
 * cache entries, so no page shows the data of a previous user.
 */
const signedInPage = <M, A>(
  h: Html.H<M>,
  session: SessionResult,
  title: string,
  page: (userId: string) => A,
) =>
  AsyncResult.match(session, {
    onInitial: () => h.div.class("rr-page").children(pageHeading(h, title), loading(h)),
    onFailure: () => h.div.class("rr-page").children(apiAlert(h), pageHeading(h, title)),
    onSuccess: ({ value }) =>
      value === null
        ? h.div.class("rr-page").children(signInPrompt(h), pageHeading(h, title))
        : page(value.userId),
  });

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
 * user. The entry module provides only the platform services:
 * the Router and the `HttpClient`. The App holds the Atom registry, so
 * state that a page shares through an Atom, such as the saved power zones,
 * stays while the runner moves between pages.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute, signOut: SignOutState }),
  message: AppMessage,
  queries: { session: { query: GetSession, args: () => ({}) } },
})
  .make({
    init: ($) => ({ route: $.props.route, signOut: SignOutState.Idle() }),
    update: {
      ChangedRoute: ($, { route }) => $.evolve({ route }),
      ClickedSignOut: ($) => $.evolve({ signOut: SignOutState.Working() }).run(SignOut.make()),
      SignedOut: ($) =>
        $.evolve({ signOut: SignOutState.Idle() }).run(
          AppNavigation.SignIn.push().pipe(Command.asNoop),
        ),
      FailedSignOut: ($) => $.evolve({ signOut: SignOutState.Failed() }),
    },
    subscriptions: ({ model }) => [
      Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    ],
    head: ({ model, queries }) => {
      const title = protectedTitle(model.route);
      return [
        Head.titleTemplate((text) => `Leveret: ${text}`),
        HtmlHead.lang("en"),
        ...(model.route._tag === "NotFound" ? [Head.title("Not found")] : []),
        ...(title !== null && activeUserId(queries.session) === null ? [Head.title(title)] : []),
      ];
    },
    view: (h, { route, signOut }) => {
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
            activeUserId(session) === null
              ? h.a
                  .attrs({
                    href: AppRoute.SignIn.href(),
                    "aria-current":
                      currentLink(route) === AppRoute.SignIn.href() ? "page" : undefined,
                  })
                  .class("rr-rail-action")
                  .children(icon(h, "signIn", 18), h.span.class("rr-rail-tip").children("Sign in"))
              : signOutAction(h, signOut, "rr-rail-action"),
          ribbon: ribbonFor(h, activeUserId(session), route),
          content: h.div(
            AppRoute.match(route, {
              Home: (page) =>
                signedInPage(h, session, "Runs", (userId) =>
                  RunsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Runs: (page) =>
                signedInPage(h, session, "Runs", (userId) =>
                  RunsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              RunReview: (page) =>
                signedInPage(h, session, "Run", (userId) =>
                  RunReviewPage(h, {
                    key: key(userId, page),
                    props: { userId, runId: page.params.runId },
                  }),
                ),
              Import: (page) =>
                signedInPage(h, session, "Import", (userId) =>
                  ImportPage(h, { key: key(userId, page) }),
                ),
              Fitness: (page) =>
                signedInPage(h, session, "Fitness", (userId) =>
                  FitnessPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Prepare: (page) =>
                signedInPage(h, session, "Prepare", (userId) =>
                  PreparePage(h, {
                    key: key(userId, page),
                    props: { userId, builder: false, saved: page.search.saved ?? null },
                  }),
                ),
              RouteBuilder: (page) =>
                signedInPage(h, session, "New route", (userId) =>
                  PreparePage(h, {
                    key: key(userId, page),
                    props: { userId, builder: true, saved: null },
                  }),
                ),
              Plan: (page) =>
                signedInPage(h, session, "Plan", (userId) =>
                  PlanPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Settings: (page) =>
                signedInPage(h, session, "Settings", (userId) =>
                  SettingsPage(h, { key: key(userId, page), props: { userId } }),
                ),
              Watch: (page) =>
                signedInPage(h, session, "Watch", (userId) =>
                  WatchPage(h, { key: key(userId, page) }),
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
  .pipe(Component.provide(Layer.mergeAll(GetSession.layer, SignOut.layer, AtomRegistry.layer)));

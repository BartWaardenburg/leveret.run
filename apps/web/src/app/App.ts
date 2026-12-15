import { colorValue, fontStack, spacing, typeScale } from "@leveret/tokens/tokens";
import { AppShell } from "@leveret/ui/components/AppShell";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { GetSession, LeveretClient, RunsTag, SessionTag } from "./leveret.ts";
import { FitnessPage } from "./pages/FitnessPage.ts";
import { ImportPage } from "./pages/ImportPage.ts";
import { RunReviewPage } from "./pages/RunReviewPage.ts";
import { RunsPage } from "./pages/RunsPage.ts";
import { SignInPage } from "./pages/SignInPage.ts";
import { AppRoute } from "./routes.ts";
import { pageHeading } from "./view.ts";

const AppNavigation = Router.navigable(AppRoute);

/** The links of the sidebar. */
const NAV_LINKS = [
  { href: AppRoute.Home.href(), label: "Runs" },
  { href: AppRoute.Import.href(), label: "Import" },
  { href: AppRoute.Fitness.href(), label: "Fitness" },
];

/** The sidebar link that a route highlights. A run review belongs to the runs. */
const currentLink = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => AppRoute.Home.href(),
    RunReview: () => AppRoute.Home.href(),
    Import: () => AppRoute.Import.href(),
    Fitness: () => AppRoute.Fitness.href(),
    SignIn: () => AppRoute.SignIn.href(),
    NotFound: () => "",
  });

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedSignOut: {},
  SignedOut: {},
});

/** Ends the session of the browser. A failure still goes to the sign-in page. */
class SignOut extends Command.Service<SignOut>()("leveret/SignOut", {
  success: AppMessage,
  invalidates: () => [SessionTag, RunsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () => client.auth.logout().pipe(Effect.ignore, Effect.as(AppMessage.SignedOut()));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

const actionStyle = {
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: `${spacing.xs}px ${spacing.sm}px`,
  fontFamily: fontStack("sans"),
  fontSize: `${typeScale.md}px`,
  color: colorValue("deepOlive"),
  background: "transparent",
  border: `1px solid ${colorValue("line")}`,
  borderRadius: "4px",
  textDecoration: "none",
  cursor: "pointer",
};

/**
 * The root of the web application: the sidebar shell around the page of
 * the current route. The entry module provides only the platform services:
 * the Router and the `HttpClient`.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: { session: { query: GetSession, args: () => ({}) } },
})
  .make({
    init: ($) => ({ route: $.props.route }),
    update: {
      ChangedRoute: (_, { route }) => ({ route }),
      ClickedSignOut: ($) => $.run(SignOut.make()),
      SignedOut: ($) => $.run(AppNavigation.SignIn.push().pipe(Command.asNoop)),
    },
    subscriptions: ({ model }) => [
      Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    ],
    head: ({ model }) => [
      Head.titleTemplate((title) => `${title} · Leveret`),
      HtmlHead.lang("en"),
      ...(model.route._tag === "NotFound" ? [Head.title("Not found")] : []),
    ],
    view: (h, { route }) =>
      AppShell(h, {
        props: { links: NAV_LINKS, current: currentLink(route) },
        slots: {
          actions:
            AsyncResult.isSuccess(h.queries.session) && h.queries.session.value !== null
              ? h.button
                  .attr("type", "button")
                  .style(actionStyle)
                  .on("click", AppMessage.ClickedSignOut())
                  .children("Sign out")
              : h.a
                  .attrs({
                    href: AppRoute.SignIn.href(),
                    "aria-current":
                      currentLink(route) === AppRoute.SignIn.href() ? "page" : undefined,
                  })
                  .style(actionStyle)
                  .children("Sign in"),
          content: h.div(
            AppRoute.match(route, {
              Home: (page) => RunsPage(h, { key: AppRoute.printPath(page) }),
              RunReview: (page) =>
                RunReviewPage(h, {
                  key: AppRoute.printPath(page),
                  props: { runId: page.params.runId },
                }),
              Import: (page) => ImportPage(h, { key: AppRoute.printPath(page) }),
              Fitness: (page) => FitnessPage(h, { key: AppRoute.printPath(page) }),
              SignIn: (page) => SignInPage(h, { key: AppRoute.printPath(page) }),
              NotFound: () => [pageHeading(h, "Not found"), h.p("Page not found.")],
            }),
          ),
        },
      }),
  })
  .pipe(Component.provide(Layer.mergeAll(GetSession.layer, SignOut.layer)));

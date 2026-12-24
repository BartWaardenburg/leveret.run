import { Unauthorized } from "@leveret/contract/Errors";
import { AppShell } from "@leveret/ui/components/AppShell";
import { icon, type RailIconName } from "@leveret/ui/components/icons";
import { leveretMark } from "@leveret/ui/components/LeveretMark";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription, UiSchema, type View } from "effect/ui";
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html";
import { focusWhenLost } from "./focus.ts";
import { afterGuard, leaveDialog, LeaveGuard, UnsavedForms, WaitForGuard } from "./leaveGuard.ts";
import {
  askSession,
  endedInRender,
  GetSession,
  LeveretClient,
  noSession,
  RunsTag,
  SessionAnswer,
  sessionUserId,
  SessionTag,
  withAnswerLimit,
} from "./leveret.ts";
import {
  afterAnswer,
  afterNavigation,
  afterRead,
  afterRefusal,
  afterReturn,
  hasRefusals,
  isAsking,
  isHidden,
  isProtected,
  isWaitingFor,
  keptPages,
  mountedPages,
  opensKeptPage,
  ownerId,
  PageOwner,
  readsAgain,
  samePage,
  type SessionSeen,
  withoutAnswer,
} from "./pageOwner.ts";
import { FitnessPage } from "./pages/FitnessPage.ts";
import { ImportPage } from "./pages/ImportPage.ts";
import { PlanPage } from "./pages/PlanPage.ts";
import { PreparePage } from "./pages/PreparePage.ts";
import { RunReviewPage } from "./pages/RunReviewPage.ts";
import { RunRibbon } from "./pages/review/RunRibbon.ts";
import { RunsPage } from "./pages/RunsPage.ts";
import { SettingsPage } from "./pages/SettingsPage.ts";
import { SignInPage } from "./pages/SignInPage.ts";
import { TrashPage } from "./pages/TrashPage.ts";
import { WatchPage } from "./pages/WatchPage.ts";
import { PageFocus } from "./pageFocus.ts";
import { PAGE_READS } from "./pageReads.ts";
import { SessionReplies } from "./pageUser.ts";
import { AppRoute } from "./routes.ts";
import { changesSession, isNewerThanPage, onMarkerEvent, readMarker } from "./sessionMarker.ts";
import { PlanRibbon } from "./PlanRibbon.ts";
import { SignInAgain } from "./SignInAgain.ts";
import { TelemetryRibbon } from "./TelemetryRibbon.ts";
import { TimeZoneSync } from "./TimeZoneSync.ts";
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
    Trash: () => AppRoute.Runs.href(),
    RunReview: () => AppRoute.Runs.href(),
    Import: () => AppRoute.Runs.href(),
    Fitness: () => AppRoute.Fitness.href(),
    Prepare: () => AppRoute.Prepare.href(),
    RouteBuilder: () => AppRoute.Prepare.href(),
    RouteEditor: () => AppRoute.Prepare.href(),
    Plan: () => AppRoute.Plan.href(),
    Settings: () => AppRoute.Settings.href(),
    Watch: () => AppRoute.Settings.href(),
    SignIn: () => AppRoute.SignIn.href(),
    NotFound: () => "",
  });

/** The state of the sign-out button. A failure keeps the session and offers a retry. */
const SignOutState = UiSchema.TaggedEnum({
  Idle: {},
  /** The page has unsaved changes, so the runner decides first. */
  Asking: {},
  /** The request of this user is on its way. */
  Working: { userId: Schema.NullOr(Schema.String) },
  Failed: {},
});

/**
 * The sign-out after an answer about the session. The question and the alert
 * belong to the session in which the runner clicked, so they go away with it.
 * A request on its way gives its own answer.
 */
const signOutAfter = (
  signOut: typeof SignOutState.Type,
  before: PageOwner,
  after: PageOwner,
): typeof SignOutState.Type =>
  signOut._tag === "Working" || (after._tag !== "Ended" && ownerId(after) === ownerId(before))
    ? signOut
    : SignOutState.Idle();

/** The sign-out while the request of the owner is on its way. */
const signingOut = (owner: PageOwner): typeof SignOutState.Type =>
  SignOutState.Working({ userId: ownerId(owner) });

/** The sign-out after a failed request. Only the user who clicked gets the alert, while the session of that user goes on. */
const signOutFailed = (
  signOut: typeof SignOutState.Type,
  owner: PageOwner,
): typeof SignOutState.Type =>
  signOut._tag === "Working" && owner._tag !== "Ended" && ownerId(owner) === signOut.userId
    ? SignOutState.Failed()
    : SignOutState.Idle();

/** The session marker at the time of an event. */
const Marker = Schema.NullOr(Schema.String);

const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  /** `now` is the marker of the browser at the time of the message. */
  AnsweredSession: { userId: Schema.NullOr(Schema.String), marker: Marker, now: Marker },
  UnansweredSession: { phase: Schema.Literals(["late", "failed"]) },
  RefusedRequest: { path: Schema.String, marker: Marker },
  ReadPath: { path: Schema.String },
  ChangedVisibility: { visible: Schema.Boolean, marker: Marker },
  ReturnedToPage: { marker: Marker },
  ClickedSignOut: {},
  StayedSignedIn: {},
  ConfirmedSignOut: {},
  SignedOut: { marker: Marker },
  ClosedPages: {},
  FailedSignOut: {},
});

/**
 * Ends the session of the browser. A 401 means that the session already
 * ended. A success writes the signed-out session into the cache at once, so
 * no protected page shows the data of the user while the session refetches.
 * After any other failure, also no answer in time, the page keeps the session
 * until the next answer about it, because the server can still have it.
 */
class SignOut extends Command.Service<SignOut>()("leveret/SignOut", {
  success: AppMessage,
  invalidates: () => [SessionTag, RunsTag],
  writes: (message) => (message._tag === "SignedOut" ? [GetSession.set({}, noSession())] : []),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () =>
        client.auth.logout().pipe(
          withAnswerLimit(),
          changesSession,
          Effect.match({
            onSuccess: () => AppMessage.SignedOut({ marker: readMarker() }),
            onFailure: (error) =>
              Schema.is(Unauthorized)(error)
                ? AppMessage.SignedOut({ marker: readMarker() })
                : AppMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/**
 * Reads the session again: after an API answer that the session ended, and
 * when the runner comes back to a page of a user. Another tab can change the
 * session in the meantime. An answer goes into the cache. Without one, the
 * cache keeps the session of the last answer.
 */
class CheckSession extends Command.Service<CheckSession>()("leveret/CheckSession", {
  success: Schema.Union([SessionAnswer, Schema.Null]),
  invalidates: () => [GetSession],
  writes: (answer) => (answer === null ? [] : [GetSession.set({}, answer)]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* LeveretClient;
      return () => askSession(client).pipe(Effect.orElseSucceed(() => null));
    }),
  ).pipe(Layer.provide(LeveretClient.layer));
}

/** The command that checks the session, with the message of its result. */
const checkSession = () =>
  CheckSession.make().pipe(
    Command.map((answer) =>
      answer === null
        ? AppMessage.UnansweredSession({ phase: "failed" })
        : AppMessage.AnsweredSession(sessionSeen(answer)),
    ),
  );

/**
 * Reads the data of the page of a route again. A read can have failed, and
 * another tab can have changed the data, while the page did not show.
 */
class ReadPageAgain extends Command.Service<ReadPageAgain>()("leveret/ReadPageAgain", {
  args: { route: AppRoute },
  success: Schema.Void,
  invalidates: ({ route }) => PAGE_READS[route._tag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** The command that reads the data of the page of a route again. */
const readPageAgain = (route: AppRoute) => ReadPageAgain.make({ route }).pipe(Command.asNoop);

/** Each API answer that refuses a request for want of a session. */
const refusedRequests = Subscription.make(
  "refused-requests",
  Stream.unwrap(
    Effect.map(SessionReplies, (replies) =>
      Stream.fromPubSub(replies).pipe(
        Stream.filter(({ refused }) => refused),
        Stream.map(({ path }) => AppMessage.RefusedRequest({ path, marker: readMarker() })),
      ),
    ),
  ),
);

/** Each read that succeeds. */
const succeededReads = Subscription.make(
  "succeeded-reads",
  Stream.unwrap(
    Effect.map(SessionReplies, (replies) =>
      Stream.fromPubSub(replies).pipe(
        Stream.filter(({ refused }) => !refused),
        Stream.map(({ path }) => AppMessage.ReadPath({ path })),
      ),
    ),
  ),
);

/** The message of an event that can come with a change of the session in another tab. */
const returned = () => AppMessage.ReturnedToPage({ marker: readMarker() });

/** The moments at which the runner comes back to the page, and each change of the session marker. */
const returnsToPage = [
  HtmlSubscription.onVisibility((visible) =>
    AppMessage.ChangedVisibility({ visible, marker: readMarker() }),
  ),
  HtmlSubscription.onWindow("focus", returned),
  ...onMarkerEvent(returned),
];

/**
 * The session that the query holds. The answer of the server render has no
 * marker, so the page opens with the marker of the browser. A marker that is
 * newer than the page belongs to a later session, so the page then checks it.
 */
const heldSession = ([userId, marker]: readonly [string | null, string | null]) =>
  Stream.suspend(() => {
    const now = readMarker();
    if (marker !== null) {
      return Stream.succeed(AppMessage.AnsweredSession({ userId, marker, now }));
    }
    return isNewerThanPage(now)
      ? Stream.make(
          AppMessage.AnsweredSession({ userId, marker, now }),
          AppMessage.ReturnedToPage({ marker: now }),
        )
      : Stream.succeed(AppMessage.AnsweredSession({ userId, marker: now, now }));
  });

/** The time that a hidden page waits for an answer before the runner can try again. */
const LATE_ANSWER = "3 seconds";

/** Tells that the check of the session has no answer in time. */
const lateAnswer = Subscription.make(
  "late-answer",
  Stream.fromEffect(
    Effect.delay(Effect.succeed(AppMessage.UnansweredSession({ phase: "late" })), LATE_ANSWER),
  ),
);

/** The title of each page. A run review replaces it with the name of the run. */
const pageTitle = (route: AppRoute): string =>
  AppRoute.match(route, {
    Home: () => "Runs",
    Runs: () => "Runs",
    Trash: () => "Trash",
    RunReview: () => "Run",
    Import: () => "Import",
    Fitness: () => "Fitness",
    Prepare: () => "Prepare",
    RouteBuilder: () => "New route",
    RouteEditor: () => "Edit route",
    Plan: () => "Plan",
    Settings: () => "Settings",
    Watch: () => "Watch",
    SignIn: () => "Sign in",
    NotFound: () => "Not found",
  });

/** The routes of the prepare page, which has its own ribbons. */
const PREPARE_ROUTES: ReadonlySet<AppRoute["_tag"]> = new Set([
  "Prepare",
  "RouteBuilder",
  "RouteEditor",
]);

/**
 * The telemetry ribbon of a page that shows the data of one user, or
 * `null` on a public page, without a session, and on the settings, whose
 * head shows the CP instead. The plan page and the review of a run have
 * their own ribbons, and the Fitness page has the fitness cells, as in the
 * Paper design. The prepare page and the route builder render their own
 * ribbons, because their cells follow the chosen tab and the draft.
 */
const ribbonFor = <M>(h: Html.H<M>, userId: string | null, route: AppRoute) => {
  if (userId === null || !isProtected(route) || PREPARE_ROUTES.has(route._tag)) {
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

/** The time zone of the browser goes to the settings of the user whose pages show. */
const timeZoneSync = <M>(h: Html.H<M>, userId: string | null, route: AppRoute) =>
  userId !== null && isProtected(route)
    ? TimeZoneSync(h, { key: `time-zone-${userId}`, props: { userId } })
    : null;

/** The session of the browser as the `session` query holds it. */
type SessionResult = AsyncResult.AsyncResult<
  typeof GetSession.success.Type,
  typeof GetSession.error.Type
>;

/** The session of the last answer, or `null` before it. */
const lastAnswer = (session: SessionResult): SessionAnswer | null =>
  Option.getOrNull(AsyncResult.value(session));

/** The user and the marker of an answer about the session that arrives now. */
const sessionSeen = (answer: SessionAnswer): SessionSeen => ({
  userId: sessionUserId(answer),
  marker: answer.marker,
  now: readMarker(),
});

/**
 * The user whose pages show, or `null` while no page of a user may show. A
 * check that gets no answer keeps the user of the last answer, so a page
 * stays open while the device is offline.
 */
const shownUser = (owner: PageOwner, session: SessionResult): string | null => {
  const answer = lastAnswer(session);
  return isHidden(owner) || answer === null ? null : sessionUserId(answer);
};

/**
 * Tells if a session ended while its page was open: after the page opened in
 * this tab, or during the server render. The runner then signs in on the page.
 */
const sessionEnded = (owner: PageOwner, session: SessionResult): boolean => {
  const answer = lastAnswer(session);
  return ownerId(owner) !== null || (answer !== null && endedInRender(answer));
};

/** The banner of a page that stays hidden because the API does not tell whose session it is. */
const checkBanner = (h: Html.H<typeof AppMessage.Type>) =>
  h.div
    .key("check")
    .attrs({ role: "alert", "data-tone": "offline" })
    .class("rr-banner")
    .children(
      h.b("Leveret does not answer."),
      h.button.attr("type", "button").on("click", returned).children("Retry"),
    );

/** The notice of a protected page that does not show, or `null` while the answer is on its way. */
const sessionNotice = (
  h: Html.H<typeof AppMessage.Type>,
  owner: PageOwner,
  session: SessionResult,
) => {
  if (owner._tag === "Checking") {
    return owner.phase === "waiting" ? null : checkBanner(h);
  }
  return AsyncResult.match(session, {
    onInitial: () => null,
    onFailure: () => apiAlert(h),
    onSuccess: () =>
      sessionEnded(owner, session) ? SignInAgain(h, { key: "sign-in-again" }) : signInPrompt(h),
  });
};

/** What the page area shows in place of a page of a user. */
const hiddenPageNotice = (
  h: Html.H<typeof AppMessage.Type>,
  owner: PageOwner,
  session: SessionResult,
  route: AppRoute,
) =>
  h.div
    .key("notice")
    .class("rr-page")
    .children(
      sessionNotice(h, owner, session),
      pageHeading(h, pageTitle(route)),
      AsyncResult.isInitial(session) || (owner._tag === "Checking" && owner.phase === "waiting")
        ? loading(h)
        : null,
    );

/**
 * The page of a user at a route, or `null` for a public route. `shown` is
 * `false` for a page that takes no input: a hidden page, or the page behind a
 * running sign-out. It then has no open dialog, and no key of the document.
 */
const userPage = <M>(h: Html.H<M>, userId: string, route: AppRoute, shown: boolean) => {
  const key = `${userId}${AppRoute.printPath(route)}`;
  const props = { userId };
  return AppRoute.match(route, {
    Home: () => RunsPage(h, { key, props: { userId, shown, deleted: null } }),
    Runs: ({ search: { deleted, change } }) =>
      RunsPage(h, {
        key,
        props: {
          userId,
          shown,
          deleted:
            deleted === undefined || change === undefined
              ? null
              : { runId: deleted, changeSeq: change },
        },
      }),
    Trash: () => TrashPage(h, { key, props }),
    RunReview: ({ params }) =>
      RunReviewPage(h, { key, props: { userId, runId: params.runId, shown } }),
    Import: () => ImportPage(h, { key, props: { userId, shown } }),
    Fitness: () => FitnessPage(h, { key, props: { userId, shown } }),
    Prepare: ({ search }) =>
      PreparePage(h, {
        key,
        props: {
          userId,
          builder: null,
          saved: search.saved ?? null,
          tab: search.tab ?? "routes",
          shown,
        },
      }),
    RouteBuilder: () =>
      PreparePage(h, {
        key,
        props: { userId, builder: { routeId: null }, saved: null, tab: "routes", shown },
      }),
    RouteEditor: ({ params }) =>
      PreparePage(h, {
        key,
        props: {
          userId,
          builder: { routeId: params.routeId },
          saved: null,
          tab: "routes",
          shown,
        },
      }),
    Plan: ({ search }) =>
      PlanPage(h, {
        key,
        props: {
          userId,
          routeId: search.route ?? null,
          templateId: search.workout ?? null,
          shown,
        },
      }),
    Settings: () => SettingsPage(h, { key, props: { userId, shown } }),
    Watch: () => WatchPage(h, { key, props }),
    SignIn: () => null,
    NotFound: () => null,
  });
};

/**
 * The frame of a mounted page. A hidden page does not show, and it gives no
 * title to the document: its title can name a run of its user.
 */
const PageFrame = Html.component({
  name: "PageFrame",
  props: Schema.Struct({ shown: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  slots: ["page"],
}).make({
  init: () => null,
  update: ($) => $.model,
  head: ({ props }) => (props.shown ? [] : [Head.reduce(() => ({ title: undefined }))]),
  view: (h) => h.div.attr("hidden", h.props.shown ? undefined : "").children(h.slots.page),
});

/** What the page area shows. `leaving` tells if a sign-out runs, so the page takes no input. */
interface AreaView {
  readonly owner: PageOwner;
  readonly session: SessionResult;
  readonly route: AppRoute;
  readonly navigations: number;
  readonly leaving: boolean;
}

/**
 * The mounted pages of one user. Only the page of the current route shows,
 * and only for the user of the active session. The other pages stay mounted
 * and hidden, so their unsaved changes are there when the same user signs in
 * again. Each user gets separate instances and separate cache entries, so no
 * page shows the data of a previous user.
 */
const userPages = <M>(h: Html.H<M>, { owner, route, leaving }: AreaView, shown: string | null) => {
  const mine = ownerId(owner);
  const userId = shown ?? mine;
  if (userId === null) {
    return [];
  }
  const pages = userId === mine ? mountedPages(owner, route) : isProtected(route) ? [route] : [];
  return Arr.map(pages, (page) => {
    const visible = shown !== null && samePage(page, route);
    return PageFrame(h, {
      key: `${userId}${AppRoute.printPath(page)}`,
      props: { shown: visible },
      slots: { page: userPage(h, userId, page, visible && !leaving) },
    });
  });
};

/** The page area: the current page or its notice, and the hidden pages. */
const pageArea = (h: Html.H<typeof AppMessage.Type>, view: AreaView) => {
  const { owner, session, route, navigations } = view;
  const shown = shownUser(owner, session);
  return h.div.onMount(PageFocus({ navigations })).children(
    route._tag === "NotFound"
      ? h.div
          .key("not-found")
          .class("rr-page")
          .children(
            pageHeading(h, pageTitle(route)),
            h.p.class("rr-muted").children("Page not found."),
          )
      : null,
    isProtected(route) && shown === null ? hiddenPageNotice(h, owner, session, route) : null,
    userPages(h, view, shown),
  );
};

/** The class of the sign-out button: an icon in the rail, or a text in the top bar of the onboarding. */
type SignOutLook = "rr-rail-action" | "rr-onb-signout";

/** The sign-out button. Behind the onboarding, the hidden rail of a kept page has one too. */
const SIGN_OUT_BUTTON = Html.ref("SignOut", "button");

/** The sign-out button that shows at a route. */
const signOutButton = (route: AppRoute) => {
  const look: SignOutLook = route._tag === "SignIn" ? "rr-onb-signout" : "rr-rail-action";
  return SIGN_OUT_BUTTON.at(look);
};

/** The note beside the sign-out button: the request is on its way, or it failed. */
const signOutNote = (h: Html.H<typeof AppMessage.Type>, signOut: typeof SignOutState.Type) => {
  switch (signOut._tag) {
    case "Working":
      return h.p.class("rr-rail-alert", "rr-rail-busy").children("Signing out");
    case "Failed":
      return h.p
        .attr("role", "alert")
        .class("rr-rail-alert")
        .children("Sign out failed. You are still signed in. Try again.");
    default:
      return null;
  }
};

/**
 * The sign-out action: the button and its note. The rail shows the button as
 * an icon with a tooltip, the onboarding top bar as text.
 */
const signOutAction = (
  h: Html.H<typeof AppMessage.Type>,
  signOut: typeof SignOutState.Type,
  look: SignOutLook,
) =>
  h.div.style({ position: "relative" }).children(
    h.button
      .ref(SIGN_OUT_BUTTON.at(look))
      .attr("type", "button")
      .class(look)
      .disabled(signOut._tag === "Working")
      .on("click", AppMessage.ClickedSignOut())
      .children(
        look === "rr-rail-action" ? icon(h, "signOut", 18) : null,
        look === "rr-rail-action" ? h.span.class("rr-rail-tip").children("Sign out") : "Sign out",
      ),
    signOutNote(h, signOut),
  );

/**
 * The account action at the foot of the rail: the sign-out of a shown user, or
 * the sign-in of a visitor. Without an answer about the session there is no
 * action, because the runner can have a session.
 */
const railAction = (
  h: Html.H<typeof AppMessage.Type>,
  owner: PageOwner,
  session: SessionResult,
  signOut: typeof SignOutState.Type,
) => {
  if (shownUser(owner, session) !== null) {
    return signOutAction(h, signOut, "rr-rail-action");
  }
  return isHidden(owner) || lastAnswer(session) === null || sessionEnded(owner, session)
    ? null
    : h.a
        .attr("href", AppRoute.SignIn.href())
        .class("rr-rail-action")
        .children(icon(h, "signIn", 18), h.span.class("rr-rail-tip").children("Sign in"));
};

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
 * Tells if a sign-out runs whose answer removes the page of the shown user.
 * The page then takes no input, because that input would go with it. The
 * notice of a hidden page holds no text, so it stays usable.
 */
const isLeaving = (signOut: typeof SignOutState.Type, shown: string | null): boolean =>
  shown !== null && signOut._tag === "Working";

/** The `inert` attribute of a frame that takes no input. */
const inertWhile = (leaving: boolean): "" | undefined => (leaving ? "" : undefined);

/**
 * The status of a running sign-out for assistive technology, which does not
 * read the note beside the button in the inert page.
 */
const leavingStatus = (h: Html.H<typeof AppMessage.Type>, leaving: boolean) =>
  leaving
    ? h.p
        .key("signing-out")
        .attr("role", "status")
        .class("rr-visually-hidden")
        .children("Signing out")
    : null;

/** The onboarding at the sign-in route: the top bar and the sign-in page. */
const onboarding = (
  h: Html.H<typeof AppMessage.Type>,
  view: {
    readonly route: AppRoute;
    readonly owner: PageOwner;
    readonly navigations: number;
    readonly leaving: boolean;
    readonly action: View.Content<typeof AppMessage.Type> | null;
  },
) =>
  h.div
    .key("onboarding")
    .class("rr-onb-frame")
    .attr("inert", inertWhile(view.leaving))
    .children(
      onboardingBar(h, view.action),
      h.main
        .class("rr-onb-main")
        .onMount(PageFocus({ navigations: view.navigations }))
        .children(
          view.owner._tag === "Checking" && view.owner.phase !== "waiting" ? checkBanner(h) : null,
          SignInPage(h, {
            key: AppRoute.printPath(view.route),
            props: { checking: view.owner._tag === "Checking" },
          }),
        ),
    );

/**
 * The root of the web application: the icon rail shell around the page of
 * the current route, with the telemetry ribbon above a page of a signed-in
 * user. The entry module provides only the platform services: the Router,
 * the `HttpClient` and the Atom registry. A component that reads an Atom,
 * such as the save state of the plan, fails when the registry is not ready at its
 * mount. A Layer that the App provides is still in build at that time on a
 * slow device, so the registry must come from above the App.
 */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    signOut: SignOutState,
    owner: PageOwner,
    /** The number of navigations to another page. */
    navigations: Schema.Int,
    /** Tells if the page is on the screen. A browser tab in the background hides it. */
    visible: Schema.Boolean,
  }),
  message: AppMessage,
  // The request of a sign-out ends with its document. A page that waits for its answer takes no input.
  restore: (model) => ({ ...model, signOut: SignOutState.Idle() }),
  queries: { session: { query: GetSession, args: () => ({}) } },
  reads: { forms: UnsavedForms },
})
  .make({
    init: ($) => ({
      route: $.props.route,
      signOut: SignOutState.Idle(),
      owner: PageOwner.Visitor({ marker: null }),
      navigations: 0,
      visible: true,
    }),
    update: {
      ChangedRoute: ($, { route }) => {
        const { owner, route: from } = $.model;
        const next = $.evolve({
          route,
          owner: afterNavigation(owner, from),
          navigations: (count) => (samePage(from, route) ? count : count + 1),
        });
        return opensKeptPage(owner, from, route) ? next.run(readPageAgain(route)) : next;
      },
      AnsweredSession: ($, seen) => {
        const owner = afterAnswer($.model.owner, seen, $.model.route);
        const signOut = signOutAfter($.model.signOut, $.model.owner, owner);
        const next = $.evolve({ owner, signOut });
        return readsAgain($.model.owner, owner) ? next.run(readPageAgain($.model.route)) : next;
      },
      UnansweredSession: ($, { phase }) => $.evolve({ owner: withoutAnswer($.model.owner, phase) }),
      RefusedRequest: ($, refusal) => {
        const next = $.evolve({ owner: afterRefusal($.model.owner, refusal, $.model.route) });
        return isAsking($.model.owner, refusal.marker) ? next : next.run(checkSession());
      },
      ReadPath: ($, { path }) => $.evolve({ owner: afterRead($.model.owner, path) }),
      ChangedVisibility: ($, { visible, marker }) =>
        visible && !$.model.visible
          ? $.evolve({ visible, owner: afterReturn($.model.owner, marker, $.model.route) }).run(
              checkSession(),
            )
          : $.evolve({ visible }),
      ReturnedToPage: ($, { marker }) =>
        isWaitingFor($.model.owner, marker)
          ? $.evolve({})
          : $.evolve({ owner: afterReturn($.model.owner, marker, $.model.route) }).run(
              checkSession(),
            ),
      ClickedSignOut: ($) =>
        $.reads.forms > 0
          ? $.evolve({ signOut: SignOutState.Asking() })
          : $.evolve({ signOut: signingOut($.model.owner) }).run(SignOut.make()),
      StayedSignedIn: ($) => $.evolve({ signOut: SignOutState.Idle() }),
      ConfirmedSignOut: ($) => $.evolve({ signOut: signingOut($.model.owner) }).run(SignOut.make()),
      SignedOut: ($, { marker }) =>
        $.evolve({ signOut: SignOutState.Idle(), owner: PageOwner.Visitor({ marker }) }).run(
          afterGuard(() => AppMessage.ClosedPages()),
        ),
      ClosedPages: ($) => $.evolve({}).run(AppNavigation.SignIn.push().pipe(Command.asNoop)),
      FailedSignOut: ($) => {
        const signOut = signOutFailed($.model.signOut, $.model.owner);
        const next = $.evolve({ signOut });
        return signOut._tag === "Failed"
          ? next.run(focusWhenLost(signOutButton($.model.route)))
          : next;
      },
    },
    subscriptions: ({ model, queries }) => {
      const answer = lastAnswer(queries.session);
      return [
        Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
        refusedRequests,
        ...(hasRefusals(model.owner) ? [succeededReads] : []),
        ...returnsToPage,
        ...(model.owner._tag === "Checking" && model.owner.phase === "waiting" ? [lateAnswer] : []),
        ...(answer === null
          ? []
          : [
              Subscription.make(
                "held-session",
                [sessionUserId(answer), answer.marker],
                heldSession,
              ),
            ]),
      ];
    },
    head: ({ model, queries }) => {
      const { owner, route } = model;
      const shown = isProtected(route) && shownUser(owner, queries.session) !== null;
      return [
        Head.titleTemplate((text) => `Leveret: ${text}`),
        HtmlHead.lang("en"),
        ...(shown || route._tag === "SignIn" ? [] : [Head.title(pageTitle(route))]),
      ];
    },
    view: (h, { route, signOut, owner, navigations }) => {
      const session = h.queries.session;
      const shown = shownUser(owner, session);
      const signingIn = route._tag === "SignIn";
      const leaving = isLeaving(signOut, shown);
      return h.div.children(
        signingIn
          ? onboarding(h, {
              route,
              owner,
              navigations,
              leaving,
              action: shown === null ? null : signOutAction(h, signOut, "rr-onb-signout"),
            })
          : null,
        timeZoneSync(h, shown, route),
        signingIn && keptPages(owner).length === 0
          ? null
          : h.div
              .key("shell")
              .attrs({ hidden: signingIn ? "" : undefined, inert: inertWhile(leaving) })
              .children(
                AppShell(h, {
                  props: { links: NAV_LINKS, footLinks: FOOT_LINKS, current: currentLink(route) },
                  slots: {
                    actions: railAction(h, owner, session, signOut),
                    ribbon: ribbonFor(h, shown, route),
                    content: pageArea(h, { owner, session, route, navigations, leaving }),
                  },
                }),
              ),
        // The question comes after the pages, so it is above an open sheet of a page.
        LeaveGuard(h, { key: "leave-guard" }),
        leaveDialog(h, shown !== null && signOut._tag === "Asking", {
          stay: AppMessage.StayedSignedIn(),
          leave: AppMessage.ConfirmedSignOut(),
        }),
        leavingStatus(h, leaving),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetSession.layer,
        SignOut.layer,
        CheckSession.layer,
        ReadPageAgain.layer,
        SessionReplies.layer,
        WaitForGuard.layer,
      ),
    ),
  );

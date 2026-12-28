/**
 * Which page the App shows for the session of the browser and the route: a
 * page of a user, or a page in the onboarding frame.
 */
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { endedInRender, GetSession, type SessionAnswer, sessionUserId } from "./leveret.ts";
import { isHidden, ownerId, type PageOwner } from "./pageOwner.ts";
import { AppRoute } from "./routes.ts";

/** The session of the browser as the `session` query holds it. */
export type SessionResult = AsyncResult.AsyncResult<
  typeof GetSession.success.Type,
  typeof GetSession.error.Type
>;

/** The session of the last answer, or `null` before it. */
export const lastAnswer = (session: SessionResult): SessionAnswer | null =>
  Option.getOrNull(AsyncResult.value(session));

/**
 * The user whose pages show, or `null` while no page of a user may show. A
 * check that gets no answer keeps the user of the last answer, so a page
 * stays open while the device is offline.
 */
export const shownUser = (owner: PageOwner, session: SessionResult): string | null => {
  const answer = lastAnswer(session);
  return isHidden(owner) || answer === null ? null : sessionUserId(answer);
};

/**
 * Tells if a session ended while its page was open: after the page opened in
 * this tab, or during the server render. The runner then signs in on the page.
 */
export const sessionEnded = (owner: PageOwner, session: SessionResult): boolean => {
  const answer = lastAnswer(session);
  return ownerId(owner) !== null || (answer !== null && endedInRender(answer));
};

/**
 * Tells if the homepage shows: the runs address of a visitor. An unanswered
 * check of the session can still find a user, and a session that ended on the
 * page asks for a sign-in there, so both keep the page of the user.
 */
const isVisitorHome = (owner: PageOwner, session: SessionResult, route: AppRoute): boolean =>
  route._tag === "Home" &&
  !isHidden(owner) &&
  AsyncResult.isSuccess(session) &&
  sessionUserId(session.value) === null &&
  !sessionEnded(owner, session);

/**
 * Tells if the runs address waits for the first answer about the session, or
 * for a new one after a visitor. The page of a user and the homepage do not
 * look alike, so neither shows until the answer.
 */
const isHomeUnknown = (owner: PageOwner, session: SessionResult, route: AppRoute): boolean =>
  route._tag === "Home" &&
  ownerId(owner) === null &&
  (owner._tag === "Checking" || (lastAnswer(session) === null && !AsyncResult.isFailure(session)));

/** The page that the onboarding frame shows. `loading` holds the place of the homepage or the runs. */
export type FramedPage = "sign-in" | "home" | "loading";

/** The page in the onboarding frame at a route, or `null` for a page of the shell. */
export const framedPage = (
  owner: PageOwner,
  session: SessionResult,
  route: AppRoute,
): FramedPage | null => {
  if (route._tag === "SignIn") {
    return "sign-in";
  }
  if (isHomeUnknown(owner, session, route)) {
    return "loading";
  }
  return isVisitorHome(owner, session, route) ? "home" : null;
};

/**
 * Whose page the browser tab shows, and if it may show. The rail, the ribbon
 * and the pages of the App all follow this one state.
 */
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { AppRoute } from "./routes.ts";
import { sameMarker } from "./sessionMarker.ts";

/** The session marker of an answer or of a check. */
const Marker = Schema.NullOr(Schema.String);

/**
 * The owner of the pages in this tab. `marker` is the session marker of the
 * last answer about the session, or of the check that runs.
 *
 * - `Visitor`: no user signed in, or the user signed out here.
 * - `Open`: the page of the user shows. `kept` holds the hidden pages of the
 *   user besides the current one.
 * - `Checking`: the session can belong to another user, so no page of a user
 *   shows until an answer for the marker of the browser. `userId` is `null`
 *   for a visitor. `phase` tells if the runner can try again.
 * - `Ended`: the session of the user ended. No page shows until a sign-in.
 *
 * `kept` holds every page that stays mounted in `Checking` and `Ended`: the
 * pages that were mounted when the pages went out of sight. A navigation
 * mounts no other page at that time. The unsaved changes of a kept page are
 * there when the same user comes back to it.
 *
 * `refused` holds the paths that the API refused for the marker while the
 * session of the user went on. A path leaves it when a read of it succeeds.
 * `asking` holds the paths that the API refused since the check started.
 */
export const PageOwner = UiSchema.TaggedEnum({
  Visitor: { marker: Marker },
  Open: {
    userId: Schema.String,
    marker: Marker,
    refused: Schema.Array(Schema.String),
    kept: Schema.Array(AppRoute),
  },
  Checking: {
    userId: Schema.NullOr(Schema.String),
    marker: Marker,
    refused: Schema.Array(Schema.String),
    asking: Schema.Array(Schema.String),
    phase: Schema.Literals(["waiting", "late", "failed"]),
    kept: Schema.Array(AppRoute),
  },
  Ended: { userId: Schema.String, kept: Schema.Array(AppRoute) },
});

export type PageOwner = typeof PageOwner.Type;

/** An answer about the session: its user, or `null` without one, and the marker of the answer. */
export interface SessionSeen {
  readonly userId: string | null;
  readonly marker: string | null;
  /** The marker of the browser at the time that the page gets the answer. */
  readonly now: string | null;
}

/** The hidden pages that stay mounted. In `Open`, the current page can be one of them. */
export const keptPages = (owner: PageOwner): ReadonlyArray<AppRoute> =>
  owner._tag === "Visitor" ? [] : owner.kept;

/** The user of the mounted pages, or `null` without one. */
export const ownerId = (owner: PageOwner): string | null =>
  owner._tag === "Visitor" ? null : owner.userId;

/** Tells if two routes show the same page. */
export const samePage = (left: AppRoute, right: AppRoute): boolean =>
  AppRoute.printPath(left) === AppRoute.printPath(right);

/** Tells if a route shows the data of one user. */
export const isProtected = (route: AppRoute): boolean =>
  route._tag !== "SignIn" && route._tag !== "NotFound";

/** Tells if no page of a user may show. */
export const isHidden = (owner: PageOwner): boolean =>
  owner._tag === "Checking" || owner._tag === "Ended";

/** The mounted pages of the owner at a route. A route opens its page only while pages may show. */
export const mountedPages = (owner: PageOwner, route: AppRoute): ReadonlyArray<AppRoute> => {
  if (isHidden(owner)) {
    return keptPages(owner);
  }
  const others = Arr.filter(keptPages(owner), (page) => !samePage(page, route));
  return isProtected(route) ? [...others, route] : others;
};

/** The owner after a navigation. A page that the runner leaves closes, but not while the pages are hidden. */
export const afterNavigation = (owner: PageOwner, from: AppRoute): PageOwner =>
  owner._tag === "Open"
    ? { ...owner, kept: Arr.filter(owner.kept, (page) => !samePage(page, from)) }
    : owner;

/** The paths that the API refused for a marker before a check of that marker. */
const refusedFor = (owner: PageOwner, marker: string | null): ReadonlyArray<string> => {
  if ((owner._tag !== "Open" && owner._tag !== "Checking") || owner.marker !== marker) {
    return [];
  }
  return owner._tag === "Open" ? owner.refused : Arr.union(owner.refused, owner.asking);
};

/**
 * The owner after an answer about the session at a route. Hidden pages wait for
 * an answer for the marker that the browser has now. Any other answer can be
 * from before the change of the session, and the time in a marker does not
 * tell: it starts again at 0 in a browser that lost its storage.
 */
export const afterAnswer = (
  owner: PageOwner,
  { userId, marker, now }: SessionSeen,
  route: AppRoute,
): PageOwner => {
  if (isHidden(owner) && marker !== now) {
    return owner;
  }
  const mine = ownerId(owner);
  if (userId === null) {
    return mine === null
      ? PageOwner.Visitor({ marker })
      : PageOwner.Ended({ userId: mine, kept: mountedPages(owner, route) });
  }
  return PageOwner.Open({
    userId,
    marker,
    refused: refusedFor(owner, marker),
    kept: mine === userId ? keptPages(owner) : [],
  });
};

/** The owner while a check for `marker` runs that must hide the page of a route. */
const whileChecking = (owner: PageOwner, marker: string | null, route: AppRoute): PageOwner =>
  owner._tag === "Ended"
    ? owner
    : PageOwner.Checking({
        userId: ownerId(owner),
        marker,
        refused: refusedFor(owner, marker),
        asking: [],
        phase: "waiting",
        kept: owner._tag === "Visitor" ? [] : mountedPages(owner, route),
      });

/** Tells if a check for exactly this marker waits. Refusals that arrive together share one check. */
export const isAsking = (owner: PageOwner, marker: string | null): boolean =>
  owner._tag === "Checking" && owner.phase === "waiting" && owner.marker === marker;

/** The owner after the API refused a request to `path` for want of a session. */
export const afterRefusal = (
  owner: PageOwner,
  { path, marker }: { readonly path: string; readonly marker: string | null },
  route: AppRoute,
): PageOwner => {
  const next = isAsking(owner, marker) ? owner : whileChecking(owner, marker, route);
  return next._tag === "Checking" ? { ...next, asking: Arr.union(next.asking, [path]) } : next;
};

/** Tells if the owner holds a refused path. */
export const hasRefusals = (owner: PageOwner): boolean =>
  owner._tag === "Checking" || (owner._tag === "Open" && owner.refused.length > 0);

/** The owner after a read of `path` that succeeded. A later refusal of the path is then a first one. */
export const afterRead = (owner: PageOwner, path: string): PageOwner =>
  (owner._tag === "Open" || owner._tag === "Checking") && Arr.contains(owner.refused, path)
    ? { ...owner, refused: Arr.filter(owner.refused, (refused) => refused !== path) }
    : owner;

/** The owner after the runner comes back to a tab in which the marker is `marker` now. */
export const afterReturn = (owner: PageOwner, marker: string | null, route: AppRoute): PageOwner =>
  (owner._tag === "Open" || owner._tag === "Visitor") && sameMarker(owner.marker, marker)
    ? owner
    : whileChecking(owner, marker, route);

/** Tells if a check for `marker` already waits for its answer. */
export const isWaitingFor = (owner: PageOwner, marker: string | null): boolean =>
  owner._tag === "Checking" && owner.phase === "waiting" && sameMarker(owner.marker, marker);

/** The owner when a check has no answer in time or fails. A page that shows stays open. */
export const withoutAnswer = (owner: PageOwner, phase: "late" | "failed"): PageOwner =>
  owner._tag === "Checking" ? { ...owner, phase } : owner;

/**
 * Tells if a check found a cause to read again. A path that the API refuses
 * again for one session is not a matter of the session, so a check that only
 * such paths started gives no further round.
 */
const hasNewRefusal = (refused: ReadonlyArray<string>, asking: ReadonlyArray<string>): boolean =>
  asking.length === 0 || Arr.some(asking, (path) => !Arr.contains(refused, path));

/**
 * Tells if the page that shows must read its data again: it comes back after
 * a time in which a read could fail or give the data of another session.
 */
export const readsAgain = (before: PageOwner, after: PageOwner): boolean =>
  after._tag === "Open" &&
  (before._tag === "Ended" ||
    (before._tag === "Checking" && hasNewRefusal(before.refused, before.asking)) ||
    (before._tag === "Open" && before.marker !== after.marker));

/** Tells if a navigation to a route opens a page that was mounted and hidden. */
export const opensKeptPage = (owner: PageOwner, from: AppRoute, to: AppRoute): boolean =>
  owner._tag === "Open" &&
  !samePage(from, to) &&
  Arr.some(owner.kept, (page) => samePage(page, to));

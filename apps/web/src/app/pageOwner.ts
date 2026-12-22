/**
 * Whose page the browser tab shows, and if it may show. The rail, the ribbon
 * and the pages of the App all follow this one state.
 */
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import { UiSchema } from "effect/ui";
import { AppRoute } from "./routes.ts";
import { sameMarker } from "./sessionMarker.ts";

/**
 * The owner of the pages in this tab.
 *
 * - `Visitor`: no user signed in, or the user signed out here.
 * - `Open`: the page of the user shows. `marker` is the session marker of
 *   the last answer about the session.
 * - `Checking`: the session can belong to another user, so the pages stay
 *   mounted and hidden until an answer for `marker`. `phase` tells if the
 *   runner can try again.
 * - `Ended`: the session of the user ended. The pages stay mounted and
 *   hidden until a sign-in.
 *
 * `kept` holds the pages besides the current one that stay mounted, because
 * the runner left them while they were hidden. Their unsaved changes are
 * there when the same user comes back to them.
 */
export const PageOwner = UiSchema.TaggedEnum({
  Visitor: {},
  Open: {
    userId: Schema.String,
    marker: Schema.NullOr(Schema.String),
    kept: Schema.Array(AppRoute),
  },
  Checking: {
    userId: Schema.String,
    marker: Schema.NullOr(Schema.String),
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
}

/** The pages that stay mounted besides the current one. */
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

/** The owner after a navigation. A hidden page that the runner leaves stays mounted. */
export const afterNavigation = (owner: PageOwner, from: AppRoute, to: AppRoute): PageOwner => {
  if (owner._tag === "Visitor") {
    return owner;
  }
  const left = owner._tag !== "Open" && isProtected(from) ? [from] : [];
  const others = Arr.filter(owner.kept, (route) => !samePage(route, from));
  const kept = Arr.filter([...others, ...left], (route) => !samePage(route, to));
  return { ...owner, kept };
};

/** The owner after an answer about the session. An answer for an older marker does not end a check. */
export const afterAnswer = (owner: PageOwner, { userId, marker }: SessionSeen): PageOwner => {
  if (owner._tag === "Checking" && owner.marker !== marker) {
    return owner;
  }
  if (userId === null) {
    return owner._tag === "Visitor"
      ? owner
      : PageOwner.Ended({ userId: owner.userId, kept: owner.kept });
  }
  const kept = ownerId(owner) === userId ? keptPages(owner) : [];
  return PageOwner.Open({ userId, marker, kept });
};

/** The owner while a check for `marker` runs that must hide the pages. */
export const whileChecking = (owner: PageOwner, marker: string | null): PageOwner =>
  owner._tag === "Open" || owner._tag === "Checking"
    ? PageOwner.Checking({ userId: owner.userId, marker, phase: "waiting", kept: owner.kept })
    : owner;

/** The owner after the runner comes back to a tab in which the marker is `marker` now. */
export const afterReturn = (owner: PageOwner, marker: string | null): PageOwner =>
  owner._tag === "Open" && sameMarker(owner.marker, marker) ? owner : whileChecking(owner, marker);

/** The owner when a check has no answer in time or fails. A page that shows stays open. */
export const withoutAnswer = (owner: PageOwner, phase: "late" | "failed"): PageOwner =>
  owner._tag === "Checking" ? { ...owner, phase } : owner;

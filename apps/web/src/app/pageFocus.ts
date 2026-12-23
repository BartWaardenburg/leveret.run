/**
 * The keyboard focus after a navigation. The link or the button that started
 * it can be gone, and the focus is then on the body. This mount puts the
 * focus on the heading of the new page, so the next Tab continues there.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Component, Mount } from "effect/ui";
import { isFocusLost } from "./focus.ts";

/** The heading of the page that shows, or `null`. A hidden page can have one too. */
const shownHeading = (area: HTMLElement): HTMLElement | null => {
  for (const heading of area.querySelectorAll("h1")) {
    if (heading.closest("[hidden]") === null) {
      return heading;
    }
  }
  return null;
};

/** Puts the focus on the heading of the page, and gives that heading. */
const focusHeading = (area: HTMLElement): HTMLElement | null => {
  const heading = shownHeading(area);
  heading?.setAttribute("tabindex", "-1");
  heading?.focus({ preventScroll: true });
  return heading;
};

/**
 * Tells if the focus follows a navigation: it is lost, it is in the page that
 * changed, or it is on the link to the new page. A navigation after a slow
 * answer leaves the runner in another control, such as another link of the rail.
 */
const followsNavigation = (area: HTMLElement): boolean => {
  const held = document.activeElement;
  return (
    isFocusLost(document) ||
    area.contains(held) ||
    (held instanceof HTMLAnchorElement && held.pathname === location.pathname)
  );
};

/** The focus of one page area. */
interface HeadingFocus {
  readonly move: () => void;
  readonly stop: () => void;
}

/**
 * Moves the focus of `area` to its heading at each `move`, unless the runner
 * is in a control outside the area. A page replaces its
 * heading when its data arrives. The focus then goes to the new heading,
 * unless the runner moved it.
 */
export const headingFocus = (area: HTMLElement): HeadingFocus => {
  let held: HTMLElement | null = null;
  const release = (event: Event): void => {
    if (event.target !== held) {
      held = null;
    }
  };
  const observer = new MutationObserver(() => {
    if (held !== null && !held.isConnected) {
      held = document.activeElement === document.body ? focusHeading(area) : null;
    }
  });
  observer.observe(area, { childList: true, subtree: true });
  document.addEventListener("focusin", release);
  document.addEventListener("pointerdown", release);
  return {
    move: () => {
      held = followsNavigation(area) ? focusHeading(area) : null;
    },
    stop: () => {
      observer.disconnect();
      document.removeEventListener("focusin", release);
      document.removeEventListener("pointerdown", release);
    },
  };
};

/** Follows the number of navigations. The first page of a visit keeps the focus of the browser. */
export const PageFocus = Mount.make(
  "PageFocus",
  { args: { navigations: Schema.Int } },
  (area: HTMLElement, _args, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => headingFocus(area)),
      (focus) =>
        Stream.runForEach(changes, ({ navigations }) =>
          Effect.sync(() => {
            if (navigations > 0) {
              focus.move();
            }
          }),
        ),
      (focus) => Effect.sync(focus.stop),
    ).pipe(Effect.as(Component.noop)),
);

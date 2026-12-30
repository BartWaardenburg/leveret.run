/** The page behind an expanded map. */
import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";

/** The elements beside the map and beside each of its parents, up to the page body. */
const outsideOf = (map: Element): ReadonlyArray<Element> => {
  const outside: Array<Element> = [];
  let node = map;
  while (node !== document.body && node.parentElement !== null) {
    const parent = node.parentElement;
    for (const other of parent.children) {
      if (other !== node && !other.hasAttribute("inert")) {
        outside.push(other);
      }
    }
    node = parent;
  }
  return outside;
};

/** Makes the page outside the map inert while the element exists. The element is a child of the map. */
export const InertPage = Mount.make("InertPage", {}, (marker: HTMLElement) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const outside = marker.parentElement === null ? [] : outsideOf(marker.parentElement);
      for (const element of outside) {
        element.setAttribute("inert", "");
      }
      return outside;
    }),
    () => Effect.never,
    (outside) =>
      Effect.sync(() => {
        for (const element of outside) {
          element.removeAttribute("inert");
        }
      }),
  ).pipe(Effect.as(Component.noop)),
);

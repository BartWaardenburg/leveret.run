/** The gestures that leave the scroll to the page: on in the page, off while the map fills it. */
import type { Map as MapLibreMap } from "maplibre-gl";
import type { MapOptions } from "./protocol.ts";

/**
 * The time after a blocked gesture in which the help text of MapLibre stays, in
 * milliseconds. MapLibre hides the text with a timer of 100 ms. The timer
 * throws when `disable()` removed the text before.
 */
const HELP_MS = 120;

/** The events that MapLibre blocks and answers with the help text. */
const BLOCKED_EVENTS = ["wheel", "touchmove"];

interface PageGestures {
  readonly setShared: (shared: boolean) => void;
  readonly remove: () => void;
}

/**
 * Follows the blocked gestures of a map in `host`. `setShared(false)` waits for the
 * help text of the last one. MapLibre gets no new gesture in that time, so
 * a wheel that keeps turning cannot hold the wait open.
 */
export const pageGestures = (
  map: MapLibreMap,
  host: HTMLElement,
  afterMillis: MapOptions["afterMillis"],
): PageGestures => {
  let hiddenAt = 0;
  let cancelWait: (() => void) | null = null;

  const hold = (event: Event): void => event.stopPropagation();
  const endWait = (): void => {
    if (cancelWait !== null) {
      cancelWait();
      cancelWait = null;
      for (const type of BLOCKED_EVENTS) {
        host.removeEventListener(type, hold, true);
      }
    }
  };
  map.on("cooperativegestureprevented", () => {
    hiddenAt = performance.now() + HELP_MS;
  });

  return {
    setShared: (shared) => {
      endWait();
      if (shared) {
        map.cooperativeGestures.enable();
        return;
      }
      const left = hiddenAt - performance.now();
      if (left <= 0) {
        map.cooperativeGestures.disable();
        return;
      }
      for (const type of BLOCKED_EVENTS) {
        host.addEventListener(type, hold, true);
      }
      cancelWait = afterMillis(left, () => {
        endWait();
        map.cooperativeGestures.disable();
      });
    },
    remove: endWait,
  };
};

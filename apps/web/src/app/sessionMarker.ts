/**
 * The marker of the browser session. Tabs share one session cookie, and a
 * page cannot read it. Each sign-in and sign-out of this origin writes a new
 * marker to `localStorage`. A page that finds another marker than the one it
 * opened with knows at once, without a request, that its user can be
 * different. The marker holds the time of the write and a random number, and no
 * data of the user.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { Subscription, type View } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

/** The key of the marker in `localStorage`. */
const MARKER_KEY = "leveret.session-marker";

/** The document event that tells a page to compare its marker. */
const COMPARE_EVENT = "leveret:session-marker";

/** The marker, `""` before the first write, or `null` when `localStorage` is not available. */
export const readMarker = (): string | null =>
  Result.getOrNull(Result.try(() => globalThis.localStorage.getItem(MARKER_KEY) ?? ""));

/** Writes a new marker. A browser without `localStorage` keeps none. */
const renewMarker = Effect.gen(function* () {
  const marker = `${yield* Clock.currentTimeMillis}.${yield* Random.nextInt}`;
  return Result.try(() => {
    globalThis.localStorage.setItem(MARKER_KEY, marker);
  });
});

/**
 * Runs a request that can open or end a session, and then writes a new
 * marker. A request without an answer can have reached the API, so a failure
 * and an interruption write one too.
 */
export const changesSession = <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.ensuring(request, renewMarker);

/** Tells if two markers belong to one session. Without `localStorage` no page can know that. */
export const sameMarker = (left: string | null, right: string | null): boolean =>
  left !== null && left === right;

/**
 * Tells if the marker is newer than the document of the page. The server
 * then rendered the page for a session that can be over.
 */
export const isNewerThanPage = (marker: string | null): boolean =>
  marker !== null &&
  marker !== "" &&
  Number(Str.split(".")(marker)[0]) > globalThis.performance.timeOrigin;

/** Sends `COMPARE_EVENT` when another tab writes a marker, and when the page returns from the back-forward cache. */
const relayWindowEvents = Effect.acquireRelease(
  Effect.sync(() => {
    const page = globalThis.window;
    if (page === undefined) {
      return () => undefined;
    }
    const compare = (): void => {
      page.document.dispatchEvent(new CustomEvent(COMPARE_EVENT));
    };
    const onStorage = ({ key }: StorageEvent): void => {
      // `localStorage.clear()` sends an event without a key.
      if (key === MARKER_KEY || key === null) {
        compare();
      }
    };
    const onPageShow = ({ persisted }: PageTransitionEvent): void => {
      if (persisted) {
        compare();
      }
    };
    page.addEventListener("storage", onStorage);
    page.addEventListener("pageshow", onPageShow);
    return () => {
      page.removeEventListener("storage", onStorage);
      page.removeEventListener("pageshow", onPageShow);
    };
  }),
  (stop) => Effect.sync(stop),
);

/**
 * The marker at each event that can come with a change of the session in
 * another tab. The page handles the event before the browser paints again.
 */
export const onMarkerEvent = <Message>(
  handler: View.Handler<Message, unknown>,
): ReadonlyArray<Subscription.Subscription<Message>> => [
  HtmlSubscription.onCustomEvent(COMPARE_EVENT, handler),
  Subscription.make(
    "session-marker-relay",
    Stream.unwrap(Effect.as(relayWindowEvents, Stream.never)),
  ),
];

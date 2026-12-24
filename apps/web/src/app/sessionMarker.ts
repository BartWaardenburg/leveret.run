/**
 * The marker of the browser session. Tabs share one session cookie, and a
 * page cannot read it. Each sign-in and sign-out of this origin makes a new
 * marker, writes it to `localStorage` and sends it to the open tabs. A page
 * that finds another marker than the one it opened with knows at once,
 * without a request, that its user can be different. The marker holds the time
 * of the change and a random number, and no data of the user.
 *
 * A full or blocked `localStorage` does not keep the marker. The page then
 * knows only the changes that it heard, so its marker starts with `UNSURE`.
 * Without a `BroadcastChannel` as well, a page hears no change. It then checks
 * the session at the next focus or return to the tab, not before.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { pipe } from "effect/Function";
import * as MutableRef from "effect/MutableRef";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

/** The key of the marker in `localStorage`. */
const MARKER_KEY = "leveret.session-marker";

/** The document event that tells a page to compare its marker. Its `detail` can hold a marker of another tab. */
const COMPARE_EVENT = "leveret:session-marker";

/** The channel on which a tab sends each new marker to the other tabs. */
const MARKER_CHANNEL = "leveret.session-marker";

/** The first character of a marker that `localStorage` does not hold. */
const UNSURE = "?";

/** The newest marker that this page made or heard, or `""` before the first one. */
const heard = MutableRef.make("");

/** The time of the session change that made a marker, or 0 without one. */
const changeTime = (marker: string): number =>
  Number(pipe(marker, Str.replace(UNSURE, ""), Str.split("."))[0]);

/** The marker in `localStorage`, or `""` without one. */
const storedMarker = (): string =>
  Result.getOrElse(
    Result.try(() => globalThis.localStorage.getItem(MARKER_KEY) ?? ""),
    () => "",
  );

/** Tells if the code runs in a browser page. A server render has no storage and no marker. */
const inBrowser = (): boolean =>
  Result.getOrElse(
    Result.try(() => globalThis.localStorage !== undefined),
    () => true,
  );

/** Writes a marker, when `localStorage` is not full and not blocked. */
const storeMarker = (marker: string): void => {
  Result.try(() => {
    globalThis.localStorage.setItem(MARKER_KEY, marker);
  });
};

/**
 * The marker of the browser now, or `null` in a server render. A browser
 * without a marker, or with an older one than this page heard, gets a new one
 * with the time of the last change. It differs from the marker before, so a
 * change that this page did not hear still counts as a change. The marker is
 * unsure when `localStorage` does not keep it.
 */
export const readMarker = (): string | null => {
  if (!inBrowser()) {
    return null;
  }
  const last = MutableRef.get(heard);
  const isCurrent = (marker: string): boolean =>
    marker !== "" && changeTime(marker) >= changeTime(last);
  const stored = storedMarker();
  if (isCurrent(stored)) {
    return stored;
  }
  storeMarker(
    `${changeTime(last)}.${globalThis.crypto.getRandomValues(new Uint32Array(1)).join()}`,
  );
  const written = storedMarker();
  return isCurrent(written) ? written : `${UNSURE}${last}`;
};

/** Sends a marker to the other tabs. */
const sendMarker = (marker: string): void => {
  if (globalThis.window !== undefined && globalThis.BroadcastChannel !== undefined) {
    const channel = new BroadcastChannel(MARKER_CHANNEL);
    channel.postMessage(marker);
    channel.close();
  }
};

/**
 * Makes a new marker. The old marker goes first, so a tab that does not hear
 * the new one finds no marker when the write fails.
 */
const renewMarker = Effect.gen(function* () {
  const marker = `${yield* Clock.currentTimeMillis}.${yield* Random.nextInt}`;
  MutableRef.set(heard, marker);
  Result.try(() => {
    globalThis.localStorage.removeItem(MARKER_KEY);
  });
  storeMarker(marker);
  sendMarker(marker);
});

/**
 * Runs a request that can open or end a session, and then makes a new
 * marker. A request without an answer can have reached the API, so a failure
 * and an interruption make one too.
 */
export const changesSession = <A, E, R>(request: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.ensuring(request, renewMarker);

/** Tells if two markers belong to one session. No page can know that of an unsure marker. */
export const sameMarker = (left: string | null, right: string | null): boolean =>
  left !== null && !Str.startsWith(UNSURE)(left) && left === right;

/** Tells if a marker comes from a later session change than another marker. */
export const isLaterMarker = (marker: string | null, other: string | null): boolean =>
  marker !== null && other !== null && changeTime(marker) > changeTime(other);

/**
 * Tells if the marker is newer than the document of the page. The server
 * then rendered the page for a session that can be over.
 */
export const isNewerThanPage = (marker: string | null): boolean =>
  marker !== null && changeTime(marker) > globalThis.performance.timeOrigin;

/**
 * Sends `COMPARE_EVENT` when another tab makes a marker, and when the page
 * returns from the back-forward cache. An open channel can keep a page out of
 * that cache, so the channel closes while the page is away.
 */
const relayWindowEvents = Effect.acquireRelease(
  Effect.sync(() => {
    const page = globalThis.window;
    if (page === undefined) {
      return () => undefined;
    }
    const compare = (detail: unknown): void => {
      page.document.dispatchEvent(new CustomEvent(COMPARE_EVENT, { detail }));
    };
    const onMessage = ({ data }: MessageEvent<unknown>): void => {
      // A channel also gets the markers of its own page.
      if (data !== MutableRef.get(heard)) {
        compare(data);
      }
    };
    const listen = (): BroadcastChannel | null => {
      if (globalThis.BroadcastChannel === undefined) {
        return null;
      }
      const channel = new BroadcastChannel(MARKER_CHANNEL);
      channel.addEventListener("message", onMessage);
      return channel;
    };
    const channel = MutableRef.make(listen());
    const onStorage = ({ key }: StorageEvent): void => {
      // `localStorage.clear()` sends an event without a key.
      if (key === MARKER_KEY || key === null) {
        compare(null);
      }
    };
    const onPageHide = (): void => {
      MutableRef.get(channel)?.close();
    };
    const onPageShow = ({ persisted }: PageTransitionEvent): void => {
      if (persisted) {
        MutableRef.set(channel, listen());
        compare(null);
      }
    };
    page.addEventListener("storage", onStorage);
    page.addEventListener("pagehide", onPageHide);
    page.addEventListener("pageshow", onPageShow);
    return () => {
      page.removeEventListener("storage", onStorage);
      page.removeEventListener("pagehide", onPageHide);
      page.removeEventListener("pageshow", onPageShow);
      MutableRef.get(channel)?.close();
    };
  }),
  (stop) => Effect.sync(stop),
);

/** Keeps the marker of another tab when it is newer than the last one. */
const hear = (marker: unknown): void => {
  if (typeof marker === "string" && changeTime(marker) >= changeTime(MutableRef.get(heard))) {
    MutableRef.set(heard, marker);
  }
};

/**
 * The marker at each event that can come with a change of the session in
 * another tab. The page handles the event before the browser paints again.
 */
export const onMarkerEvent = <Message>(
  toMessage: () => Message,
): ReadonlyArray<Subscription.Subscription<Message>> => [
  HtmlSubscription.onCustomEvent(COMPARE_EVENT, ({ detail }) => {
    hear(detail);
    return toMessage();
  }),
  Subscription.make(
    "session-marker-relay",
    Stream.unwrap(Effect.as(relayWindowEvents, Stream.never)),
  ),
];

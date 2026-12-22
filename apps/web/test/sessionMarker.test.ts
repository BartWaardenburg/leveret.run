import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { changesSession, onMarkerEvent, readMarker } from "../src/app/sessionMarker.ts";

const CHANNEL = "leveret.session-marker";
const EVENT = "leveret:session-marker";

/** The next message of the channel, as another tab gets it. */
const nextMessage = Effect.callback<unknown>((resume) => {
  const channel = new BroadcastChannel(CHANNEL);
  channel.addEventListener("message", ({ data }) => {
    channel.close();
    resume(Effect.succeed(data));
  });
});

/** A `localStorage` that throws at each use, as with blocked cookies. */
const blockStorage = (): void => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => Effect.runSync(Effect.die("SecurityError")),
  });
};

describe("the session marker in a browser with a blocked localStorage", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    vi.stubGlobal("window", Object.assign(new EventTarget(), { document: new EventTarget() }));
    blockStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, "localStorage");
    if (before !== undefined) {
      Object.defineProperty(globalThis, "localStorage", before);
    }
  });

  it.live("sends each change of the session to the other tabs", () =>
    Effect.gen(function* () {
      const first = readMarker();
      const [message] = yield* Effect.all([nextMessage, changesSession(Effect.void)], {
        concurrency: "unbounded",
      });
      expect(readMarker()).not.toBe(first);
      expect(readMarker()).toBe(`?${String(message)}`);
    }),
  );

  it.live("hears a change of the session from another tab, and not its own changes", () =>
    Effect.gen(function* () {
      const details = new Set<unknown>();
      const { document } = globalThis.window;
      const heard = yield* Deferred.make<void>();
      document.addEventListener(EVENT, (event) => {
        details.add(event instanceof CustomEvent ? event.detail : null);
        Deferred.doneUnsafe(heard, Effect.void);
      });
      const relays = Arr.filter(
        onMarkerEvent(() => null),
        ({ name }) => name === "session-marker-relay",
      );
      yield* Effect.forEach(relays, ({ stream }) =>
        Effect.forkScoped(Stream.runDrain(stream), { startImmediately: true }),
      );
      yield* changesSession(Effect.void);
      const other = new BroadcastChannel(CHANNEL);
      other.postMessage("5.1");
      yield* Deferred.await(heard);
      other.close();
      expect([...details]).toStrictEqual(["5.1"]);
    }),
  );
});

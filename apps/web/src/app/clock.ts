import * as Clock from "effect/Clock";
import * as Stream from "effect/Stream";
import { Subscription } from "effect/ui";

/** How often a page reads the clock again while it is open. */
const CLOCK_INTERVAL = "1 minute";

/**
 * Reads the clock once a minute while the page is open. A page that names
 * "this week" or sums the last seven days then follows a change of the date,
 * also after the browser wakes a background tab.
 */
export const clockSubscription = <M>(toMessage: (now: number) => M): Subscription.Subscription<M> =>
  Subscription.make(
    "clock",
    Stream.tick(CLOCK_INTERVAL).pipe(
      Stream.mapEffect(() => Clock.currentTimeMillis),
      Stream.map(toMessage),
    ),
  );

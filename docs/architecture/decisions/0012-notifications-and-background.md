# 0012: Signals on the watch, background work and push

Status: proposed, 2026-12-15.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts or comes from a secondary source.

## Context

Three kinds of signal exist:

1. During the run: a new step, a value outside the target.
2. Before the run: the prepared run must reach the watch.
3. After the run: the run is ready for review.

## Facts

| Fact                                                                                                                                                                                                         | Source                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Haptics and short audio work in the background during a workout session.                                                                                                                                     | Verified, <https://developer.apple.com/documentation/healthkit/running-workout-sessions>                                  |
| A haptic stops heart-rate collection until it ends.                                                                                                                                                          | Verified                                                                                                                  |
| A watch application registers for remote notifications on watchOS 7 and later.                                                                                                                               | Verified                                                                                                                  |
| A watch application with a complication on the active face gets about 4 background tasks per hour.                                                                                                           | Verified                                                                                                                  |
| HealthKit background delivery on the phone wakes the application at most one time per period, and stops after 3 failures to answer.                                                                          | Verified                                                                                                                  |
| A Worker reaches the Apple push service in production through an HTTP/2 upgrade that Cloudflare does not document. It fails in local development. One report of a failure from a cron handler has no answer. | Verified for the statement of the Cloudflare engineer and the report, <https://github.com/cloudflare/workerd/issues/4841> |

## Choice

### During the run: local only

The watch makes each signal itself from the step state machine. No signal during a run needs a network. See 0005 for the haptic rules.

### Push is an extra, not a base

No function depends on a push.

| Need                                                                      | Without push                                                                                                      | With push                                                         |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The prepared run on the watch                                             | The watch gets the list at each start and in each background task. The phone passes it through WatchConnectivity. | A silent push makes the phone and the watch get the list at once. |
| The run is ready for review                                               | The phone and the web show it at the next open.                                                                   | A visible notification on the phone.                              |
| A new run in Apple Health (the path before our watch application records) | HealthKit background delivery wakes the phone application.                                                        | Not applicable                                                    |

### The push sender

- The API Worker signs the token with ES256 (WebCrypto) and calls the Apple push service.
- A Queue holds each push. A failed push goes back to the Queue with a delay and stops after a fixed count.
- The device table holds the push token per device.
- If the Worker path fails in production, the sender moves to the Valhalla container or to a small relay. The Queue message does not change.

### Server background work

| Work                                         | Mechanism                            |
| -------------------------------------------- | ------------------------------------ |
| Ingest of a run                              | Workflow (see 0006)                  |
| Import of a zip with many files              | Queue: one message per file          |
| The daily fitness update                     | Cron, then one workflow run per user |
| A rebuild after a model change               | Queue with a rate limit              |
| Deletion of an account after its wait period | Cron                                 |

## Why

- A run must work in a forest with no signal, so the watch cannot wait for a server.
- Push from a Worker rests on behaviour without a document. A design that works without push removes that risk.

## Reversal

Easy.

## Spike

Send one push to the phone from a deployed Worker on a cron trigger and from a request handler, 20 times each. Pass: each one arrives. Do this before any screen depends on push.

# 0004: Native or cross-platform for the phone and the watch

Status: proposed, 2026-12-15. [0015](0015-phone-first.md) replaces decision 4: the phone has SwiftUI screens from the first phone slice, and no web view.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts or comes from a secondary source. "Guess" has no source.

## Context

The watch application must run a structured workout, show a route, read power and work without the phone. The phone application prepares and reviews, and it is the bridge to Apple Health and to the watch.

## What Apple's Workout application gives for free

With WorkoutKit, a phone application can send a custom workout to Apple's Workout application on the watch. No own watch application is necessary (inferred from the API availability and the WWDC23 session).

| Need                                                        | Apple's Workout application with WorkoutKit                                                         | Source                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Structured workout: warm-up, blocks with repeats, cool-down | Yes                                                                                                 | Verified, <https://developer.apple.com/documentation/workoutkit>                               |
| Step goals by time, distance or open                        | Yes                                                                                                 | Verified                                                                                       |
| A name per step                                             | Yes, iOS 18 and watchOS 11                                                                          | Verified                                                                                       |
| Alerts for power, speed, heart rate and cadence             | Yes as an API. For running power, the application must ask `supportsAlert` at run time.             | Verified API, inferred for running                                                             |
| "What is left in this step, what is next"                   | Yes                                                                                                 | Verified, <https://support.apple.com/guide/watch/create-a-custom-workout-apd66fcd5c5c/watchos> |
| Workouts that are already on the watch                      | Yes: `WorkoutScheduler`, 15 at a time in the 2023 session; read `maxAllowedScheduledWorkoutCount`   | Verified                                                                                       |
| The run in Apple Health after the run                       | Yes: workout, route, running power, speed, stride length, ground contact time, vertical oscillation | Verified                                                                                       |

Where it stops:

| Need                                        | Result                                                                                                        | Source                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Follow a route that Leveret supplies        | Not possible. No API puts a route in the Workout application or in Maps.                                      | Verified by absence in the documents                              |
| Our own screen with our numbers             | Not possible.                                                                                                 | Inferred                                                          |
| Power from the Stryd pod                    | Not possible. The Workout application uses the power of the watch. Health devices cover cycling sensors only. | Verified for cycling; inferred for the pod                        |
| Targets against the critical power of Stryd | Wrong numbers. The power of the watch and the power of the pod are different measures (inferred).             | Inferred                                                          |
| Comparison with earlier runs during the run | Not possible.                                                                                                 | Inferred                                                          |
| Power zones for running                     | Not present. The 2026 zones API covers heart rate and cycling power.                                          | Verified, <https://developer.apple.com/videos/play/wwdc2026/207/> |

Conclusion: WorkoutKit is a cheap second path for a runner without a pod. It cannot be the product for this owner.

## Options for our own applications

| Option               | Watch                                                   | Phone       | Source                          |
| -------------------- | ------------------------------------------------------- | ----------- | ------------------------------- |
| Swift and SwiftUI    | Full access                                             | Full access |                                 |
| React Native or Expo | No watchOS runtime. A Swift target is necessary anyway. | Possible    | Inferred from community sources |
| Flutter              | watchOS is not supported.                               | Possible    | Inferred                        |
| Kotlin Multiplatform | Shared logic only, no user interface                    | Possible    | Inferred                        |

## Choice

1. The watch application is Swift and SwiftUI, as an independent watch application. No other option exists.
2. The phone application is Swift and SwiftUI. It shares Swift packages with the watch: the generated API client, the step state machine, the local store and the tokens.
3. The phone application has native code for the parts that need the device: sign-in, HealthKit, the link to the watch, the pod settings and "send to watch".
4. For the prepare and review screens, the phone application starts with the web application in a web view. A screen moves to SwiftUI when the web view is the limit. The owner decided against this point (see [0015](0015-phone-first.md)).

## Why

- A cross-platform phone application would add a second user interface stack next to SwiftUI, which the watch needs in any case.
- Point 4 means the custom charts exist one time at the start. The owner is a frontend developer, and Swift is new work.
- The watch is the client that only Leveret can supply. The time goes there first.

## What this choice costs

- Two languages in one repository, with two sets of gates (see 0014).
- A web view on the phone does not feel native. It also needs a session handoff from the native sign-in to the web view.
- Apple can reject an application that is mostly a web view (App Store Review Guideline 4.2). This does not matter for TestFlight use by the owner. It matters before a public launch.

## Reversal

The watch choice has no alternative. The phone choice is easy to change per screen.

## Cost of distribution

The Apple Developer Program costs 99 USD per year (verified). A free team gives profiles of 7 days, which is not usable for a watch application in daily use (verified limit, inferred conclusion). TestFlight builds last 90 days (verified).

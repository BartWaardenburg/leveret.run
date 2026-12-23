# 0015: A phone and watch product: native phone, offline reads, one store per user

Status: decided by the owner, 2026-12-15. This record changes parts of 0001, 0003, 0004, 0007, 0009, 0013 and the plan.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The first design had the shape of isagentready: the web is the main client, and one D1 database holds each row. The owner said that Leveret is mainly a phone and watch product, sold through the App Store, and that a copy of isagentready is not the goal.

## Decisions

| Topic                   | Decision                                                                                  | Replaces                                |
| ----------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------- |
| Platforms               | Apple only: iPhone and Apple Watch.                                                       | Not stated before                       |
| Phone screens           | SwiftUI from the first phone slice. No web view.                                          | 0004, point 4                           |
| The web application     | A side client: the route builder and the review on a large screen.                        | 0001: the web as the main client        |
| Phone data              | The phone keeps a local copy and reads it with no connection. An edit needs a connection. | 0006: each screen reads from the server |
| User data on the server | One Durable Object with SQLite per user.                                                  | 0001 and 0003: one D1 database          |
| Server stack            | Effect 4 and Alchemy stay.                                                                | No change                               |
| Phone map               | MapLibre Native with our tiles and our style.                                             | No change to 0007                       |

## Consequences

### Clients

- The phone application has its own screens for prepare and review, with its own charts in SwiftUI `Canvas`.
- The chart geometry of 0013 is now necessary, not optional: one specification with test vectors, one implementation in TypeScript and one in Swift.
- `DESIGN.md` is the input for the screens. Its run signature and its workout strip are the two shared marks. Each exists on the web, the phone and the watch.
- The Swift packages of 0014 get one more: `LeveretStore`, the local store and the sync client of the phone.
- No shared logic library in a third language is necessary, because the product is Apple only.

### The store per user

| Data                                                                    | Place                                                                               |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Accounts, passkeys, sessions, devices, the security log                 | One small D1 database. A sign-in must find the user before the user store is known. |
| Workouts, routes, goals, planned runs, runs, the stored values of a run | The user store: one Durable Object with SQLite per user                             |
| Recordings, sample objects, route packs                                 | R2, with the user identifier in the key (0003, no change)                           |
| The catalogue of workout templates                                      | Data in the repository (0011, no change)                                            |

Why: writes of one user go in order through one object, the load of one user does not slow another user, and storage costs $0.20 per GB-month against $0.75 for D1 (verified, <https://developers.cloudflare.com/durable-objects/platform/pricing/>). One object holds 10 GB (verified).

What it costs:

- A query over all users needs one call per user store. Statistics and support tools need their own path.
- A schema change runs in each user store at its next use. The migration code must accept a store of each older version.
- A rebuild after a model change (0010) goes through a Queue: one message per user.
- isagentready gives no model for this. Its data layer is D1.

### Sync to the phone

- Each change in a user store gets a number that only goes up.
- The phone asks for "each change after number N" and writes the result to its local store. This is one endpoint.
- The user store holds a WebSocket with hibernation to each open phone application and sends "new changes" on it. Without the socket, the phone asks at its start and after a push.
- The phone edits through the API. It writes the answer of the server to its local store. No offline edit exists, so no merge exists.
- The watch keeps its own rules (0006): it reads prepared runs and writes recordings.

### The web application

- It uses Effect UI ([0016](0016-web-with-effect-ui.md)) and the tokens of 0013.
- Its first screens are the review of a run and the history, because slice 1 needs them before the phone application exists.
- The route builder is the main reason for the web application after that.

## Risks

- More Swift work before the first phone release. The owner is a frontend developer, and Swift is new work.
- Two chart implementations can drift. The shared vectors are the guard.
- The user store with Effect and Alchemy is not proved in isagentready. A spike must show the migration, the test lane and the backup.
- A backup is now one export per user store, not one database export.

## Points from DESIGN.md that need a decision

| Point                                                              | Conflict                                                                                                               | Proposal                                                                                                         |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| "A step change is a full-screen signal with a haptic pattern"      | A haptic stops heart-rate collection until it ends (verified, 0005). A long pattern loses samples at each step change. | Keep the full-screen signal for 3 seconds. Use one short pulse. Measure the lost samples in spike 4 of 0005.     |
| The run families (Easy, Reps, Long, Steady hard, Test)             | 0010 matched runs by a structure signature only.                                                                       | The family is the first key, the structure is the second. A planned run takes its family from the workout.       |
| "The finish time prediction uses a formula that is not calibrated" | No conflict.                                                                                                           | 0010 gives the model, its calibration and its back-test.                                                         |
| A run that left its plan needs two strips                          | 0006 stores the step events of the watch and the computed steps.                                                       | Both exist, so the two strips have their data.                                                                   |

## Reversal

- Native phone screens: hard to reverse in the sense of lost work, easy in the sense of the architecture.
- The store per user: hard after the first users. A move to one database needs a copy of each user store.
- Offline reads: easy.

## Spikes

1. A user store with two tables, one migration and the change number, in the stack lane of isagentready. Pass: a test adds a column to a store of the older version and reads old rows.
2. The run signature and the workout strip from one vector file, drawn in TypeScript and in Swift. Pass: the same path points.
3. The phone reads its local store in flight mode after one sync.

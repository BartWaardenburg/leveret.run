# Build plan

Status: proposal, 2026-12-15, updated after the grill ([grill-2026-12-15.md](grill-2026-12-15.md)). Each slice is thin and vertical: it ends in something that the owner uses.

## The outcome behind the plan

The request is an architecture. The outcome is: the owner prepares, runs and reviews each run in Leveret, and needs no other tool for it. Slice 2 makes that true for one workout run. Each later slice removes one reason to open another tool. After that, the owner sells hosted subscriptions.

The outcome needs this access from the owner:

- an Apple Developer account (the owner has one)
- a watch and the pod for field runs
- one bulk export from Stryd
- the account archive of Strava

## Before the first watch run: four spikes

Each spike answers one question that can change the design. None of them produces product code.

| Spike                                        | Question                                                                                                      | Pass                                                         | Record                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| A. Pod in the background                     | Does our watch application keep the pod connection for 60 minutes with the display off and the phone at home? | No gap in power longer than 3 seconds                        | [0005](decisions/0005-watch-recorder-and-sensors.md)        |
| B. What Stryd still gets                     | After a run that Leveret records, does the pod send the run to the Stryd phone application?                   | A yes or a no. The owner records with Leveret in both cases. | [0005](decisions/0005-watch-recorder-and-sensors.md)        |
| C. Contract to Swift                         | Does a schema of the prepared run give Swift types that decode on the watch?                                  | No hand-written type between server and watch                | [0002](decisions/0002-shared-contract-and-logic.md)         |
| D. The owner's workouts in the workout model | Does each planned workout of the owner fit the model?                                                         | No lost step                                                 | [0011](decisions/0011-workouts-catalogue-and-generation.md) |

If spike A fails, the product has no pod power on the watch, and the plan needs a new start. Do spike A in the same weeks as slice 1, because slice 1 does not need the watch.

## Slice 0: a clean repository with the stack

- A new git history from one root revision, without the old application. A private copy keeps the old history.
- The license file (Functional Source License) and a `.gitignore` that keeps the private run data out.
- The content check of isagentready, because the repository is public.
- The workspace of isagentready: `alchemy.run.ts`, `apps/api` with a health endpoint, `apps/web` with one Effect UI page, `packages/contract`, `packages/db` with the first migration, the gates and the CI.
- An Xcode project with a phone target and a watch target that build.
- One preview stage on Cloudflare.
- The removal of the old services (Neon, Vercel, Upstash, the R2 tiles bucket), with no export. The build thread shows the list of services to the owner before it deletes one.

Done when: `pnpm check`, `pnpm test`, `pnpm fallow` and the stack lane pass, the watch application starts on the owner's watch, and the old services are gone.

## Slice 1: the history and critical power

The owner decided that Leveret's own critical power sets the targets from the first run. That value needs the history, so the history comes first.

- A passkey sign-in on the web for the one account.
- Import of the Stryd bulk export (FIT files) through a Queue.
- The web screens are Effect UI ([0016](decisions/0016-web-with-effect-ui.md)), with no spike before them.
- The run list and one review page per run: power, heart rate and pace over time.
- The models: power curve, critical power, load, fitness, fatigue, form.
- The Stryd value per run date next to our critical power, as a report.

Done when: the owner sees each old run in Leveret, and the critical power back-test has a report that the owner accepts as the base for targets.

## Slice 2: one workout run, from the plan to the review

This is the smallest thing that the owner uses on a real run.

| Part    | Scope in this slice                                                                                                                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workout | One workout file in the repository, in the workout model. No builder.                                                                                                                                                 |
| Compile | The server compiles it with the critical power of slice 1.                                                                                                                                                            |
| Sign-in | The watch gets its credential by a code.                                                                                                                                                                              |
| Watch   | Get the prepared run. Start a workout session. Pod power, heart rate, pace. One screen: step name, target and actual power, time or distance left in the step. One haptic per new step. Record. Save to Apple Health. |
| Upload  | Directly from the watch, with the hash and the receipt.                                                                                                                                                               |
| Ingest  | Store the recording and the sample object. Compute the step results. Update critical power and fitness.                                                                                                               |
| Review  | The review page of slice 1, with the workout steps laid over the charts, a table of planned against actual per step, and the earlier runs of the same kind.                                                           |

Not in this slice: the phone application, a route, a second workout.

Done when: the owner runs one interval workout with the phone at home, and reads the review page the same day. The field protocol of [0014](decisions/0014-testing-and-ci.md) records the gaps, the step times and the battery use.

## Slice 3: the phone application

The phone is the main client ([0015](decisions/0015-phone-first.md)), so it comes before the route.

- SwiftUI screens: the run list, the review of a run, the next runs.
- Passkey sign-in, and the watch credential from the phone.
- The local store and the sync: the phone shows its runs with no connection.
- Both sync paths: the "next runs" list to the watch and the recording through the phone.
- "To watch" on the phone.
- Apple Health: read the runs of other applications as source runs, with the duplicate rules.

Done when: a run from the phone is on the watch within a minute, the review opens on the phone after the run, and the run list opens in flight mode.

## Slice 4: a route on the watch

- GPX import on the phone and the web, with the map, the distance and the elevation profile.
- A run is a route and a workout together.
- The watch shows the route line, the position and the direction on a plain ground, as a second screen.
- The review shows the route.

Done when: the owner follows an imported route on a real run without the phone.

## Slice 5: workouts in the application

- The workout builder on the web.
- The catalogue with templates and parameters, and a pick screen.
- The calendar of planned runs.

Done when: the owner needs no file edit to plan a week.

## Slice 6: the goal and the prediction

- A goal: a race date, a distance and a target time.
- The prediction as a range, with its back-test. The server has both ([0010](decisions/0010-models.md)). The web and the phone do not show them yet.
- "What the target time needs."
- The effect of a run on the prediction, as a small part of the review.

Done when: the prediction page shows the range, and the back-test report shows how often the range held an earlier race.

## Slice 7: the route builder

- Valhalla in a container, with the graph of the Netherlands.
- The builder on the web: click, snap, drag, undo, the profile.
- GPX export.

Status: the builder, the snap and elevation endpoints, the direct router, GPX export, the conditional `ValhallaRouter` Cloudflare Container (`VALHALLA_IMAGE`), and local Spike 1 numbers are in the code (`tooling/valhalla/README.md`). Cloudflare cloud cold-start numbers follow the prod container deploy.

Done when: the owner builds a route of 15 km in the builder and runs it.

## Slice 8: generated workouts and a plan

- "A workout for today" by rules.
- A plan to the goal by rules, with the load limit.
- The validation of each generated workout.

Done when: the owner follows a generated week and the load stays inside the limit.

## Slice 9: depth

In the order of value for the owner:

1. The vector route pack on the watch.
2. The structure detection for runs without a plan, and the import of the Strava archive.
3. Push for "to watch" and "run ready", after the push spike.
4. Weather per run and the temperature correction, if the back-test supports it.
5. The FIT upload that adds the Stryd metrics to a run.

## Before the first paying user

The owner plans to sell hosted subscriptions, after he uses the product on his own runs. See [open-questions.md](open-questions.md) for the full list.

- Consent, a privacy statement, export and deletion, and an assessment of the risks of health data.
- Billing.
- The planet tiles and a routing host for more countries.
- A start path for a new user without a history.

## Later, behind a decision

- An export to Apple's Workout application with WorkoutKit.
- A language model for free-text requests.

## Order and risk

| Slice | Main risk                                                   | The check that finds it early                        |
| ----- | ----------------------------------------------------------- | ---------------------------------------------------- |
| 1     | Our critical power is far from the Stryd value              | The back-test report                                 |
| 2     | The pod connection in the background                        | Spike A                                              |
| 2     | The step state machine differs between Swift and TypeScript | The shared vectors                                   |
| 3     | The watch drawing costs too much battery                    | Spike 2 of [0007](decisions/0007-maps-and-routes.md) |
| 4     | WatchConnectivity is slow                                   | Both paths exist; measure the time to the receipt    |
| 7     | The container start is too slow for a builder               | Spike 1 of [0007](decisions/0007-maps-and-routes.md) |

## What each slice must keep true

- The gates of [0014](decisions/0014-testing-and-ci.md) pass.
- A new document has a schema and a version in `packages/contract`.
- A new model has an outside oracle.
- A new write that can repeat has a test that repeats it.

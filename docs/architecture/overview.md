# Architecture overview

Status: proposal, 2026-12-15. Each choice has a record in [decisions/](decisions/). The product is in [PRODUCT.md](../../PRODUCT.md).

## The system in five sentences

1. One backend on Cloudflare holds each document and runs each model.
2. The web application and the phone application prepare and review.
3. The watch application runs the workout, shows the route and records the run, with no connection.
4. The server compiles a run before it goes to the watch, so the watch needs no model.
5. A recording arrives through an upload that is safe to repeat, so a run exists one time.

## Diagram

```text
 PREPARE                        RUN                           REVIEW

 Web (Effect UI)                                               Web
 Phone (SwiftUI, local copy)                                   Phone
      |                                                         ^
      | workout, route, goal                                    | stored values, samples
      v                                                         |
 +----------------------------- API Worker (Effect HttpApi) ------------------------------+
 |  compile: route + workout + critical power  ->  prepared run (flat steps, absolute)     |
 |  "next runs" list per user                                                              |
 |  PUT /runs/{id}/recording  (hash check, create-only)  ->  ingest in request handler     |
 +------+----------------+----------------+-----------------+-----------------+------------+
        |                |                |                 |                 |
       D1          Durable Object        R2               Cron            Valhalla
   accounts,        UserStore per   original run       hourly purge,     external server
   passkeys,        user (SQLite):  files, sample      expired sign-in   (VALHALLA_URL;
   sessions,        runs, plans,    binaries, map      row removal       direct fallback)
   tokens,          workouts,       tiles, glyphs
   rate limits,     routes
   devices
        ^
        |  prepared runs (pull at start, background task, or from the phone)
        v
 +-------------------- Watch (SwiftUI, independent application) --------------------+
 |  workout session  ->  samples  ->  step state machine  ->  screen, haptic        |
 |  power: Stryd pod (Bluetooth) or the watch       position: GPS                   |
 |  recording file (append, hash)  ->  upload direct, and through the phone         |
 |  HKWorkout with route  ->  Apple Health  ->  Strava                              |
 +----------------------------------------------------------------------------------+
```

## Clients

| Client | Technology                                                                                                | Role                                                     | Record                                               |
| ------ | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| Web    | Effect UI on a Worker, TypeScript styles ([0016](decisions/0016-web-with-effect-ui.md))                   | Prepare and review. The route builder.                   | [0001](decisions/0001-backend-and-web-stack.md)      |
| Phone  | Swift and SwiftUI, with a local copy for reads with no connection ([0015](decisions/0015-phone-first.md)) | Sign-in, Apple Health, the link to the watch, "to watch" | [0004](decisions/0004-native-clients.md)             |
| Watch  | Swift and SwiftUI, independent                                                                            | Run the workout, show the route, record                  | [0005](decisions/0005-watch-recorder-and-sensors.md) |

## Backend

| Part            | Use                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API Worker      | One `HttpApi`. Its OpenAPI document gives the Swift client. ([0002](decisions/0002-shared-contract-and-logic.md))                                                                                      |
| D1              | Accounts, passkeys, sessions, MCP tokens, rate limits, devices, and watch link codes                                                                                                                   |
| R2              | Original run files, compressed sample binaries, map tiles, and glyphs ([0003](decisions/0003-run-sample-storage.md))                                                                                   |
| Cron            | The hourly account purge and the removal of expired sign-in rows                                                                                                                                       |
| Durable Objects | One SQLite store per user: runs, plans, workouts, routes, settings ([0015](decisions/0015-phone-first.md))                                                                                             |
| Valhalla        | External routing server via `VALHALLA_URL` or conditional `ValhallaRouter` Cloudflare Container via `VALHALLA_IMAGE` (both empty falls back to the direct router); image built with `tooling/valhalla/` ([0007](decisions/0007-maps-and-routes.md)) |

No Workflow and no Queue exist. The request handler does the ingest. The store alarm of a user does the delayed work.

## Repository layout

```text
alchemy.run.ts        The one stack
apps/api              API Worker: HttpApi, the user store, cron, MCP
apps/web              Effect UI
apps/ios              Xcode project: the phone and the watch targets
packages/contract     Effect schemas, the HttpApi definition, openapi.json, test vectors
packages/db           SQL migrations of the accounts database
packages/models       Pure functions: power curve, critical power, load, prediction, structure
packages/workouts     The workout compiler, the catalogue, the generation rules
packages/ingest       FIT, GPX and Strava parsers, watch recording codec, sample codec, ZIP
packages/ui           Effect UI components and pure chart geometry
packages/tokens       Design tokens, with CSS and Swift outputs
swift/LeveretCore     Step state machine, recording writer, run journal, upload queue (no Apple framework)
swift/LeveretAPI      Generated client and types
swift/LeveretDevice   Workout session, power sources, location, haptics, with fakes
test/stack            The stack lane, with a fake watch client
tooling/              Lint plugin, fallow rules, token and client generators
tooling/maps          Manual build and upload of PMTiles and glyphs
tooling/valhalla      Manual build and upload of the Valhalla container image
```

## Data flow of the three moments

### Before the run

1. The runner makes or imports a route. The server stores the line, the distances and the heights.
2. The runner makes a workout, picks one, or asks for one. Each workout passes the validation ([0011](decisions/0011-workouts-catalogue-and-generation.md)).
3. The runner joins a route and a workout into a run.
4. The server compiles the run: flat steps with absolute targets from the critical power of today, and the simplified route.
5. The run enters the "next runs" list. The watch gets the list at its next sync, or at once when the runner presses "to watch" ([0006](decisions/0006-sync-and-offline.md)).

### During the run

1. The watch starts a workout session and connects to the power source.
2. Each second: new samples, the step state machine, the screen.
3. A new step gives one haptic and the step name.
4. The watch appends the samples to a file every few seconds.
5. The watch needs no network at any point.

### After the run

1. The watch closes the file, computes its hash, and saves the workout to Apple Health.
2. The watch uploads the file directly and through the phone. The server takes the first and answers both with the same receipt.
3. The server writes the sample object and computes the stored values of the run.
4. The fitness update computes critical power and fitness again. The next read of the prediction computes its old rows again ([0010](decisions/0010-models.md)).
5. The review screen reads the stored values from `UserStore` (the per-user Durable Object) and the samples of one run from R2. It finds the earlier runs of the same kind by the structure signature.

## Rules that hold everywhere

- The server owns each document. The watch reads prepared runs and writes recordings. It edits nothing.
- Each write that can repeat has a fixed identifier and a condition.
- Each model is a pure function with a version, on the server.
- Each document that crosses to Swift has a schema in `packages/contract` and a `version` field.
- Each D1 account query takes the user from the session, and each runner's data lives in a separate `UserStore` Durable Object.
- No function depends on a push ([0012](decisions/0012-notifications-and-background.md)).

## Deploy ordering

- Deploy the API Worker before or together with the web Worker. The web `/api` proxy forwards `x-leveret-user` directly to the API session middleware instead of running a `/auth/session` preflight.
- Do not roll back the API Worker alone while a newer web Worker is live. Roll back the web Worker first or roll back both Workers together.

## Decision records

| Record                                                      | Choice                                                                                     | Reversal              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------- |
| [0001](decisions/0001-backend-and-web-stack.md)             | The isagentready stack for the backend and the web                                         | Hard for the platform |
| [0002](decisions/0002-shared-contract-and-logic.md)         | One contract, generated Swift types, compiled runs, shared test vectors                    | Hard for the formats  |
| [0003](decisions/0003-run-sample-storage.md)                | Samples as one object per run in R2, stored values in D1                                   | Easy                  |
| [0004](decisions/0004-native-clients.md)                    | Swift for the watch and the phone; 0015 replaces the web view with SwiftUI screens         | Easy per screen       |
| [0005](decisions/0005-watch-recorder-and-sensors.md)        | Our own workout session; the pod over Bluetooth; one power source per run                  | Easy                  |
| [0006](decisions/0006-sync-and-offline.md)                  | A fixed run identifier, a content hash, two upload paths, ingest that is safe to repeat    | Hard for the format   |
| [0007](decisions/0007-maps-and-routes.md)                   | PMTiles on R2, MapLibre on web and phone, our own drawing on the watch, Valhalla run by us | Easy                  |
| [0008](decisions/0008-integrations.md)                      | Leveret records; files for history; Apple Health as the bridge; no Strava API              | Easy                  |
| [0009](decisions/0009-auth.md)                              | Passkeys and Sign in with Apple; a watch credential with a small scope                     | Hard for the domain   |
| [0010](decisions/0010-models.md)                            | Six pure models on the server, each with an outside oracle                                 | Easy                  |
| [0011](decisions/0011-workouts-catalogue-and-generation.md) | One workout model; a catalogue as data; rules first                                        | Hard for the model    |
| [0012](decisions/0012-notifications-and-background.md)      | Local signals on the watch; push as an extra                                               | Easy                  |
| [0013](decisions/0013-design-system.md)                     | Tokens as data with two outputs; pure chart geometry                                       | Easy                  |
| [0014](decisions/0014-testing-and-ci.md)                    | Logic in a Swift package that tests on Linux; a replay harness; a field protocol           | Easy                  |
| [0015](decisions/0015-phone-first.md)                       | Apple only; native phone screens; offline reads; one store per user                        | Hard for the store    |
| [0016](decisions/0016-web-with-effect-ui.md)                | The web application uses Effect UI, with no spike                                          | Easy now              |

## Verdict

The isagentready stack is the right base for the backend and the web. It covers about half of this product. The other half is the watch: a Swift application with a workout session, a Bluetooth sensor, its own map drawing and its own recording. No part of that stack helps there, and the risk of the product sits there. See [gaps.md](gaps.md), [open-questions.md](open-questions.md) and [plan.md](plan.md).

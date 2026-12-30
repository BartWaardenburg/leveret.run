# Leveret for iPhone and Apple Watch

This folder holds the Xcode project with three products and one test target:

- `Leveret`: the iPhone app, bundle identifier `run.leveret.app`.
- `LeveretWatch`: an independent watch app, bundle identifier `run.leveret.app.watch`. The iPhone app embeds it, but the watch app can also install alone.
- `LeveretWidgets`: the WidgetKit extension of the iPhone app, bundle identifier `run.leveret.app.widgets`. The iPhone app embeds it. It holds the Home Screen widgets and the Live Activity.
- `LeveretTests`: the unit tests of the iPhone app. They run in the app on a simulator.

The targets use the local packages in `swift/LeveretCore`, `swift/LeveretDevice` and `swift/LeveretAPI`. The `Leveret` target also links MapLibre Native 7.1.0 from `https://github.com/maplibre/maplibre-gl-native-distribution`. The watch app and the widgets do not link MapLibre.

## Folders

| Folder | Targets |
| --- | --- |
| `Leveret/` | `Leveret` |
| `LeveretWatch/` | `LeveretWatch` |
| `LeveretWidgets/` | `LeveretWidgets` |
| `LeveretTests/` | `LeveretTests`, with `WatchSettingsStore.swift` of the watch app |
| `PhoneShared/` | `Leveret` and `LeveretWidgets` |
| `Shared/` | The three products |
| `Config/` | The `Info.plist` and entitlements files of each product |

Each source folder is a synchronized folder. Xcode compiles each Swift file in the folder, so a new source file needs no project change. Do not put a plist in a source folder: Xcode then also copies it into the bundle as a resource.

The phone and the widget extension share the App Group `group.run.leveret.shared`. The phone writes `shared-snapshot.json` there, and the widgets read it. The phone also has the associated domain `webcredentials:leveret.run` and HealthKit.

A build with `CODE_SIGNING_ALLOWED=NO` has no entitlements. The App Group container, passkeys and HealthKit are then not available, and the app uses its fallbacks. The Keychain also refuses the session, so the manual sign-in fails. To sign in on a simulator, build with an ad-hoc signature: `CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=`.

## Project file

XcodeGen generates `Leveret.xcodeproj` from `project.yml`. Do not edit the project file in Xcode. Change `project.yml`, then run:

```sh
./scripts/generate-project.sh
```

Commit `project.yml` and the generated project together. XcodeGen also writes the files in `Config/` from `project.yml`.

To check that the committed project matches `project.yml`, run this command from the root of the repository:

```sh
apps/ios/scripts/generate-project.sh && git diff --exit-code apps/ios/Leveret.xcodeproj apps/ios/Config
```

## App icon

The logo files in `design/logo-final` are the source of the icons of the phone and the watch. After a change to the logo or to the map ground of the design tokens, draw the icons again and commit them:

```sh
apps/ios/scripts/generate-app-icon.sh
```

## Swift packages

MapLibre Native is one binary XCFramework of about 170 MB with a pinned checksum. The first resolve downloads it from GitHub. SwiftPM then keeps it in `~/Library/Caches/org.swift.swiftpm/artifacts/`, so later resolves do not download it again.

Resolve the packages as a separate step before a build. Run the command again when it fails, up to 3 times:

```sh
xcodebuild -resolvePackageDependencies -project apps/ios/Leveret.xcodeproj -scheme Leveret
```

Run one resolve at a time. Two resolves at the same time wait for the same artifact lock.

`Leveret.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved` pins the remote packages. Commit it with each package change.

## Maps

The map styles are `leveret-map-style-light.json` and `leveret-map-style-dark.json` in `Leveret/Resources/`. `pnpm tokens:write` writes them from `packages/tokens/src/mapStyle.ts`. Do not edit the files by hand. The map loads the style of the colour scheme of iOS.

`MapStyleLoader` fills the tile and glyph templates of the style, and `LeveretMapView` draws it with MapLibre. `RouteMapSurface` picks the source of a map in this order:

1. An offline pack on the iPhone that covers the route.
2. The tiles of the server, when the iPhone has a connection and `GET /map/manifest` reports `available: true`.
3. The drawn route without map tiles.

The demo has no server and no packs, so it draws the route without tiles.

An offline pack holds the tiles of a corridor along one saved route, at zoom 8 to 15. `OfflineTileStore` in `swift/LeveretDevice` keeps the packs in `Application Support/OfflineTiles/`, and the device backup excludes this folder:

| Path | Content |
| --- | --- |
| `accounts/<owner>/` | The packs of one account |
| `accounts/<owner>/<regionId>/manifest.json` | The `OfflinePackManifest` of a finished pack |
| `accounts/<owner>/<regionId>/<z>/<x>/<y>.mvt` | One tile. An empty file is a tile without data. |
| `accounts/<owner>/<regionId>.partial/` | The tiles of a running, a waiting or a failed download |
| `accounts/<owner>/<regionId>.partial/.tileset` | The tileset of the tiles in the `.partial` folder |
| `_shared/fonts/<fontstack>/<range>.pbf` | The glyph files of the labels, for all packs |

A pack draws with zero network: the style, the tiles and the glyphs are local `file://` URLs.

A pack holds the name and the area of a route, so the packs belong to one account:

- Each session start resets the store and starts a new generation. The store refuses each write of an earlier generation.
- `<owner>` is a hash of the account. A session after a manual sign-in has no account until the server names it. Until then the phone shows no pack and starts no download, and the packs stay on disk.
- The demo and a sign-out remove all packs. A session of another known account removes the packs of the earlier account. A new session of the same account keeps them.
- When the file system refuses a removal, the packs stay in the folder of their account. No other account sees them, and the next start tries again.
- An earlier build stored packs directly in the root. Each session start removes them, and the runner downloads the maps again.
- A download of a new tileset removes a `.partial` folder of another tileset. A retry of the same tileset skips the tiles on disk.
- The store writes `manifest.json` in the `.partial` folder first. Then it puts the folder in the place of the pack in one step, so a failed save keeps the earlier pack.
- A deleted route loses its pack. After each good refresh, the phone removes the pack of each route that is not on the server.

With "Download on Wi-Fi only" on, the downloader uses a session that refuses an expensive or a constrained network. When the path turns expensive, or the runner turns the rule on during a download, the download stops, keeps its tiles, and waits for Wi-Fi.

## Plan

The server holds the plan. The phone keeps the last answer in its cache, and it changes a scheduled run only with `PUT /scheduled-runs`.

- The Plan tab shows the cached week without a connection. The edit controls are then disabled.
- Each write names the revision that the phone knows. When another device changed the run, the server refuses the write. The phone then reads the week again and shows `Changed on another device`.
- A sheet also keeps the run that it opened with. A chosen day, route or workout does not replace a newer one that the runner did not see.
- `PlanWriteQueue` in `swift/LeveretCore` keeps each write that failed. Retry sends all of them again, and each write then completes its original action. A dismissal, or a newer edit of the same run, removes a failed write.
- A write and a read can overlap. The phone keeps the highest revision of each run, and it reads the week again when the two answers do not agree.
- `PlanEditsMigration` in `swift/LeveretCore` sends the plan edits of an earlier app version to the server one time. The edits stay on the phone when the server refuses one of them.

### Goal race

The Plan tab shows the goal race and opens `GoalSheet`. The prediction card and the build sheet open the same sheet when no goal race exists.

- `GoalEntry` in `swift/LeveretCore` holds the rules of the form. It has the same distances and time formats as the web app.
- `GoalEdit` keeps the plan that the sheet opened with. `PUT /plan` sends the revision of that plan, or 0 without a plan, also after a refresh behind the sheet.
- After a conflict, the sheet keeps the typed values and shows them next to the newer goal. A second save starts from the newer plan. A newer plan with the same goal is no conflict.
- The phone refuses a race date in the past before it sends a request.

### Build a plan

`Build plan` asks the server for the plan to the goal race with `POST /plan/generate`. `PlanBuild.Phase` holds the step of the build.

1. The phone sends each waiting edit. When the server does not take one, the phone asks for no plan.
2. The phone asks for a dry run and shows each week before and after. The server stores nothing.
3. `Apply` sends the token of that dry run. During the write, the phone starts no other edit of the plan.
4. After the write, the phone reads the week and the prepared runs again. The watch then gets the new runs.

A conflict in step 1 or 3 stops the build and shows `Changed on another device`. `Retry` asks for a new dry run. The phone accepts a plan only when its revision is higher than the stored one.

An edit of a run from the plan locks the run, so a new plan leaves it as it is. `Unlock` gives the run back to the plan.

### Workout for today

When today has no run, the Today tab shows the workouts of `POST /workouts/today`. Without a connection, it shows a rest day.

- An answer belongs to one day, one plan and one set of settings. The phone hides it when one of them changes.
- `Add` makes the identifier of the run from the day and the Today screen, not from the workout. Two picks then never add two runs.
- After a lost answer, the phone reads the schedule before the next `Add`. The second workout replaces the first one.
- A failed `Add` ends with its day. The phone then drops the write. A run that the runner planned on a date keeps its write.

## Unreadable items

A list of the server names each item that the server could not read in `unreadableIds`. The item is not deleted.

- `ListAnswer` in `swift/LeveretCore` keeps the item that the phone has. An absent item without a name is deleted.
- The offline map of an unreadable route stays, also when the phone does not have the route.
- The phone takes the names of the unreadable runs and routes for the watch from the lists. `UnreadablePlanItems` takes these runs and routes from the earlier document, so the watch keeps them. The phone does not use the names in `GET /prepared-runs`.
- `ApiAnswerTests` reads the stored answers of each endpoint that the phone uses. An unknown key in an answer is no failure.
- `ScheduledWindow` keeps an unreadable run of another week until the server answers for its day without its name.
- A good read or write of one item removes its name.
- `incompleteIds` names a run with a best power or a step that the server could not read. The phone keeps the best powers and the steps that it knows for the same recorded range, and shows `Incomplete`.

## Edits of a run and the settings, and new items

- An edit of a run sends the `changeSeq` of the run that the sheet opened with. After a conflict, the phone reads the run again.
- When no other device changed an edited field, the phone sends the edit again. Otherwise the sheet keeps the typed values and shows them next to the newer values.
- The phone makes the identifier of a new route or shoe. A second attempt after a lost answer sends the same identifier, so the server stores one item. A route or shoe that is deleted gets a new identifier when the runner makes it again.
- After a lost answer to an edit of a run, the phone reads the run before the next save. A value that the runner took back then does not stay on the server.
- A save of the settings sends only the changed fields. After a lost answer, it also sends the fields that the server can have.

## Prediction

The phone does not calculate a prediction. It reads `GET /prediction` after the runs and keeps the answer in the cache of the account. The Fitness tab, the run review and the Fitness widget use this one document.

The cache stores the document with its `PredictionFacts`: the goal race, the manual critical power, and the runs. The phone shows the document only when these facts are equal to the present facts. This rule also applies after a start without a connection.

## Exports

`ExportFiles` writes the GPX, CSV and account files in `tmp/exports/`, in one folder with a random name for each account session.

A sign-out, a change of account and a new start end the folder. No screen offers a file from an ended folder. The phone removes the folder 1 hour after its end, or at the next start after that hour. The end mark in the folder holds the time since the start of the device, so a change of the clock does not remove a folder early. A restart of the device ends each transfer, and the next start of the app removes the folder. The app cannot see the end of an AirDrop transfer, so a removal at the sign-out could break one.

## Watch link

`PhoneWatchLink` sends the prepared runs in the application context, which has a limit of 60 000 bytes. The context has no route points. Each route goes to the watch as a file with `transferFile`. The phone sends one file for each route line, and only for the runs in the context.

`WatchPlanDocuments` in `swift/LeveretCore` keeps the read time of each document for the watch. The phone sends only the documents of the newest read.

The phone shows `On Watch` and `Route on Watch` only after the watch reports that revision of the run and that route file. An account switch and a sign-out clear these reports. They also remove the shared snapshot, so the widgets show no data of the earlier account.

After a sign-out, the phone sends a context with an empty `accountId`. The watch then removes the prepared runs and the routes of the account.

## Simulators

One simulator runs on the Mac at a time. This rule applies to the phone and the watch, and to each session and worktree on the Mac. A booted simulator uses some gigabytes of memory, and two or three of them next to a build fill the memory and the swap.

Boot a simulator only through the guard, from the root of the repository:

```sh
node scripts/sim-run.mjs --device leveret-playtest-watch -- \
  xcrun simctl io {udid} screenshot /tmp/watch.png
```

The guard does these steps:

1. It takes the lock `~/Library/Caches/leveret/sim.lock`, a kernel file lock of `lockf`. A second run stops with exit code 75 while a run holds the lock.
2. It refuses to boot when another simulator is booted, when macOS reports memory pressure, when less than 15% of the memory is free, or when the load is above 1.5 for each core. It also refuses when it cannot read one of these values.
3. It boots the simulator one time and waits until the boot is complete. A failed boot ends the run.
4. It runs the command. The command gets `LEVERET_SIM_UDID` and `LEVERET_SIM_NAME`, and the guard replaces `{udid}` and `{name}` in the arguments.
5. It shuts the simulator down, also after a failed command, `Ctrl-C`, `SIGTERM` or `SIGHUP`. It reads the list of simulators to confirm the shutdown. Then it frees the lock.

A signal during the boot stops the boot, and the command does not start.

The guard ends with a failure when a shutdown, a delete or the list of simulators fails, also after a good command. `sim.lock.json` in the same directory then stays. This holder file names the simulator and the command of the run, and the next run completes the cleanup before it boots.

After `SIGKILL` of the guard:

- The command of the killed run keeps the lock until it ends. `node scripts/sim-run.mjs stop` ends that command.
- The next run shuts down the simulator that the holder file names.
- The guard refuses a lock directory that another user can write, and a holder file that is a link or that another user can write. The holder file names a process group to end and a simulator to delete.
- The next run deletes a simulator only when its name in the list of simulators is the temporary name of the killed run (`leveret-sim-tmp-<pid>-<random>`).

Rules:

- Do not call `xcrun simctl boot`, and do not run an `xcodebuild` test action outside the guard. The Bash hook of Claude Code blocks the two. Other hosts have no hook, so follow the rule by hand.
- Do not start a simulator in a loop. Exit code 75 means that the Mac is busy: wait, then run the guard again.
- Check watch sizes one after the other. Give each size its own `--device`:

  ```sh
  node scripts/sim-run.mjs --device leveret-pages-40 --device leveret-pages-49 -- \
    sh -c 'xcrun simctl io "$LEVERET_SIM_UDID" screenshot "/tmp/$LEVERET_SIM_NAME.png"'
  ```

  The guard shuts down the first size before it boots the next one. A failed command stops the sequence.
- Use `--temp '<device type>'` for a simulator that the run does not need afterwards. The guard creates it and deletes it after the run.
- For a tool that drives the simulator in more than one step, hold the simulator in the background. Point the tool at the same simulator, then stop the run:

  ```sh
  node scripts/sim-run.mjs --device leveret-playtest-phone --hold 900 &
  node scripts/sim-run.mjs stop
  ```

  `--hold` shuts the simulator down after the given seconds when no `stop` comes.
- `node scripts/sim-run.mjs status` shows the holder of the lock and each booted simulator. Without a holder of the lock, `stop` shuts down all simulators. `stop` fails when it cannot signal the holder.
- A command that leaves a process in the background keeps the lock until that process ends.
- Build the app before the run, with a `generic/platform=... Simulator` destination. A build needs no booted simulator.

The limits come from the environment: `LEVERET_SIM_MAX_LOAD_PER_CORE`, `LEVERET_SIM_MIN_FREE_PERCENT` and `LEVERET_SIM_BOOT_TIMEOUT_S`. `--timeout <seconds>` sets the limit of the command, with a default of 1800.

### Memory of one simulator

macOS 27.2 with a version 27 simulator runtime does not share the dyld cache between the processes of a simulator. Each process then holds its own copy, and the simulator uses about 4 times the usual memory. A stock Apple Watch SE 3 simulator with watchOS 27.3 measured 5.3 GB on macOS 27.2. macOS 27.3 corrects this, so update macOS first. `simslim measure <udid>` prints a warning when a booted simulator has the problem.

### Fewer simulator daemons (optional)

[simslim](https://github.com/MobAI-App/simslim) turns off the background daemons of one simulator that an app under test does not use. It writes only `disabled.plist` of that simulator in `/private/var/tmp/com.apple.CoreSimulator.SimDevice.<udid>/`. It needs no `sudo`, and it does not change Xcode or a runtime. `simslim off <udid>` puts the simulator back.

The gain on one Apple Watch SE 3 simulator with watchOS 27.3, 45 seconds after the boot, one run each on macOS 27.2:

| Simulator | Processes | Memory |
| --- | --- | --- |
| Stock | 176 | 5.3 GB |
| With the Leveret profile | 113 | 3.6 GB |

`apps/ios/simslim.json` is the profile for Leveret. It keeps the daemons of HealthKit, the watch link, widgets and Live Activities, App Intents, associated domains, and the Apple Account and Keychain services that passkeys use. `simslim` never turns off `locationd` or the test daemons.

1. Install it one time: `brew install mobai-app/tap/simslim`. The profile is checked with version 0.19.0.
2. Add `--slim` to a run of the guard. The guard applies the profile before the boot:

   ```sh
   node scripts/sim-run.mjs --device leveret-playtest-watch --slim -- <command>
   ```

3. To put a simulator back, run `simslim off <udid>`.

Do not start `simslim watch` or its Homebrew service. It changes each simulator on the Mac, also the simulators of other projects.

## Build

Run these commands from the root of the repository. They need no signing team.

```sh
xcodebuild -project apps/ios/Leveret.xcodeproj -scheme Leveret \
  -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
xcodebuild -project apps/ios/Leveret.xcodeproj -scheme LeveretWatch \
  -destination 'generic/platform=watchOS Simulator' build CODE_SIGNING_ALLOWED=NO
xcodebuild -project apps/ios/Leveret.xcodeproj -scheme LeveretWidgets \
  -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
```

A device build needs a paid team. Automatic signing then adds the App Group, Associated Domains and HealthKit to the App IDs.

## Test

`LeveretTests` runs `LeveretPhoneModel` against a fake server in memory. Each test gives the store its own transport, Keychain, folders, user defaults, clock and network state. During the tests, the app itself starts no session and no link. The command is in `docs/development/quality-gates.md`. It runs through the guard of the "Simulators" section.

The other logic lives in the Swift packages. Run their tests with Swift Testing:

```sh
(cd swift/LeveretCore && swift test)
(cd swift/LeveretDevice && swift test)
(cd swift/LeveretAPI && swift test)
```

## Pod spike

The watch application shows the pod spike of ADR 0005 (`docs/architecture/decisions/0005-watch-recorder-and-sensors.md`). It starts a running workout session, reads the pod over the Cycling Power Service and the Running Speed and Cadence Service, and writes one CSV row per second.

The screen shows the pod state, the pod power, the elapsed time and the longest power gap. A gap is the time between two power readings of the pod.

### Install on the watch

1. Open `apps/ios/Leveret.xcodeproj` in Xcode.
2. Select the `LeveretWatch` target. On the "Signing & Capabilities" tab, set your team.
3. Do the same for the `Leveret` and `LeveretWidgets` targets. Xcode makes the provisioning profiles with the capabilities of each target.
4. Select the `LeveretWatch` scheme and your Apple Watch as the destination. Build and run.
5. On the watch, allow Bluetooth when the application asks. Allow Health access when you tap Start for the first time.

### Run the spike

1. Close the Stryd application on the watch. The watch allows a small number of Bluetooth connections, and the Stryd application can hold the pod.
2. Put the pod on the shoe and wake it.
3. Open Leveret on the watch. Wait until the top line shows the pod name. The name shows only after the pod confirms that it sends power.
4. Leave the phone at home.
5. Tap Start and run for 60 minutes. Let the display go dark as usual.
6. Tap End. The top line shows the name of the CSV file.

When a write to the log file fails, the top line shows "Log failed" with the cause. After End, it shows "Log incomplete" instead of the file name. Do not use that file for the spike.

When the workout session fails or stops, the application stops the recording, closes the log file and shows the cause on the top line.

The application discards the workout at the end, so Apple Health gets no copy of the test run. Record the run with a second device as well.

The first start connects to the first pod that advertises the Cycling Power Service, and remembers it. Start the spike away from other power sensors.

### Get the log

1. Connect the phone to the Mac. Open Xcode, then Window, then "Devices and Simulators".
2. Select the watch, then `LeveretWatch` under "Installed Apps".
3. Click the gear button, then "Download Container".
4. Open the container package. The files are in `AppData/Documents/spike-<date>-<time>.csv`.

### Read the log

Each row has these columns:

| Column | Meaning |
|---|---|
| `elapsed_s` | Seconds from the start |
| `pod_power_w` | Last power of the pod, in watts |
| `pod_cadence_spm` | Last cadence of the pod, as the pod sends it |
| `pod_speed_mps` | Last speed of the pod, in meters per second |
| `heart_rate_bpm` | Last heart rate of the watch |
| `watch_power_w` | Last running power of the watch, in watts |
| `power_age_s` | Seconds since the last power reading of the pod |
| `pod_state` | `connected`, `reconnecting`, `searching`, `connecting`, `bluetoothOff` or `unauthorized` |
| `battery_pct` | Battery level of the watch |

A line that starts with `gap` has the start and the length in seconds of a power gap over 3 seconds. A line that starts with `error` has the time and a message of the workout session. At End, the application closes the gap after the last power reading. A run without power readings has one `gap` line for the full run.

The spike passes when the file has no `gap` line. The first and last `battery_pct` values give the battery use. Compare `pod_power_w` and `watch_power_w` for spike 3 of ADR 0005.

# Leveret for iPhone and Apple Watch

This folder holds the Xcode project with three targets:

- `Leveret`: the iPhone app, bundle identifier `run.leveret.app`.
- `LeveretWatch`: an independent watch app, bundle identifier `run.leveret.app.watch`. The iPhone app embeds it, but the watch app can also install alone.
- `LeveretWidgets`: the WidgetKit extension of the iPhone app, bundle identifier `run.leveret.app.widgets`. The iPhone app embeds it. It holds the Home Screen widgets and the Live Activity.

The targets use the local packages in `swift/LeveretCore`, `swift/LeveretDevice` and `swift/LeveretAPI`.

## Folders

| Folder | Targets |
| --- | --- |
| `Leveret/` | `Leveret` |
| `LeveretWatch/` | `LeveretWatch` |
| `LeveretWidgets/` | `LeveretWidgets` |
| `PhoneShared/` | `Leveret` and `LeveretWidgets` |
| `Shared/` | All three targets |
| `Config/` | The `Info.plist` and entitlements files of each target |

Each source folder is a synchronized folder. Xcode compiles each Swift file in the folder, so a new source file needs no project change. Do not put a plist in a source folder: Xcode then also copies it into the bundle as a resource.

The phone and the widget extension share the App Group `group.run.leveret.shared`. The phone writes `shared-snapshot.json` there, and the widgets read it. The phone also has the associated domain `webcredentials:leveret.run` and HealthKit.

A build with `CODE_SIGNING_ALLOWED=NO` has no entitlements. The App Group container, passkeys and HealthKit are then not available, and the app uses its fallbacks.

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

The logic lives in the Swift packages. Run their tests with Swift Testing:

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

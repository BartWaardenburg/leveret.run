# Leveret for iPhone and Apple Watch

This folder holds the Xcode project with two app targets:

- `Leveret`: the iPhone app, bundle identifier `run.leveret.app`.
- `LeveretWatch`: an independent watch app, bundle identifier `run.leveret.app.watch`. The iPhone app embeds it, but the watch app can also install alone.

Both targets use the local packages in `swift/LeveretCore` and `swift/LeveretDevice`.

## Project file

XcodeGen generates `Leveret.xcodeproj` from `project.yml`. Do not edit the project file in Xcode. Change `project.yml`, then run:

```sh
./scripts/generate-project.sh
```

Commit `project.yml` and the generated project together.

## Build

Run these commands from the root of the repository. They need no signing team.

```sh
xcodebuild -project apps/ios/Leveret.xcodeproj -scheme Leveret \
  -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO
xcodebuild -project apps/ios/Leveret.xcodeproj -scheme LeveretWatch \
  -destination 'generic/platform=watchOS Simulator' build CODE_SIGNING_ALLOWED=NO
```

## Test

The logic lives in the Swift packages. Run their tests with Swift Testing:

```sh
(cd swift/LeveretCore && swift test)
(cd swift/LeveretDevice && swift test)
```

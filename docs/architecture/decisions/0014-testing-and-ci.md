# 0014: Tests and CI for the native applications, next to the web gates

Status: proposed, 2026-12-15.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts. "Guess" has no source.

## Context

isagentready has these gates (verified): `pnpm check` (format, lint, `tsrs`), `pnpm test`, `pnpm fallow`, the API contract check, and a stack lane in local workerd. None of them checks Swift.

Prices (verified):

- A macOS runner of GitHub Actions costs 0.062 USD per minute. A Linux runner costs 0.006 USD per minute (<https://docs.github.com/en/billing/reference/actions-runner-pricing>).
- Xcode Cloud includes 25 compute hours per month.

Simulator limits: sources disagree on whether the watch simulator gives heart rate (inferred). It has no pod and no real GPS.

## Choice

### The TypeScript side

Take the gates of isagentready unchanged. Add:

- A fake watch client in the stack lane: it gets a prepared run, sends a recording, and repeats the upload (see 0006).
- The test vectors of the step state machine (see 0002).

### The Swift side: put the logic where a cheap test can reach it

| Layer                                                               | Content                                                                                                       | Test                                                                                                                    | Where it runs               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `LeveretCore` (Swift package, no Apple framework except Foundation) | Step state machine, recording writer, polyline code, upload queue logic                                       | Swift Testing, with the shared vectors                                                                                  | Linux runner (`swift test`) |
| `LeveretAPI` (generated)                                            | Client and types                                                                                              | Build only; a check that the code matches `openapi.json`                                                                | Linux runner                |
| `LeveretDevice` (Swift package)                                     | Protocols for the workout session, the power source, location and haptics, with real and fake implementations | Swift Testing against the fakes                                                                                         | macOS                       |
| The applications                                                    | SwiftUI views and wiring                                                                                      | Snapshot tests of the views; a short XCUITest: start a run with the fake sources, pass three steps, end, see the upload | macOS, simulator            |

The replay harness: a fake power source and a fake location source play a recorded run faster than real time into the watch application. The test checks the step events, the haptic calls and the recording file. This is the native form of the stack lane.

### Lint and format for Swift

`swift-format` and SwiftLint as a gate, with rules that match the TypeScript conventions where they have a meaning: no force unwrap, no force cast, no force `try`.

### CI

- Linux jobs on each pull request: the existing gates, plus `swift test` for `LeveretCore` and the generator check.
- A macOS job only when a file under `apps/ios` or a Swift package changes. Xcode Cloud runs it, inside the included hours.
- A build to TestFlight from `main` when the native code changed.
- The CI gate job needs each required job, as in isagentready.

### What no simulator proves

A field protocol for each release of the watch application, run by the owner:

1. One easy run and one interval run with the pod, with the phone at home.
2. After each: compare the step times with the plan, check the gaps in power, the battery use, and the time to the receipt.
3. Record the result in the release notes.

The first field runs also record with a second device, so a failure of Leveret loses no run.

## Why

- Most of the watch risk is logic (steps, recording, upload). A package without Apple frameworks makes that logic testable on a cheap runner.
- The device layer behind protocols makes the rest testable without a pod.
- The macOS minutes cost 10 times the Linux minutes, so the macOS job runs only when native code changes.

## Risks

- Swift on Linux has a smaller Foundation. `LeveretCore` must stay inside it. The Linux job proves this on each change.
- Xcode Cloud needs the repository connection and an Apple account setup, which is an action of the owner.

## Reversal

Easy.

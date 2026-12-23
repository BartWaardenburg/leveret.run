# 0005: The watch as recorder, and the power source

Status: proposed, 2026-12-15. The owner confirmed on 2026-12-15 that Leveret is the recorder from the first field run.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts or comes from a secondary source. "Guess" has no source.

## Context

During the run, the watch shows the numbers, the route and the workout, and it records the run. It has no connection. The owner runs with a Stryd pod.

WorkOutDoors is the reference for what is possible: it reads the Stryd pod, shows a vector map and a route, runs interval schedules, and uploads from the watch (verified from its own pages, <http://www.workoutdoors.net/Sensors.html>). Leveret does not copy its range of settings. Leveret has one screen design and one workout model.

## Facts

| Fact                                                                                                                                                                                     | Source                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| An application with an `HKWorkoutSession` runs in the background for the full session and gets sensor data.                                                                              | Verified, <https://developer.apple.com/documentation/healthkit/running-workout-sessions>                |
| Only one workout session runs at a time. A second application ends the first.                                                                                                            | Verified                                                                                                |
| With the display dimmed, the system draws the interface about one time per second.                                                                                                       | Verified, <https://developer.apple.com/documentation/watchos-apps/updating-watchos-apps-with-timelines> |
| CoreBluetooth exists on watchOS. Third-party applications read the Stryd pod on the watch.                                                                                               | Verified for the API; verified for WorkOutDoors from its page                                           |
| watchOS allows two Bluetooth connections in total for third-party applications.                                                                                                          | Inferred: WorkOutDoors states it; no Apple source was found                                             |
| The Stryd watch application can hold the connection to the pod.                                                                                                                          | Inferred: WorkOutDoors states it                                                                        |
| The pod sends power in the Cycling Power Service (0x1818), and speed and cadence in the Running Speed and Cadence Service (0x1814). The other Stryd metrics use private characteristics. | Inferred from open-source code                                                                          |
| Stryd publishes no SDK.                                                                                                                                                                  | Not found                                                                                               |
| The watch measures its own running power, stride length, ground contact time and vertical oscillation on Series 6 and later.                                                             | Verified                                                                                                |
| A haptic stops heart-rate collection until the haptic ends. Two haptics need 100 ms between them.                                                                                        | Verified, <https://developer.apple.com/documentation/watchkit/wkinterfacedevice/play(_:)>               |
| Haptics and short audio work in the background only during a workout session.                                                                                                            | Verified                                                                                                |

## Choice

### Session

- The watch application owns an `HKWorkoutSession` with an `HKLiveWorkoutBuilder` and an `HKWorkoutRouteBuilder`.
- At the end it saves an `HKWorkout` with the route, and one `HKWorkoutActivity` per workout step. Apple Health and Strava then get the run.
- The application also writes its own recording (see 0006). The own recording is the source for Leveret, because Health can condense samples.

### Power source

One interface `PowerSource` with two implementations:

1. `PodPowerSource`: CoreBluetooth, the two standard services of the pod.
2. `WatchPowerSource`: the running power of the watch from the live builder.

Rules:

- The runner picks the source in the settings. The watch uses the pod when it is connected at the start, and the watch source when it is not.
- When the pod drops during a run, the watch shows the state and records a gap. It does not change to the watch source inside one run, because the two measures differ.
- Each recording names its power source. The models do not mix the scales of two known sources (see 0010).
- One power source is active, and critical power is on its scale (see 0010).
- The prepared runs name the power source of their targets (`cpSource`, see 0006). When a run records the other source, it starts without its power targets, and the watch shows a line about it before the start. Without `cpSource`, the targets stay.

### What the first version does not record

Form power, leg spring stiffness and air power come from private characteristics of the pod. The first version does not read them. The runner can add them with a FIT file from Stryd (see 0008). A later spike can read the characteristics with a Bluetooth log.

### During the run

- One state machine for the steps (see 0002). It runs on the samples of the session.
- A step change gives one short haptic of the type `start` or `stop`, and the step name on the screen. No haptic chain, because a haptic stops the heart-rate sensor.
- Target alerts use a hysteresis: the value must be outside the range for some seconds before an alert, and an alert repeats at most one time per fixed period. The numbers come from field tests.
- The off-route alert is one short haptic when the runner leaves the route, at most one time per 60 seconds. The 60 seconds start when the watch plays the haptic. When a step haptic plays in the same second, the alert waits one second.
- The recorder and the journal take each sample first. The place on the route comes after them, and the recorder never reads it. A missing or broken route file only removes the route page.
- The main actor takes the samples. An actor of its own reads, checks and writes the prepared runs and the route files (`WatchPlanLibrary`), so a file from the phone cannot delay a sample.
- Spoken cues through `AVSpeechSynthesizer` are a later option.
- The screen draws one time per second. This fits the dimmed display.

### Safety of the recording

- The watch appends the samples to a file every few seconds. A crash loses at most that period.
- At a start after a crash, the application calls `recoverActiveWorkoutSession` and continues the file.
- The first line of that file names the route of the run. A resume loads the route again and gives the stored positions to it, so the place on the route is right.
- Each position in that file has its accuracy. A position without an accuracy, from an older build, never counts as off the route. The stored positions give no haptic.
- A bad optional field in the first line, such as the route or the time zone, gives a run without that field. It never hides the run.
- A change of the account on the phone never stops a run in progress. For an interrupted run, the account of the phone decides:

| Account of the phone     | The interrupted run                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| The account of the watch | The watch offers it with its name and its route.                                               |
| No account               | The watch offers it without the name of the workout and without the route.                     |
| Another account          | The watch does not show it. It goes to the upload queue of its owner as a finished recording.  |

## Why

- Only our own session can give the pod power, our screen and the route together.
- Two power sources behind one interface keep the product usable for a runner without a pod.
- The standard Bluetooth services are public standards, so the pod connection needs no private knowledge.

## Risks

- The pod connection in the background, with the display off, for two hours: not proved for our code. This is the first spike.
- The owner stops recording with the Stryd watch application. Stryd then gets the run only if the pod stores it and sends it to the Stryd phone application later (guess: the pod has an offline store; test it). Without that, the critical power value of Stryd gets no new runs.
- Apple Watch SE has no always-on display (verified).

## Reversal

Easy for the power sources. Hard for the recording format (see 0006).

## Spikes

1. A watch application with a workout session and a pod connection. Run 60 minutes with the display off and the phone at home. Pass: no gap in power longer than 3 seconds, and the battery use is known.
2. In the same run, start with the Stryd watch application closed, then check the Stryd phone application: did the pod send the run?
3. Record the pod power and the watch power in one run. Report the difference per step. This number says how far the two sources are apart.
4. Fire one haptic per minute for 30 minutes. Count the heart-rate samples and compare with a run without haptics.

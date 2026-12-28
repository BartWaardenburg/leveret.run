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
- A press of the lap button ends the active step, also before its time or its distance is over. The recording keeps the plan of the step next to its real end, so a review shows that it ended early.
- When a step reaches its own end on the sample of the press, the press does not end the next step too. A press in the 2 seconds after such an end also does nothing: the runner pressed for the step that just ended.
- A second press inside 1 second does not count.
- In a run without steps, a press ends a lap. The recording holds the laps as step events without a target and with `isLap`. Their kind is `work`, so a server or a phone that does not know `isLap` still reads them. A review shows laps as laps, and it leaves them out of the reps and out of the comparison of a plan. Without a press the recording has no step events.
- A sample with a press has the field `endsAnyStep`. A stored press without that field comes from an older build, and it ends only a button step.
- The main number is the value of the target of the step: power, heart rate or pace. The target, the bar and the word `Under`, `In` or `Over` follow that value. `Over` is always more effort, so a faster pace than the target is `Over`. A step without a target shows power.
- Without a fresh value the state is unknown and no word shows. A pod value counts for 3 seconds. A value of the watch counts for 15 seconds, because the watch sends one each few seconds.
- The recording uses the same limits, so a sensor that stops gives a gap and not its last number again and again. The averages and the load leave out the seconds of that gap. The auto-pause keeps its state without a speed.
- The half marathon mode projects the finish from 500 m. Before that point the pace of the start is too irregular. When the finish time equals the goal, the screen shows `On goal`.
- The gap in that mode is the finish time minus the goal, in the seconds that the screen shows. The word `Ahead` or `Behind` and the colour follow the same gap.
- The lap pace is the pace of the active step. In an open run and in a long step, it is the pace of the open kilometer or mile. The rule is `lapPaceSecPerKm` in `LeveretCore`.
- The share in target counts the work steps, and a run of one step counts as a work step. It compares whole watts, as the runner sees them. The watch and the reviews run the same cases from `run-in-target.json`.
- A step change gives one short haptic of the type `start`, and the step signal fills the screen for 3 seconds (`DESIGN.md`). A press of the lap button in that time only closes the signal. A pause gives the type `stop`. No haptic chain, because a haptic stops the heart-rate sensor.
- The Action button and the double tap of the hand do the same as the lap button. In the half marathon mode they set the marker. The system sends a press of the Action button during a workout session only to the next action of the application, so each run donates one. The prepared session of the pre-run screen counts as such a session.
- `Finish` needs a hold of 1 second, and `Discard` needs a hold of 2 seconds. A tap by accident never ends or deletes a run. The start of a hold gives one short haptic of the type `click`. The end of a hold gives the type `success`, or `failure` when the watch cannot queue the recording.
- The start and the checks of the power sensor, the GPS and the heart rate stay at the bottom of the pre-run screen, so they are in view at each case size. A paired pod that is not connected keeps the screen on `Searching`, also with the preference `Auto`. The start then records watch power.
- A target alert is one short haptic for a value that stays outside the target of the step. Over the target it has the type `directionUp`, and under the target the type `directionDown`. The rule is `TargetAlerts` in `LeveretCore`:
  - The value is outside the target, on one side, for 10 seconds without a break. A second without a fresh value is a break, and a pause is a break.
  - The first 15 seconds of a step do not count, so the first alert of a step comes after 25 seconds at the earliest.
  - The watch plays at most one alert per 60 seconds.
  - A step signal and the off-route alert win. The target alert then waits for the next second.
  - A step without a target, and a run without its power targets, give no alert.
  - The switch `Target alerts` in the run settings of the watch turns the alerts off. They are on by default.
  - These numbers are a choice at a desk. A field test must confirm them, together with the lost heart rate samples of spike 4.
- The off-route alert is one short haptic when the runner leaves the route, at most one time per 60 seconds. The 60 seconds start when the watch plays the haptic. When a step haptic plays in the same second, the alert waits one second.
- The recorder and the journal take each sample first. The place on the route comes after them, and the recorder never reads it. A missing or broken route file only removes the route page.
- The main actor takes the samples. An actor of its own reads, checks and writes the prepared runs and the route files (`WatchPlanLibrary`), so a file from the phone cannot delay a sample.
- Spoken cues through `AVSpeechSynthesizer` are a later option.
- The screen draws one time per second. This fits the dimmed display.

### Safety of the recording

- The watch appends the samples to a file every few seconds. A crash loses at most that period.
- The pre-run screen checks the free space for that file. When the storage is full, the watch shows it before and during the run, and the run stays in memory. The watch tries again every 10 samples, and then writes the missing samples too.
- When the storage has no space for the finished recording, the watch keeps it in memory and tries again every 15 seconds.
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

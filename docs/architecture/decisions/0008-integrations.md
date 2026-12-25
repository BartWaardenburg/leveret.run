# 0008: Integrations with Stryd, Strava and Apple Health

Status: proposed, 2026-12-15. The owner confirmed on 2026-12-15: no Strava API, and Leveret is the recorder.

Labels: "verified" is a fact from a source that this work read. "Inferred" follows from verified facts or comes from a secondary source. "Guess" has no source.

## Context

The owner records runs with the Stryd watch app. Strava holds the older runs. The owner uses Apple Health. The design work reads the Stryd web API through a browser session as a temporary measure.

What each party allows:

| Party        | Official                                                                                                                                                                                                                                         | Not official                                                                                 | Source                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stryd        | FIT download per run. Bulk export of a date range as FIT or CSV, by e-mail link. Push of runs to Strava and TrainingPeaks. The watch app writes power, ground time, vertical oscillation and stride length to Apple Health since version 8.1.90. | Private endpoints of the Stryd web application. Stryd does not document them. | Verified: <https://help.stryd.com/en/articles/6879381-how-to-export-your-activity-data-from-stryd-powercenter>, <https://blog.stryd.com/2025/08/29/new-stryd-apple-watch-update-stryd-metrics-are-now-available-in-healthkit/>. Inferred: no developer portal was found. |
| Strava       | OAuth API with streams and webhooks. A new application serves one athlete.                                                                                                                                                                       | none                                                                                         | Verified: <https://developers.strava.com/docs/rate-limits/>                                                                                                                                                                                                              |
| Apple Health | HealthKit on the device. No server API.                                                                                                                                                                                                          | none                                                                                         | Verified: <https://developer.apple.com/documentation/healthkit>                                                                                                                                                                                                          |

Facts that limit the design:

- Stryd has no public API, no OAuth and no webhooks (inferred: the developer of intervals.icu found none, and searches found no portal).
- The Stryd terms of service were not found. The risk of automated access with the account password is unknown.
- Only the Stryd FIT file holds form power, leg spring stiffness, air power, temperature and humidity (inferred from field lists of other tools). Apple Health does not get these (verified from the Stryd article).
- Critical power of Stryd has no official read path (inferred).
- No tool can send a workout into the Stryd watch app, except TrainingPeaks and Final Surge. The TrainingPeaks API is for partners only, and Final Surge has no API (inferred).
- The Strava API Policy of 2026-06-01 allows a cache of 7 days at most. It forbids the combination of Strava data with other data, analytics on the data, and each use in an AI application (verified, <https://www.strava.com/legal/api_policy>).
- HealthKit can condense running power samples (verified, <https://developer.apple.com/documentation/healthkit/hkquantitytypeidentifier/runningpower>).

## Options

1. Build on the private endpoints of Stryd as the main source.
2. Build on Strava as the history store.
3. Make Leveret the recorder. Read the Stryd pod over Bluetooth in the watch app of Leveret. Import history from files. Use Apple Health on the phone as the bridge until the watch app records.

## Choice

Option 3.

| Need                                  | Path                                                                                                                                      | Status of the path |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| New runs, final state                 | The Leveret watch app records the run and reads the pod (see 0005).                                                                       | Own code           |
| New runs, until the watch app records | The phone app reads the workout of the Stryd watch app from HealthKit, with background delivery.                                          | Official           |
| Full Stryd metrics of a run           | The owner uploads the FIT file from PowerCenter. Leveret joins it to the run.                                                             | Official, manual   |
| Stryd history                         | One bulk export from PowerCenter. Leveret imports the zip of FIT files.                                                                   | Official, manual   |
| Strava history                        | The account archive of Strava. Leveret imports the files. No API.                                                                         | Official, manual   |
| A run to Strava                       | The watch or the phone writes the workout to HealthKit. Strava reads HealthKit. A direct upload through the Strava API is a later option. | Official           |
| A run to Apple Health                 | The Leveret watch app saves an `HKWorkout` with route and samples.                                                                        | Official           |
| Planned workouts                      | Leveret owns them. Leveret does not send workouts to Stryd.                                                                               | Own code           |
| Critical power                        | Leveret computes its own value (see 0010). The owner can type the Stryd value as a second reference.                                      | Own code           |

Rules:

- One adapter per source writes the same internal run document. No other code knows the source format.
- A run starts between 2000-01-01 and 2099-12-31. The API refuses an import or a watch recording with another start, because the clock of the device was not set. The daily fitness has a row for each day, so one such run gives a very long series. A stored run with such a day stays in the list, and the daily fitness leaves it out.
- Leveret has no Strava API connection in the first version. This avoids the 7-day cache rule and the AI rule.
- The browser reads the Strava archive and sends the runs in batches. A damaged file counts as failed, and the import continues with the other files. An archive with a damaged directory or a damaged `activities.csv` fails as a whole.
- When the API refuses a batch because of its content, the browser sends the files of that batch one by one. A run that such a second request reports as a duplicate counts as imported, because the first request stored it.
- An answer with status 502, 503 or 504, or no answer, says nothing about the files. These files fail with `No answer`, and the browser sends the next batch.
- An ended session, a rate limit, three requests in a row without an answer, or an archive that the browser cannot read any more stops the import. The page then shows the place and the reason, for example `Stopped at 10 of 45: Too many requests`. The files after that place have no result. A second import of the same archive adds only the runs that are not stored.
- A GPX file without its closing tag is incomplete. Leveret refuses it as a run and as a route.
- Leveret does not use the private endpoints of Stryd. No code in the repository or in the deployed system calls them.
- A FIT parser with the MIT license (`fit-file-parser`) reads the files in the Worker. The Garmin SDK has a license that Garmin can end (verified, <https://raw.githubusercontent.com/garmin/fit-javascript-sdk/main/LICENSE.txt>).

## Duplicate runs

One run can arrive from the watch app, from HealthKit and from a FIT file.

- Each source run keeps its source identifier. For the watch app this is its run identifier. For HealthKit it is the UUID with the bundle identifier of the source. For a FIT file it is `file_id.time_created` with the serial number.
- Leveret gives one canonical run to all source runs that start within 60 seconds of each other and overlap in time.
- Priority for the samples: the Leveret watch app, then the Stryd FIT file, then HealthKit. A FIT file adds its extra metrics to a run of a lower or higher priority.
- The owner can split or join runs by hand.

Both orders of arrival give one run:

- A file import of an activity that has a run adds no run.
- A recording of the watch app takes the place of a file import of the same activity. The import goes to the trash ([0006](0006-sync-and-offline.md)). A restore brings it back beside the recording.
- The recording takes the values that the runner gave to the import: the title, the family, the shoe, the effort, the note, the surface and the race mark.
- The recording also takes the scheduled run of the import. A run completes one scheduled run. When a recording takes the place of two imports, the scheduled run of the second import becomes planned again.
- The import keeps its samples, its trim and its Stryd critical power.
- A stretch that the runner made from an import without GPS keeps that import as its source. The stretch loses its attempt until a restore of the import, as after a delete by hand.

Two cases leave both runs, and the runner chooses:

- The recording has less than 90 percent of the distance and of the time of the import. A watch with an empty battery records only a part of the run. For a trimmed import, only the time that the runner kept counts.
- Both runs are recordings of the watch app.

The tolerance of 60 seconds follows the method of intervals.icu (inferred from its forum). Test it on the real history of the owner before it is final.

## Why

- The watch app of Leveret must exist for the product (see 0004). When it records, Stryd is only a sensor, and no Stryd API is necessary.
- Each automatic path that remains is official.
- The file imports are one-time work for history, so a manual step is acceptable.

## What this choice costs

- Until the watch app records, a run has no form power, no leg spring stiffness and no pod temperature, unless the owner uploads the FIT file.
- The owner loses the Stryd watch app as the recorder, and with it the workouts that Stryd sends to that app.
- Strava history has only what the Strava files hold.

## Reversal

Easy. Each source is one adapter. A Stryd API, if Stryd publishes one, is one more adapter.

## Spikes

1. Request the Stryd bulk export for one month. Parse the files with `fit-file-parser` in a local Worker. Check that the developer fields of the pod are present and that the parser keeps their index.
2. Read one Stryd run from HealthKit on the phone. Count the power samples and compare the count with the seconds of the run.
3. Request the Strava account archive. Check that it holds the original files.

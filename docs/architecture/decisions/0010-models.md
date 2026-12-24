# 0010: The models, where they run and how they are tested

Status: proposed, 2026-12-15. The owner confirmed on 2026-12-15 that the critical power of Leveret sets the targets from the first run.

Labels: "verified" is a fact that the research read in the source. "Excerpt" is a fact seen only in a search excerpt of the source. "Inferred" follows from verified facts. "Guess" has no source.

## Context

Leveret needs six models:

- the power curve of a run
- critical power
- load and fitness
- the finish time prediction
- the structure of a run without a plan
- the comparison of runs of the same kind

PRODUCT.md says: show data, do not explain it. So each model must give a number with a known method, and each number must have a test against a published value.

Stryd does not publish its critical power algorithm or the constants of its stress score (verified, <https://help.stryd.com/en/articles/6879537-running-stress-score-rss>). Leveret cannot copy them. Leveret defines its own values and shows the Stryd values next to them where a file supplies them.

## Choice

### Where the models run

| Place                                                             | What runs there                                                                                     |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Ingest workflow (Worker)                                          | The values of one run: power curve, load, step results, structure signature, efficiency, decoupling |
| Fitness update (after each ingest)                                | Critical power, fitness, fatigue, form                                                              |
| Request time                                                      | Reads of stored values. The first read after a change computes the prediction rows that the change made old. |
| User store, on an alarm | The passes of each run over each stretch (see [0006](0006-sync-and-offline.md)) |
| Watch and phone                                                   | No model. The watch runs only the step state machine (see 0002).                                    |

Each model is a pure function in `packages/models`. The package imports no package and does no I/O. A fallow zone enforces this.

Each stored result names the model version. A new version computes the history again: the values of a run from the sample objects in R2, and the prediction from the stored values.

### The models

| Model                             | Method                                                                                                                                                                                                                 | Source                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Power curve of a run              | Best mean power for about 100 durations on a log scale, from a running sum of the 1 Hz power. Pauses are not zeros.                                                                                                    | Inferred; Golden Cheetah uses the same base (verified, `RideFileCache.cpp`)                                                                         |
| Critical power                    | Two-parameter model `P = W'/t + CP`, least squares on the best efforts of 2 to 15 minutes in a window of 90 days. Refuse a fit with fewer than 3 efforts, a standard error above 5% or a `W'` below 1 kJ.                                 | Verified form (Golden Cheetah `PDModel.cpp`); excerpt for the duration rule (Muniz-Pumares 2019) and the error limit (Jones 2019)                   |
| Load of a run                     | A value per second from power divided by critical power, summed. One hour at critical power is 100. The curve is a parameter.                                                                                          | Verified form of the Stryd and the Coggan scores; the Stryd constants are not public                                                                |
| Fitness, fatigue, form            | Exponential averages of the daily load with 42 and 7 days. Form is fitness minus fatigue.                                                                                                                              | Verified (Coggan, <https://www.trainingpeaks.com/learn/articles/the-science-of-the-performance-manager/>)                                           |
| Prediction                        | The race power table gives the power for the distance as a share of the 10 km power. The model takes critical power as the 10 km power. The runner's own speed per watt then gives the speed and the time. Riegel and the Daniels equations give two reference values. | Verified table of Stryd by distance (<https://help.stryd.com/en/articles/6879547-race-power-calculator>, read 2026-12-22); a choice of the model for the 10 km share (see "The prediction"); verified effectiveness definition (Palladino) |
| Structure of a run without a plan | Laps when the file has more than 2. If not: change points (PELT, L2 cost) on smoothed power divided by critical power, then merge short segments, then a zone per segment.                                             | Excerpt (Killick 2012; the `ruptures` library as the reference)                                                                                     |
| Same kind                         | A signature per run: warm-up, then N times (work: duration class and zone; recovery: duration class and zone), then cool-down. Two runs are the same kind when the edit distance of their signatures is below a limit. | Inferred                                                                                                                                            |
| Comparison                        | Power as a percent of the critical power on the date of the run, efficiency (power per heartbeat), decoupling between the two halves, temperature.                                                                     | Verified bands (TrainingPeaks); inferred set                                                                                                        |

Rules:

- A planned run has its structure from the plan. The detection runs only for a run without a plan.
- Critical power, load and prediction use the runs of one power source (see "The power source").
- The names in the interface are neutral: load, fitness, fatigue, form. "TSS", "NP" and "IF" are registered marks of TrainingPeaks (verified, <https://www.trainingpeaks.com/about-us/>).
- The prediction is a range, not one time. From 5 own races on, the range comes from the errors of the model on those races. Before that, it comes from a published error share (see "The prediction").
- "What the target time needs" is the same model in reverse: the critical power that gives the target time at the current power-to-speed relation.
- Temperature changes the prediction by a stated percent per degree outside a best range. The research found 0.3 to 0.4% per degree in a source that Stryd cites (verified citation, not the paper). This correction starts as "off" until a back-test on the owner's runs supports it.

### The power source

A foot pod and a watch do not give the same watts for the same run (see 0005). A fit over both mixes two scales.

`runs.power_source` holds the source of each run:

- A watch recording names `pod` or `watch` in its header.
- A FIT file is `pod` only when a device or a field gives the stored power: a Stryd app made the file, the file names a power meter, or a pod wrote that power into its developer field.
- Each other file is `unknown`. The name of the watch that made the file does not count, because a pod can give the power of that file. A Stryd pod that is only a speed sensor does not count either, because the watch can give the power.
- A Stryd critical power that comes with an import does not change the source. The file can hold the power of the watch.
- The runner can change the source of a run.

One source is active. `user_settings.power_source_mode` holds `pod`, `watch` or `auto`. With `auto`, the runs decide, by this rule:

1. The window is 42 days up to and with a day with a run. Only a run with power and a known source counts.
2. The first source with the most runs in the window, 5 or more, and a critical power becomes active.
3. Another source replaces it on a day when that source has 5 runs or more, at least 2 more than the active source, and a critical power.
4. When no source did this yet, the last day decides: the source with a critical power, then the most runs, then the newest run.

Reasons and limits:

- The rule reads the stored runs only, and not the clock or an earlier result. So each order of the imports gives the same source.
- One run cannot replace the active source. A runner who uses two devices in turn has at most 1 run more of a source in each window, so the source stays.
- A source without a critical power does not replace a source with one.
- A critical power from easy runs only is too low. It counts only when the other source has no better one. It comes from easy runs only when half or more of the runs of the source in the window have an average power of 90 % of it or more. That is the share of a marathon in the race table, and nobody races in half of the runs.
- This check has a limit. Some easy runs with one steady run can pass, and then the critical power is somewhat low.
- After a change of device at an equal number of runs per week, the new source becomes active after about 3 weeks. The runner can choose it in the settings at once.
- The search starts at the newest day and stops at the first day that decides, so a long history costs little.
- A run with a value that does not read does not count, so it can change the active source. `GET /fitness` names that run in `unreadableIds`.

The effect of the active source:

- Critical power, the power curve, the zones, the targets and the prediction use the runs of the active source and the runs with source `unknown`.
- A run is left out only when its source is known and different. So a runner keeps an imported history after the first watch run.
- The race times of each run count for the prediction, because a time has no power scale.

Each run keeps a load, because fitness counts all training. The generation of a plan reads the same loads. `runs.load_basis` names what the load comes from. The first value that exists gives the load:

| `load_basis` | Critical power of the load | Why in this place |
|---|---|---|
| `critical-power` | The fit on the scale of the run. For a run of the other source, only the runs of that source count. | Power and critical power have one scale, so the load is comparable. |
| `stryd` | The Stryd critical power of the run, for a run that is not from a watch | One scale, but another method |
| `other-source` | The fit of the other source, or the Stryd critical power for a watch run | The scales differ, so the load is an estimate. It keeps the hard and the easy parts of the run. An error of 10 % in critical power gives an error of about 20 % in the load. |
| `average-power` | The average power of the run | The load does not show how hard the run was. |
| `duration` | None. One minute gives 1. | The run has no power, or its power gives a load of 0. |

Heart rate is not a basis. Leveret has no load model for heart rate, and it does not know the threshold heart rate of the runner.

Rules for a change:

- An import, a trim, a delete, a change of a source and a change of the setting give the values of a full computation, in each order.
- A write that keeps the active source computes the runs whose window of 90 days holds the changed day. A write that changes it computes each run again, and makes all predictions old.
- `change_seq` of a run changes only when its fit, its critical power, its load or the basis of its load changes. An open edit of the title or the effort then gets a 409. The client reads the run again and saves, because the load is not a field of the edit (see 0006).
- A full computation for 1 500 runs took about 0.25 to 0.35 seconds on a development machine with an SQLite database in memory (measured 2026-12-22, 3 repeats). The time on the platform is not measured.
- Migration 14 marks a run with a Stryd critical power as `pod`, and each other run as `unknown`. It reads no file. The old watch recordings also become `unknown`, because the store did not keep their header value.

A manual critical power also has a source, in `user_settings.manual_cp_source` and for each day in `cp_settings.manual_cp_source`:

- The client can send it. Without it, a new value gets the active source at the save. The same value sent again keeps its source.
- The iPhone sends the source with each typed value: the source that the same save chooses, or else the active one. The form shows that source.
- The iPhone proposes no new critical power when the fit and the value in use have known sources that differ.
- The targets use the manual value in manual mode for each source, because the runner chose it.
- The prediction reads the relation of power to speed from the runs of the source of the manual value, and from the runs with source `unknown`.
- The load of a run does not use the manual value. It uses the fit on the scale of the run.
- Migration 14 gives an existing manual value the active source.

Each run has the critical power in use on its day, in `runs.cp_watts`. A client shows the power of the run as a percentage of it.

- It is on the scale of the power source of the run. A manual value of that day counts when it has the same scale. Else the fit of that day counts, from the runs of the source of the run.
- A run without one of these has no `cpWatts`, and a client then shows watts.
- Each write that computes the fits and the loads again also computes this value. A new setting changes the runs from its day on, and not the earlier ones.
- The client shows no proposal for a new manual value when that value and the active source have different power sources.
- Migration 15 fills the value for an existing store. Each run that gets a value gets a new `change_seq`.

### The comparison of runs

A review compares a run with earlier runs. `packages/models/src/Comparison.ts` holds the rules, and `GET /runs/:runId/comparison` applies them. The clients show what the server found.

- Equal sessions: two runs have the same number of work steps, 2 or more, and each step has the same planned time or distance. The targets can differ. The planned steps come from the scheduled run, so a run that stopped early stays equal to a full one. Without a scheduled run, they come from the recorded steps. A step that the button ends has no planned time or distance, so it is equal to no step. A race is equal only to a race whose distance differs by 3% or less. The answer has the 3 newest equal sessions.
- Comparable runs: two runs have the same family. A race compares only with a race whose distance differs by 3% or less.
- Each compared run is on the same power scale. An unknown source fits each source, as in "The power source".
- The last run is the newest comparable run, with no limit of age.
- The usual value is the median of the values of the comparable runs of the last 90 days, 8 at most. It needs 3 values. The interface shows the number of runs.
- A planned rep is done from 90% of its planned time or distance. Below that, it is cut short.
- Better: a higher efficiency and a lower decoupling. In reps, steady runs, tests and races, a higher power, a faster pace and a lower heart rate are also better. In easy and long runs these three have no better direction.
- No value has a correction for the temperature. The comparison shows the temperature beside the values.

The steps of each run are in the user store, so the answer needs no samples of the compared runs. A long run and a steady run also compare their two halves. For that, the server reads the samples of the last run only.

A step outside the trim of an earlier run does not count. A step that the trim cuts has no averages and no distance, because the store has only the values of the whole step. Its time does not count for the pace.

### The prediction

The model needs three published sets of numbers (all sources read on 2026-12-22):

| Number | Value | Source |
|---|---|---|
| Race power by distance, as a percent of the 10 km power | The table in `packages/models/src/RacePowerTable.ts` | Verified, Stryd (<https://help.stryd.com/en/articles/6879547-race-power-calculator>) |
| 10 km power as a share of critical power | 1.0 | A choice of the model, supported by the two sources below |
| Error share before 5 own races | 0.08 to the half marathon, 0.12 above it | Computed from the open data of Vickers and Vertosick 2016 |

The 10 km share is a choice of the model. The published ranges support it, but no source shows that the 10 km power equals critical power for each runner:

- <https://scientifictriathlon.com/tts143/> gives the same rows as the Stryd table, as "% of FTP (or 10k power)", with 10 km at 100 %.
- <https://www.triathlete.com/training/why-and-how-to-run-with-a-power-meter/> gives the ranges of Palladino in percent of CP/FTP for a fresh race: 10 km 100 to 104, half marathon 94 to 98, marathon 88 to 93. The choice of 100 is the low end for 10 km. The three values of the model are in these ranges.
- The line of Stryd, `-0.325 * km + 103.25`, differs from its own table by up to 1.8 points between 10 km and the marathon. The model uses the table.

The error share:

- The paper (<https://pmc.ncbi.nlm.nih.gov/articles/PMC5000509/>) gives no error share, so it comes from the raw data in Additional file 2 (<https://doi.org/10.1186/s13102-016-0052-y>, CC0).
- Riegel with exponent 1.06 predicts each race of a runner from the longest shorter race of that runner, with the times as the runner gave them.
- The value is the 80 % quantile of `|actual / predicted - 1|`. The range of the own races goes from the 10 % to the 90 % quantile of the errors, so it aims at the same 80 %.
- The range of the own races always includes the predicted time. When all errors have one sign, the range extends to the predicted time, so it does not always hold 80 % of the races.
- 10 km, 10 miles and the half marathon together give 0.0825 (bootstrap 95 %: 0.077 to 0.087). The marathon gives 0.1203 (0.114 to 0.131).
- This is the error of a prediction from race to race on the data of 2303 runners, and not the error of this model. It holds until 5 own races exist.
- Most marathons were slower than their prediction (median 6 %). The published range is symmetric, so its fast end is too wide for a marathon.

The speed per watt and the limits are choices of the model:

- The speed per watt is the median of the runs of 20 minutes or longer at 70 percent of critical power or more. With fewer than 3 of these runs, all runs of 20 minutes or longer count. With fewer than 3 of those, there is no prediction.
- A race from 3 to 50 km has a prediction.

`PREDICTION_MODEL` in `packages/models/src/Prediction.ts` holds these numbers. Other numbers need another model version.

The server keeps the prediction in this way:

- One row in `predictions` holds the state after one run, for one distance. The distances are 5 km, 10 km, the half marathon, the marathon and the goal.
- Each row uses only the data up to its day. The order of the imports does not change the rows.
- The prediction fits critical power for each day from the stored power curves. The log `cp_settings` tells which days use the manual value. A store of version 10 has no day for its manual value, so the migration dates it on its own day in the zone of the runner. Earlier days use the fit.
- `cp_history` holds the same fit of each day. A late import, a trim or a delete fits each run again whose window of 90 days holds the changed day. So the fitness, the targets and the prediction use one critical power.
- `runs.load_base` holds the load of a run at 1 W of critical power, not rounded. The load is this base divided by the square of critical power, then rounded to 0.1. So the order of the imports does not change a load.
- A store of version 10 has only the rounded load. The migration computes the base one time from that load and its critical power, so the base has a relative error of at most 0.05 divided by that load. Later changes add no error. A trim or a restore writes the exact base from the samples. A zone fill does this for each run whose critical power changes.
- `race_predictions` holds the prediction of each marked race. It uses only the data from before the day of the race.
- The window of critical power, of the prediction and of the back-test is one function. It holds the last day and the 90 days before it. The last day of the back-test is the day of the race, whose runs do not count. This is the window of a prediction on the morning of the race.
- A run is a race when the runner says so. Without a choice, a run is a race when it is on the goal day and within 3 % of the goal distance. The store holds only the choice (`runs.race_choice`), and each read derives the mark. So the mark follows each change of the goal, the trim and the zone.
- An import, a trim, a restore, a delete or a change of the settings stores the first old day. It does not compute.
- The next read computes the rows from that day again, one time, in one transaction.
- A new model version makes all rows old. The rebuild reads the rows of the user store, and not the samples in R2.
- The rebuild must fit critical power for each day of a run, so its time grows with the number of runs in the window of 90 days.

### The passes over a stretch

`packages/models/src/Stretch.ts` takes a track with times and the line of a stretch, and gives the start and the end of each pass.

- The line comes from the samples of the source run, without GPS spikes and smoothed.
- The matcher puts points at one spacing on the track and on the line, and aligns them in order. Each part where the two lie more than 30 m apart costs its length.
- The cost of a pass is at most 10% of the line. A detour, a shortcut and a GPS gap all use this same budget.
- A pass starts and ends when the track passes the two ends of the line, at most 25 m away. `packages/models/src/StretchEnd.ts` finds that second.
  - The progress of a position is its way along the line, before the end or past it. The second that divides the progress best in a part before the end and a part past it is the passing.
  - All positions of a stop thus decide together on which side of the end the runner stood.
  - The time comes from an interpolation at the nearest place to the end within 5 s of the passing.
- A pass in the other direction reaches the end of the line before its start, so it is no attempt.
- A stop between the two ends counts in the time, and a stop outside them does not. A stop on an end or up to 4 m past it counts too, because a time that is too long is no false best.
- A loop that the runner does without a stop gives one attempt for each lap. A rest on the start of a loop counts in the lap before it and in the lap after it.
- A line shorter than 50 m has no matching, because the circles around its two ends overlap.
- For a trimmed run, the matcher reads only the kept range.
- Two passes of one run can overlap up to 10%, as on a loop with a line just over one lap. Of two passes that overlap more, one counts.
- On the source run, the range that the runner chose is an attempt. Another pass that overlaps more than half of it does not count.
- The overlap is a part of the way, and not of the time. A rest can be longer than a pass, but it adds almost no way: the way counts from one place to the next one that is 25 m away.
- A pass has at least half of the way of its line. A line that comes back to its own start can else seem to end a few seconds after it starts.

Measured error of the elapsed time, on made tracks at 3 m/s with a clean line and 100 or 200 seeds for each case:

| Signal                                                  | Median       | 95%         |
| ------------------------------------------------------- | ------------ | ----------- |
| No noise, 1 sample per second, straight ends            | 0 to 0.3 s   | 0.3 s       |
| Independent noise of 5 m, 1 sample per second           | 0.7 to 1.4 s | 2 to 4 s    |
| Independent noise of 5 m, 1 sample per 5 seconds        | 1.3 to 2.0 s | 4 to 5 s    |
| Noise of 5 m that drifts slowly, as a real receiver has | 1.5 to 2.3 s | 4 to 6 s    |

- A runner who turns back less than 15 m past an end gets a time that is up to about 2 s too long.
- No case that must give no pass gave one. In 1 to 2% of the seeds, the matcher missed a true pass with a side trip close to the budget.
- A road nearer than 30 m that runs along the line is the same ground for the matcher.
- A change of the matcher needs a migration that puts each pair of a run and a stretch in `stretch_matches` again.

Measured error of the elapsed time with one stop of 60 s near an end, on the same road, with 200 seeds and 1 sample per second. A negative error is a time that is too short. The range has the start and the end of the line.

| Place of the stop        | No noise, median | Drift of 5 m, median | Drift of 5 m, more than 10 s too short |
| ------------------------ | ---------------- | -------------------- | -------------------------------------- |
| 10 m inside              | 0 s              | -0.4 s               | 0 to 1%                                |
| 5 m inside               | 0 s              | -0.8 to -0.9 s       | 4 to 6%                                |
| 2 m inside               | -0.5 s           | -2.1 to -2.5 s       | 16 to 19%                              |
| On the end               | -2.4 to -3.7 s   | -3.2 to -4.2 s       | 32 to 35%                              |
| 2 m outside              | 55 s             | 48 to 53 s           | 0%                                     |
| 5 m outside              | 0.1 s            | 7 to 14 s            | 0%                                     |
| 10 m outside             | 0 s              | 0.2 s                | 0%                                     |

With drift, the positions do not always show on which side of the end the runner stood. For a stop on the end, about one time in three is then too short by more than 10 s. Most of the others hold the stop.

### The ground of a stretch

`packages/models/src/StretchProfile.ts` gives the elevation profile and the terrain of a stretch.

- The profile comes from the altitude and the distance of the source run. It has a sample each 20 m, or 101 samples for a longer stretch, and each value is a mean over 40 m of the straight lines between the samples. A gap thus keeps its slope.
- A range has no profile without altitude, or with a gap over 50 m and over 10% of the way. It also has none when an end has no altitude for more than 20 m.
- The web filters on the terrain:

| Terrain | Mean grade | Gain, part of the distance |
| --- | --- | --- |
| Climb | 1% or more | Any |
| Descent | -1% or less | Any |
| Flat | Between -1% and 1% | Below 1% |
| Rolling | Between -1% and 1% | 1% or more |

- The limit of 1% is a choice, not a measured value. The filter has `All`, `Climbs` and `Flat`. A descent and a rolling stretch are only in `All`.
- A stretch without a distance has no terrain, so it is only in `All`.
- The terrain uses the grade and the gain that the stretch stores, so a stretch without a profile has a terrain too.

## Tests

Each model has an oracle that does not come from our own code.

| Model               | Oracle                                                                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Power curve         | A slow, simple version on random data must give equal values.                                                                                                                                                                                                                                                 |
| Critical power      | A made curve with known `CP` and `W'` must come back within 0.1%. The value of Stryd per run date is a second reference: the difference is a report, not a pass or fail, because a study found single differences up to 19% between methods (verified, <https://pmc.ncbi.nlm.nih.gov/articles/PMC10286607/>). |
| Load                | One hour at critical power is 100. The table of stress per minute in the Stryd article of 2017 (verified from the image) within a stated tolerance.                                                                                                                                                           |
| Fitness             | The update factors 0.976472 and 0.866878 for 42 and 7 days (inferred from `e^(-1/42)` and `e^(-1/7)`).                                                                                                                                                                                                        |
| Prediction          | The percent table of Stryd, and its line within 2 points between 10 km and the marathon. The Daniels point: 10 km in 48.2 minutes gives a value of about 41.8 (inferred by arithmetic). Riegel with exponent 1.06.                                                                                                             |
| Prediction, quality | A back-test with a moving start: predict each earlier race of the owner from the data before its date. Report the median error and how often the range held the result.                                                                                                                                       |
| Structure           | Made signals, for example 6 times 800 m with noise: the change points within 10 seconds and the exact signature. The planned runs of the owner are the real test: the detection must find the planned structure without the plan.                                                                             |
| Same kind           | Pairs that the owner marks as the same or as different.                                                                                                                                                                                                                                                       |
| Decoupling          | 190 W at 140 beats, then 188 W at 148 beats, gives about 6.4% (inferred by arithmetic).                                                                                                                                                                                                                       |
| Stretch profile | Made slopes with a known grade, with noise and gaps in the altitude. |
| Stretch passes | Made tracks with a known crossing time, with noise, GPS gaps, a parallel road, an out-and-back, a loop and a figure of eight. |

The package also has mutation tests, as the scanner of isagentready (`packages/scanner/mutation`).

The private runs of the owner stay out of the repository. The tests that need them read the folder that `LEVERET_PRIVATE_RUNS_DIR` names, and they skip with a message when the variable is empty. CI runs the made signals only.

This command prints the report of the prediction back-test, with no date and no identifier of a run:

```bash
LEVERET_PRIVATE_RUNS_DIR=<folder> pnpm vp test run --project @leveret/models prediction-backtest.private --reporter=verbose
```

`packages/models/test/support/privateRuns.ts` states the file form that the test expects.

## Why

- Pure functions on the server make one place for each number and one place to test it.
- Stored values per run make each page a simple read, which D1 does well.
- A model version with a rebuild makes a model change safe.

## Risks

- Our critical power will differ from the value of Stryd. The owner sees two numbers. The interface must name the source of each.
- The structure detection is the least certain model. If it fails on the old runs, the fallback is: laps, and a manual pick of the workout for a run.
- The error share of the first range comes from other runners and from another method. The back-test of the runner must confirm it.
- A rebuild of the values of the runs reads each sample object. For one user this is a few hundred objects. At 2 000 users it needs a queue with a rate limit.

## Reversal

Easy. A model is a function with a version. The stored samples do not change.

## Spike

Run the critical power fit and the structure detection on the runs of the owner, outside the repository. Compare the critical power with the Stryd value per date, and the signatures with the planned workouts. This decides whether the two-parameter model and PELT are enough.

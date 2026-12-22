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
| Watch and phone                                                   | No model. The watch runs only the step state machine (see 0002).                                    |

Each model is a pure function in `packages/models`. The package imports only `effect` and does no I/O, as `packages/scanner` in isagentready. A fallow zone enforces this.

Each stored result names the model version. A new version computes the history again: the values of a run from the sample objects in R2, and the prediction from the stored values.

### The models

| Model                             | Method                                                                                                                                                                                                                 | Source                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Power curve of a run              | Best mean power for about 100 durations on a log scale, from a running sum of the 1 Hz power. Pauses are not zeros.                                                                                                    | Inferred; Golden Cheetah uses the same base (verified, `RideFileCache.cpp`)                                                                         |
| Critical power                    | Two-parameter model `P = W'/t + CP`, least squares on the best efforts of 2 to 15 minutes in a window of 90 days. Refuse a fit with fewer than 3 efforts or a standard error above 5%.                                 | Verified form (Golden Cheetah `PDModel.cpp`); excerpt for the duration rule (Muniz-Pumares 2019) and the error limit (Jones 2019)                   |
| Load of a run                     | A value per second from power divided by critical power, summed. One hour at critical power is 100. The curve is a parameter.                                                                                          | Verified form of the Stryd and the Coggan scores; the Stryd constants are not public                                                                |
| Fitness, fatigue, form            | Exponential averages of the daily load with 42 and 7 days. Form is fitness minus fatigue.                                                                                                                              | Verified (Coggan, <https://www.trainingpeaks.com/learn/articles/the-science-of-the-performance-manager/>)                                           |
| Prediction                        | The race power table gives the power for the distance as a share of the 10 km power. The model takes critical power as the 10 km power. The runner's own speed per watt then gives the speed and the time. Riegel and the Daniels equations give two reference values. | Verified table of Stryd by distance (<https://help.stryd.com/en/articles/6879547-race-power-calculator>, read 2026-12-22); a choice of the model for the 10 km share (see "The prediction"); verified effectiveness definition (Palladino) |
| Structure of a run without a plan | Laps when the file has more than 2. If not: change points (PELT, L2 cost) on smoothed power divided by critical power, then merge short segments, then a zone per segment.                                             | Excerpt (Killick 2012; the `ruptures` library as the reference)                                                                                     |
| Same kind                         | A signature per run: warm-up, then N times (work: duration class and zone; recovery: duration class and zone), then cool-down. Two runs are the same kind when the edit distance of their signatures is below a limit. | Inferred                                                                                                                                            |
| Comparison                        | Power as a percent of the critical power on the date of the run, efficiency (power per heartbeat), decoupling between the two halves, temperature.                                                                     | Verified bands (TrainingPeaks); inferred set                                                                                                        |

Rules:

- A planned run has its structure from the plan. The detection runs only for a run without a plan.
- Critical power, load and prediction exist per power source (see 0005).
- The names in the interface are neutral: load, fitness, fatigue, form. "TSS", "NP" and "IF" are registered marks of TrainingPeaks (verified, <https://www.trainingpeaks.com/about-us/>).
- The prediction is a range, not one time. From 5 own races on, the range comes from the errors of the model on those races. Before that, it comes from a published error share (see "The prediction").
- "What the target time needs" is the same model in reverse: the critical power that gives the target time at the current power-to-speed relation.
- Temperature changes the prediction by a stated percent per degree outside a best range. The research found 0.3 to 0.4% per degree in a source that Stryd cites (verified citation, not the paper). This correction starts as "off" until a back-test on the owner's runs supports it.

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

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
| Fitness update (workflow, after each ingest and one time per day) | Critical power, fitness, fatigue, form, prediction                                                  |
| Request time                                                      | Reads of stored values only                                                                         |
| Watch and phone                                                   | No model. The watch runs only the step state machine (see 0002).                                    |

Each model is a pure function in `packages/models`. The package imports only `effect` and does no I/O, as `packages/scanner` in isagentready. A fallow zone enforces this.

Each stored result names the model version. A new version computes the history again from the sample objects in R2.

### The models

| Model                             | Method                                                                                                                                                                                                                 | Source                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Power curve of a run              | Best mean power for about 100 durations on a log scale, from a running sum of the 1 Hz power. Pauses are not zeros.                                                                                                    | Inferred; Golden Cheetah uses the same base (verified, `RideFileCache.cpp`)                                                                         |
| Critical power                    | Two-parameter model `P = W'/t + CP`, least squares on the best efforts of 2 to 15 minutes in a window of 90 days. Refuse a fit with fewer than 3 efforts or a standard error above 5%.                                 | Verified form (Golden Cheetah `PDModel.cpp`); excerpt for the duration rule (Muniz-Pumares 2019) and the error limit (Jones 2019)                   |
| Load of a run                     | A value per second from power divided by critical power, summed. One hour at critical power is 100. The curve is a parameter.                                                                                          | Verified form of the Stryd and the Coggan scores; the Stryd constants are not public                                                                |
| Fitness, fatigue, form            | Exponential averages of the daily load with 42 and 7 days. Form is fitness minus fatigue.                                                                                                                              | Verified (Coggan, <https://www.trainingpeaks.com/learn/articles/the-science-of-the-performance-manager/>)                                           |
| Prediction                        | Power for the race duration as a percent of critical power, then speed from the runner's own power-to-speed relation, then time. Riegel and the Daniels equations give two other values.                               | Verified percent table of Stryd (<https://help.stryd.com/en/articles/6879547-race-power-calculator>); verified effectiveness definition (Palladino) |
| Structure of a run without a plan | Laps when the file has more than 2. If not: change points (PELT, L2 cost) on smoothed power divided by critical power, then merge short segments, then a zone per segment.                                             | Excerpt (Killick 2012; the `ruptures` library as the reference)                                                                                     |
| Same kind                         | A signature per run: warm-up, then N times (work: duration class and zone; recovery: duration class and zone), then cool-down. Two runs are the same kind when the edit distance of their signatures is below a limit. | Inferred                                                                                                                                            |
| Comparison                        | Power as a percent of the critical power on the date of the run, efficiency (power per heartbeat), decoupling between the two halves, temperature.                                                                     | Verified bands (TrainingPeaks); inferred set                                                                                                        |

Rules:

- A planned run has its structure from the plan. The detection runs only for a run without a plan.
- Critical power, load and prediction exist per power source (see 0005).
- The names in the interface are neutral: load, fitness, fatigue, form. "TSS", "NP" and "IF" are registered marks of TrainingPeaks (verified, <https://www.trainingpeaks.com/about-us/>).
- The prediction is a range, not one time. The range comes from the errors of the model on the runner's own earlier races. Before 5 races exist, the range comes from published errors (Vickers and Vertosick 2016, verified, <https://pmc.ncbi.nlm.nih.gov/articles/PMC5000509/>).
- "What the target time needs" is the same model in reverse: the critical power that gives the target time at the current power-to-speed relation.
- Temperature changes the prediction by a stated percent per degree outside a best range. The research found 0.3 to 0.4% per degree in a source that Stryd cites (verified citation, not the paper). This correction starts as "off" until a back-test on the owner's runs supports it.

## Tests

Each model has an oracle that does not come from our own code.

| Model               | Oracle                                                                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Power curve         | A slow, simple version on random data must give equal values.                                                                                                                                                                                                                                                 |
| Critical power      | A made curve with known `CP` and `W'` must come back within 0.1%. The value of Stryd per run date is a second reference: the difference is a report, not a pass or fail, because a study found single differences up to 19% between methods (verified, <https://pmc.ncbi.nlm.nih.gov/articles/PMC10286607/>). |
| Load                | One hour at critical power is 100. The table of stress per minute in the Stryd article of 2017 (verified from the image) within a stated tolerance.                                                                                                                                                           |
| Fitness             | The update factors 0.976472 and 0.866878 for 42 and 7 days (inferred from `e^(-1/42)` and `e^(-1/7)`).                                                                                                                                                                                                        |
| Prediction          | The percent table of Stryd and its line between 10 km and the marathon. The Daniels point: 10 km in 48.2 minutes gives a value of about 41.8 (inferred by arithmetic). Riegel with exponent 1.06.                                                                                                             |
| Prediction, quality | A back-test with a moving start: predict each earlier race of the owner from the data before its date. Report the median error and how often the range held the result.                                                                                                                                       |
| Structure           | Made signals, for example 6 times 800 m with noise: the change points within 10 seconds and the exact signature. The planned runs of the owner are the real test: the detection must find the planned structure without the plan.                                                                             |
| Same kind           | Pairs that the owner marks as the same or as different.                                                                                                                                                                                                                                                       |
| Decoupling          | 190 W at 140 beats, then 188 W at 148 beats, gives about 6.4% (inferred by arithmetic).                                                                                                                                                                                                                       |

The package also has mutation tests, as the scanner of isagentready (`packages/scanner/mutation`).

The private runs of the owner stay out of the repository. The tests that need them read a folder that git ignores, and they skip with a clear message when the folder is absent. CI runs the made signals only.

## Why

- Pure functions on the server make one place for each number and one place to test it.
- Stored values per run make each page a simple read, which D1 does well.
- A model version with a rebuild from R2 makes a model change safe.

## Risks

- Our critical power will differ from the value of Stryd. The owner sees two numbers. The interface must name the source of each.
- The structure detection is the least certain model. If it fails on the old runs, the fallback is: laps, and a manual pick of the workout for a run.
- A rebuild of the history reads each sample object. For one user this is a few hundred objects. At 2 000 users it needs a queue with a rate limit.

## Reversal

Easy. A model is a function with a version. The stored samples do not change.

## Spike

Run the critical power fit and the structure detection on the runs of the owner, outside the repository. Compare the critical power with the Stryd value per date, and the signatures with the planned workouts. This decides whether the two-parameter model and PELT are enough.

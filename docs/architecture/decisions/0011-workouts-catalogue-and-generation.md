# 0011: The workout model, the catalogue and generation

Status: proposed, 2026-12-15.

Labels: "verified" is a fact that the research read in the source. "Excerpt" is a fact seen only in a search excerpt. "Inferred" follows from verified facts. "Guess" has no source.

## Context

The runner makes a workout, picks one from a large catalogue, or lets Leveret make one or a few. A goal (for example a half marathon with a target time) needs a plan of workouts.

The old application had steps with a kind, one target (pace or heart rate) and one duration (time or distance). It had no power target.

## Choice

### One workout model

`packages/contract` defines the workout:

- A workout is a list of elements. An element is a step or a repeat. A repeat has a count and a list of steps.
- A step has a kind (warm-up, work, recovery, cool-down), a name, an end condition and a target.
- The end condition is a time, a distance or "until the button".
- The target is a range in one of: percent of critical power, pace, heart rate, or none.

This follows the meaning of the FIT workout file (excerpt, <https://developer.garmin.com/fit/articles/file-types/workout.html>), with repeats as a tree.

A workout holds relative targets. The server compiles it to absolute numbers for one runner on one date (see 0002). The compiled form is also what the review screen lays over the charts.

Export formats come later, each as one function from this model: WorkoutKit (for the path without our watch application), FIT workout, and text.

### The catalogue

- The catalogue is data in the repository: one file per workout template, in the workout model, with a type, a purpose tag and parameters (for example the count and the work duration).
- The owner and the build work write the templates from the common structures of running training. A structure such as "6 times 800 m" is an idea and has no copyright (excerpt, Bikram v. Evolation, 9th Circuit 2015). The text and the plan tables of a book are protected. This is an inference, not legal advice.
- Leveret does not copy the Stryd library or a book plan.
- The planned workouts in the history of the owner are the first source: each structure that the owner ran becomes a template of the owner.
- A template with parameters gives many workouts. "Large" comes from the parameters, not from thousands of files.

`packages/workouts/src/catalogue/` holds the templates. `instantiate` makes a workout from a template and its values. `GET /workouts/catalogue` gives each template with its default steps and totals for the runner.

### Saved workouts and scheduled runs

- A saved workout belongs to one runner. A delete names the stored revision and keeps the row with `deleted: true`. A write from the new revision restores it.
- With `autoName`, the server stores the name that `structureName` gives the structure. Without it, the server keeps the name of the request.
- A scheduled run puts a workout and an optional route on a calendar day. Its source is a saved workout or a template with values.
- A scheduled run holds a snapshot of its workout. An edit of the saved workout changes the snapshot of each planned run of today and later. A done run, a skipped run and a run of the past keep their snapshot.
- The server compiles the snapshot at each read, so a new critical power changes the targets of the runs to come.
- The critical power is the manual value when the runner set one, and else the last fitted value.
- A manual critical power is from 50 to 1 000 watts. Another value gives 400. The server ignores a stored value outside this range.
- Each compiled target of power stays from 10 to 3 000 watts.

### Planned totals

`plannedTotals` gives the time, the distance and the load of a workout. The speed of the runner is the total distance over the total time of the last 90 days. A total that needs an unknown value is absent.

### Limits of a workout

The server refuses a workout outside these limits with 400. The read of a stored snapshot applies the same limits:

| Value                | Limit                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| One step             | 24 hours, 500 km                                                          |
| All steps, repeated  | 48 hours, 1 000 km                                                        |
| Target of power      | 10 to 500 percent of the critical power, or 10 to 3 000 watts             |
| Target of pace       | 60 to 3 600 seconds per kilometre                                         |
| Target of heart rate | 30 to 250 beats per minute                                                |

### Generation: rules first

| Task                                     | Method                                                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Give me a workout for today"            | Rules pick templates by purpose, by the form of today and by what the last days held. Rules set the parameters from critical power and from the last run of the same kind. |
| A plan to a goal                         | Rules: phases to the race date, a weekly load that rises within a limit, a long run that grows in steps, a taper.                                                          |
| Free text ("something short with hills") | A language model picks a template and parameters from the catalogue. It does not write steps. Later, and optional.                                                         |

The limit of the weekly rise comes from the fitness model: a rise of fitness above 5 to 7 points per week for 4 weeks is too much (verified, Coggan).

### Validation of each generated workout

The same checks run for a rule result and a language model result:

1. The workout decodes with the schema.
2. Each step above critical power is possible: its duration is at most `W' / (P - CP)`. Over the repeats, the balance of `W'` stays above zero.
3. The load of the workout fits the weekly limit.
4. The compiled run has a total time and a distance that fit the route, when the run has a route.

A workout that fails a check does not reach the runner.

Property tests make random workouts and check: compile and export keep the total time and the time per zone.

## Why

- Rules give the same result for the same input, and each rule has a test. This fits "show data, do not explain it".
- A catalogue as data in the repository needs no editor screen at the start, and git keeps its history.
- A language model that only picks from the catalogue cannot invent a step that the watch cannot run.

## What limits this choice

- Rules need training knowledge in code. The first plan builder will be simple.
- If a language model is added, Workers AI gives JSON with a schema on some models, without a guarantee (verified, <https://developers.cloudflare.com/workers-ai/features/json-mode/>). The validation above is the guard.
- Run data from the Strava API must never go to a language model (see 0008). Leveret has no Strava API connection, so this holds by design.

## Reversal

Easy for the generation method. Hard for the workout model: the watch, the review and the history use it. Give it a version.

## Spike

Write the planned workouts of the owner in the workout model by a script, outside the repository. Pass: each one fits the model without a lost step.

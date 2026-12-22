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

The limit of the weekly rise comes from the fitness model: a rise of fitness above 5 to 7 points per week for 4 weeks is too much (verified, Coggan). Leveret takes the low end: at most 5 points in one week, and at most 18 points in 4 weeks. The 18 is a choice.

The rules have the version `rules-v1`. A change of a rule or of a number changes the version. The code is in `packages/workouts/src/generate/` and `packages/models/src/PlanLoad.ts`. It reads no clock and no random source: the day is an argument.

**Each number in the sections below is a choice of Leveret, without a source, unless the text names one.** Load and fitness have the scale of `packages/models`: one hour at critical power has a load of 100.

#### The weeks of a plan

- `POST /plan/generate` needs a goal race and a critical power. It refuses with 400 and a `reason`: `no-goal`, `race-in-past`, `race-too-far` (more than 52 weeks), `no-cp` or `invalid-date`.
- The phases are base, build, peak, taper and race. A race of 15 km or more has 2 taper weeks. A shorter race has 1.
- A deload week has 80 percent of the load. The count goes back from the last week before the taper: 3 loading weeks, then 1 deload week. So the last 3 weeks before the taper always load, in the peak too.
- The first 2 weeks of a plan are never a deload week. A plan can then start with 4 or 5 loading weeks. All later blocks have at most 3.
- A week can rise by 6 percent, and only in the last 24 weeks before the race. An earlier week holds its load. A rise over 40 weeks gives a load that nobody asked for. A runner on the way back after missed weeks is the exception (see below).
- The first week starts from the mean load of the last 4 full weeks, or of the 2 or 3 full weeks that exist. With fewer it starts from 7 times the fitness. It is at least 80.
- The load of a normal week stops at a value for the race distance: 350 (5 km), 400 (10 km), 500 (half marathon) or 600 (longer). A runner who starts above it can rise by 10 percent.
- The taper weeks have 75 and 55 percent of the highest load. The race week has 40 percent, without the race.
- The fitness limits come after these numbers and can only lower a week. The calculation treats added load as load on the last day of the week, which is the strictest case.
- The next week rises from the last normal load. A week that a limit lowered does not lower that load. The same holds for a week without all its run days, and for a week with runs that cannot get longer. The long run follows the same rule.
- A plan for the same race keeps its first Monday, so a new generation does not move the phases and the deload weeks.
- A week that already started gets the part of its load for the run days that are left. When the plan goes on, such a week keeps the runs that it still has. A run that the runner missed then does not make the other days longer.

#### A plan that is built again

A generation stores its course: the state that each week started from, its runs and its planned load. The next generation for the same race goes on from it. A runner who does each planned run gets the same plan again, on any day.

- The done load is compared with the load of the planned runs in the last weeks of the plan that are over, 4 at most. The budget is not the measure, because a week can have a budget above the load of its runs.
- A week with an adaptation compares with the part of the load that the adaptation leaves.
- From a share of 0.9 the plan stays as it is. More load than planned does not raise the plan.
- Below 0.9 the normal load, the highest load and the long run get that share. The normal load does not go below 80, unless it already was.
- The same short week stays in the comparison for 4 weeks. A lower share therefore replaces the share before it and does not multiply it. A runner who always does 70 percent gets a lower plan that holds.
- After 4 weeks at 0.9 or more, the lower plan counts as the plan.
- A recording can arrive late, and a runner can enter an illness after it. When the weeks before a cut then reach 0.9, the cut goes away.
- A week with less than half of its planned load, after its adaptations, is a missed week. It does not count in this comparison. It has its own rules (see below).
- The plan starts again from the real training after 3 missed weeks in a row, when runs from before the known history arrive, or when no week with a load is over and the start values changed. The phases and the deload weeks stay.
- The run days, the base for hard runs and the start of a short history stay as they were at the start of the course.

#### The way back after missed weeks

After missed weeks the course stores a `gap`: the state of the plan before them (the level), the missed weeks and the Monday of the way back. The plan goes back to the level. One missed week and a break of months follow the same rules.

- A missed week gives a gap. A runner who does 70 percent of each week has no missed week, so that runner keeps the lower plan of the comparison above.
- With both, the other weeks decide about the level. When the runner did 0.9 or more of them together, the plan goes back to the full level. Below 0.9 the level gets that share. One missed week with the others at 70 percent goes back to 70 percent.
- With a `cut`, the start after 1 or 2 missed weeks is the real training divided by the share of the cut. A runner who does 70 percent of the plan would else get a lower plan after each missed week, and go down for months.
- The `cut` and the `gap` stay two values. The `cut` is the part of the plan that the runner does. The `gap` is the way back in time. Each can be there without the other, and no combination is wrong.
- The first normal week has 80 percent of the load that holds the fitness (7 times the fitness), or the mean load of the last 4 weeks when that is higher. It is never above the level. The mean alone gives 80 a week after 3 weeks off for a runner with 315 a week. The fitness is then 27, and 190 a week holds it. This rule gives 151.
- After 1 missed week the mean is the higher value. After 12 weeks both are below the lowest start load of a plan, which then counts.
- Below the level, each normal week after the first rises by 10 percent, at any time before the race. The body had this load before, so the rise is larger than the 6 percent of new load. At the level the normal rules apply again: the plan holds until the last 24 weeks. The deload weeks, the adaptations and both limits on the rise of fitness stay and come last.
- The highest load of the plan is never below the level.
- With a short history the start uses the fitness as it is, without the correction for its start at 0. That value is too low, so the start is never above the training of the runner. A week with a short history has no limit on the rise of fitness. It therefore rises by 6 percent on the way back, not by 10.
- The first full long run loses 1/12 of the earlier length for each missed week: 92 percent after 1 week, 75 percent after 3 and 50 percent after 6. It is not planned below 8 km. Then each full week adds 2 km up to the earlier length. The other limits of the long run stay.
- After 1 missed week the hard runs go on. A longer gap gives as many weeks without a hard run as it had, 3 at most. The normal base for hard runs also stays necessary. After 3 weeks off, a runner with 6 run days still has 6 runs in the last 28 days, all from the week before the gap. That count alone gave a tempo run in the first week back.
- A missed deload week counts as any other missed week.
- A gap that goes on keeps its level. A second gap on the way back takes the higher one of the earlier level and the state before it. An earlier level counts for 26 weeks after the runner lost it.
- When a late recording or an illness explains all missed weeks, the plan is back at its level at once. When it explains a part of them, the plan takes the start for the weeks that are left, when that is higher.
- A new start because older runs arrived gives no gap, and it keeps one that is there.
- Another goal race starts a new course. It keeps the gap of a runner on the way back, and it finds missed weeks at the end of the old course. A runner who trained as planned gets no gap, so a new race does not go back to the peak of the last one.
- More missed weeks never ask for more load or an earlier return. The runs of a week do not always fill its load. A week with only easy runs can therefore be some points above the same week with a hard run.

#### The run days

- The run days are the most frequent weekdays of the last 8 weeks, from 3 to 6 days. The long run goes on the usual day of the long runs.
- With fewer than 8 full weeks of history, only those weeks give the number of run days.
- A runner without a history gets Tuesday, Thursday and Sunday.
- There is no run on the 2 days before the race and on the race day.

#### The long run

- The rise to the cap is spread over all full weeks. The step is the distance to the cap divided by the full weeks that are left, this week included. It is a whole number from 0 to 2 km.
- The last full week before the taper has the cap, when steps of 2 km can reach it. After a week that was cut, the next steps grow.
- A new plan starts at 75 percent of the cap or lower, also for a runner who already runs longer.
- A full long run is at most 2 km above the longest run of the last 4 weeks, or of the last normal week with a run. The higher of the two counts.
- A deload week has 75 percent of the last full week.
- The cap is 14 km (5 km race), 18 km (10 km), 24 km (half marathon) or 32 km (marathon and longer).
- It is at most 3 hours and at most 50 percent of the load of the week.
- In the 14 days before the race it is at most 60 percent of the longest one. In the 6 days before the race there is none.
- Two long runs have at least 5 days between their dates. A hard run is not on the day before or after a long run.
- A long run below 10 km, or for a runner without a known speed, is an easy run on time.

#### The hard runs

- A runner with a fitness below 20 gets no hard run. A runner with a short history also needs 28 days since the first run.
- A runner with fewer than 6 runs in the last 28 days first gets 3 weeks without a hard run.
- A normal week has 1 hard run, or 2 from 5 run days. A deload or a taper week has at most 1.
- Two hard runs have at least 2 days between them. The last hard run is 4 days before the race or earlier.
- The load of a hard run is at most 1.5 times the fitness, with 40 as the lowest limit. It is also at most 30 percent of the week.
- The templates are tempo and steady repeats (base), threshold and steady repeats (build), VO2 and threshold repeats (peak), and threshold repeats (taper). A template that does not fit gives its place to the next one.
- A run with 90 percent of its work time inside the target raises the next run of the template. Below 70 percent it lowers the next one. Inside a plan that goes on, a done run without a step result counts as a run inside its target. After 28 days the template starts again from its default.

#### A short history

Fitness starts at 0 on the day of the first stored run. It then rises without a rise in training. With a constant daily load `L`, it rises 0.35 `L` in the 28 days up to day 42, and 0.18 `L` in the 28 days up to day 70.

- A week has a short history when it starts less than 70 days after the first run with a load. A gap in an old history does not make it short.
- The 2 limits on the rise of fitness do not apply to such a week. Its limit is the mean load of the last 2 to 4 full weeks. The first normal week holds it. Each normal week after that can add 6 percent.
- With fewer than 2 full weeks, all limits apply and the plan starts low.
- The hard runs read the fitness without its start at 0: the fitness divided by `1 - e^(-days / 42)`. The form for the workout of a day uses the same correction. Without it, a normal week looks like a form that needs recovery.
- The correction trusts a few weeks of data. The minimum of 28 days before the first hard run limits that risk.
- The suggestion for a day without a plan uses the mean load as the budget of its week.

The numbers 70, 28 and 2 are choices of Leveret.

#### Easy runs and adaptations

- Easy runs fill the other days, from 30 to 75 minutes. An easy run is not longer than the long run of its week. The budget of a week drops to what its runs can give.
- A vacation, an illness and a missed week have only easy runs. With a capacity of 0 they have no run.
- The weeks after an adaptation start lower: 70 and then 90 percent after an illness, 85 percent after a vacation or a missed week, 90 percent after a B-race.
- The day of a B-race has no other run. It counts as a hard and a long run.

#### The runs of the runner

- A scheduled run has an `origin`: `user` or `plan`. Only a `plan` run has a lock.
- Each change that a client makes to a run of the plan sets `locked: true`: the day, the workout, the route or the status. `locked: false` in `PUT /scheduled-runs/:scheduledRunId` gives the run back to the plan.
- A generation never changes or removes a `user` run, a locked run, a done or skipped run, a run of the past, or the run of today when the runner already ran today.
- The rest of the week counts the load of those runs. A planned run without a known load counts as 60.
- A run keeps its place in the plan. A long run that the runner made short, moved to another week, skipped or did does not come back. The load of a done run counts on the day of its recording. The same holds for a hard run.
- A run of the plan that the runner deletes can come back with a new identifier at the next generation. To keep a day free, skip the run.

#### Slots and identifiers

- Each run of the plan has a slot: the Monday and a name, for example `2026-12-21:long`, `:q1` or `:e2`.
- Two runs never have the same slot. A unique index in the store guards this.
- A slot that stays keeps its identifier. A change of its day or workout raises the revision and takes the route away.
- A slot that goes leaves a tombstone, as a delete by the runner does.
- A new slot gets `plan.<generation>.<Monday>.<name>`. An identifier that a run had is never used again.

#### Dates

`PUT /plan` and the `update_plan` tool refuse a day that does not exist, for example 29 February 2027. This covers the goal race, the block weeks and the adaptations. A generation refuses a stored plan with such a day, or with an adaptation that ends before it starts, with `invalid-date`. A client can read and replace that plan.

#### Dry run and apply

- A request without a token is a dry run. It gives the difference and writes nothing.
- The token is a SHA-256 hash of the rules version, the revision of the plan, the weeks, and the added, changed and removed runs with the totals that a screen shows.
- An apply computes the difference again and compares it inside the write transaction. A different result gives 409. A second apply of the same token also gives 409, because the first one raised the revision.
- A dry run without a difference shows the stored plan with its revision. An apply of it writes nothing and succeeds, and so does each repeat.
- An apply writes one row for each run, the plan and one change number.
- `generation.stale` is `true` when the race date, the distance or an adaptation changed, or when a full week after the generation had less than 60 or more than 130 percent of its load.

#### The workout for a day

`POST /workouts/today` gives at most 3 workouts and the rule of each. It writes nothing. The rules, in their order:

| Rule        | Case                                                                                                  | Result                                              |
| ----------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| T0          | The day has its run, the race is at most 2 days away, or an adaptation closes the day                   | No workout                                          |
| T1          | No critical power                                                                                       | The easy and the recovery template                  |
| `race-week` | The race week, or fewer than 4 days to the race                                                         | 30 minutes easy                                     |
| T2          | The day after a hard or a long run, a form below -25, or an adaptation                                  | 30 minutes recovery, 40 minutes easy                |
| T3          | 2 hard runs in 7 days, a hard run within 2 days, a long run on the day before or after, or no base      | No hard run                                         |
| T4          | Saturday or Sunday without a long run in this week, in the 6 days before and in the 4 days after        | The long run of the week, or the longest run + 2 km |
| T5, T7      | Each other day                                                                                          | A hard template of the phase, after its last run    |
| T6          | Each other day                                                                                          | An easy run up to 75 minutes                        |
| T8, T9      | The load does not fit the week or the limit of one run, or a check of the next section fails            | A smaller workout, or none                          |

The date of the goal race gives the race week and the rest days before the race. The stored weeks of a plan can be absent or from another race date, so they do not decide this.

An empty list means that the day has its run, or that rest fits better.

#### Cases where the rules take the safe side

- The limit of one run also counts for a suggested long run. A runner with a low fitness then gets an easy run in its place.
- A runner with a fitness near 25 stays at `2 x 4 min threshold` for the whole plan, and VO2 repeats never fit.
- With few run days, 75 minutes is the limit of an easy run. A runner with a high fitness and 5 run days then loses some fitness in the base phase.
- After a fast rise of load in a history of 70 days or more, the 4-week limit can leave no load for this week. The plan then has rest days, and the suggestion is empty.
- A runner with fewer than 2 full weeks of history starts at a low load, also when the runner is trained. An import of older runs solves it.

### Validation of each generated workout

The same checks run for a rule result and a language model result:

1. The workout decodes with the schema.
2. Each step above critical power is possible: its duration is at most `W' / (P - CP)`. Over the repeats, the balance of `W'` stays above zero.
3. The load of the workout fits the weekly limit.
4. The compiled run has a total time and a distance that fit the route, when the run has a route.

A generated workout that fails a check does not reach the runner.

The server does not refuse a saved workout of the runner because of `W'`. The model can be wrong or old, and it is the workout of the runner. A client can show a warning.

Property tests make random workouts and check: compile and export keep the total time and the time per zone.

## Why

- Rules give the same result for the same input, and each rule has a test. This fits "show data, do not explain it".
- A catalogue as data in the repository needs no editor screen at the start, and git keeps its history.
- A language model that only picks from the catalogue cannot invent a step that the watch cannot run.

## What limits this choice

- Rules need training knowledge in code. The first plan builder is simple.
- No coach and no data of a group of runners confirmed the numbers of the rules.
- If a language model is added, Workers AI gives JSON with a schema on some models, without a guarantee (verified, <https://developers.cloudflare.com/workers-ai/features/json-mode/>). The validation above is the guard.
- Run data from the Strava API must never go to a language model (see 0008). Leveret has no Strava API connection, so this holds by design.

## Reversal

Easy for the generation method. Hard for the workout model: the watch, the review and the history use it. Give it a version.

## Spike

Write the planned workouts of the owner in the workout model by a script, outside the repository. Pass: each one fits the model without a lost step.
